package repository_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/oauth"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
)

// Runs against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): the OAuth store over the
// real migrations, with the one-use code, the one-use refresh token, the revoke, the list and the sweep.

func oauthFixture(t *testing.T) (*repository.OAuthStore, *repository.Repository, time.Time) {
	t.Helper()
	pool := migratedDatabase(t)
	member := roleID(t, pool, "Member")
	exec(t, pool, `INSERT INTO auth_users (id, name, email, password_hash, role_id) VALUES ('u1', 'u1', 'u1@example.com', 'x', $1), ('u2', 'u2', 'u2@example.com', 'x', $1)`, member)
	repo := repository.New(pool)
	return repo.OAuth(), repo, time.Now().UTC().Truncate(time.Second)
}

func newGrant(t *testing.T, s *repository.OAuthStore, now time.Time, id, client, user, codeHash string) {
	t.Helper()
	ctx := context.Background()
	if _, err := s.GetClient(ctx, client); errors.Is(err, oauth.ErrNotFound) {
		if err := s.CreateClient(ctx, oauth.Client{ID: client, Name: "Agent", RedirectURIs: []string{"https://app.example.com/cb"}, CreatedAt: now}); err != nil {
			t.Fatal(err)
		}
	}
	g := oauth.Grant{ID: id, ClientID: client, UserID: user, Resource: "r", ClusterIDs: []string{"c1"}, RoleCeiling: "Read", ExpiresAt: now.Add(24 * time.Hour), CreatedAt: now}
	if err := s.CreateGrantWithCode(ctx, g, codeHash, "chal", "https://app.example.com/cb", now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
}

func TestPostgresOAuthCodeIsUsedOnceEvenWhenTwoRequestsRace(t *testing.T) {
	s, _, now := oauthFixture(t)
	newGrant(t, s, now, "g1", "kbo_1", "u1", "code-1")
	var wg sync.WaitGroup
	var mu sync.Mutex
	var won, reused int
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := s.UseCode(context.Background(), "code-1", now)
			mu.Lock()
			defer mu.Unlock()
			switch {
			case err == nil:
				won++
			case errors.Is(err, oauth.ErrCodeReused):
				reused++
			default:
				t.Errorf("unexpected: %v", err)
			}
		}()
	}
	wg.Wait()
	if won != 1 || reused != 7 {
		t.Fatalf("one request gets the code: won %d, reused %d", won, reused)
	}
	if _, err := s.UseCode(context.Background(), "code-unknown", now); !errors.Is(err, oauth.ErrNotFound) {
		t.Errorf("an unknown code: %v", err)
	}
}

func TestPostgresOAuthRefreshIsUsedOnce(t *testing.T) {
	s, _, now := oauthFixture(t)
	ctx := context.Background()
	newGrant(t, s, now, "g1", "kbo_1", "u1", "code-1")
	if err := s.StoreRefresh(ctx, "r1", "g1", now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if gid, _, err := s.UseRefresh(ctx, "r1", now); err != nil || gid != "g1" {
		t.Fatalf("first use: %q %v", gid, err)
	}
	if gid, _, err := s.UseRefresh(ctx, "r1", now); !errors.Is(err, oauth.ErrRefreshReused) || gid != "g1" {
		t.Errorf("second use: %q %v", gid, err)
	}
	if err := s.StoreRefresh(ctx, "r2", "g1", now.Add(-time.Minute)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.UseRefresh(ctx, "r2", now); !errors.Is(err, oauth.ErrNotFound) {
		t.Errorf("an expired one: %v", err)
	}
	if _, _, err := s.UseRefresh(ctx, "r-none", now); !errors.Is(err, oauth.ErrNotFound) {
		t.Errorf("an unknown one: %v", err)
	}
}

func TestPostgresOAuthRevokeListAndTheSessionCheck(t *testing.T) {
	s, repo, now := oauthFixture(t)
	ctx := context.Background()
	newGrant(t, s, now, "g1", "kbo_1", "u1", "code-1")
	if list, err := s.ListGrants(ctx, "u1"); err != nil || len(list) != 0 {
		t.Fatalf("a grant whose code was not redeemed is not listed: %v %v", list, err)
	}
	if _, err := s.UseCode(ctx, "code-1", now); err != nil {
		t.Fatal(err)
	}
	if list, err := s.ListGrants(ctx, "u1"); err != nil || len(list) != 1 || list[0].ClientName != "Agent" {
		t.Fatalf("the redeemed grant is listed with its client name: %v %v", list, err)
	}
	if list, _ := s.ListGrants(ctx, "u2"); len(list) != 0 {
		t.Error("another person's grants are not listed")
	}
	if _, err := repo.SessionStateFor(ctx, "u1", repository.OAuthGrantTokenPrefix+"g1"); err != nil {
		t.Fatalf("a standing grant: %v", err)
	}
	if _, err := repo.SessionStateFor(ctx, "u2", repository.OAuthGrantTokenPrefix+"g1"); err == nil {
		t.Error("another person's grant does not stand for this person")
	}
	if _, err := s.RevokeGrant(ctx, "g1", "u2", now); !errors.Is(err, oauth.ErrNotFound) {
		t.Errorf("a person revokes only their own: %v", err)
	}
	if g, err := s.RevokeGrant(ctx, "g1", "", now); err != nil || g.ID != "g1" {
		t.Fatalf("revoke by id alone (an empty person is the owner of the code): %v %v", g, err)
	}
	if _, err := repo.SessionStateFor(ctx, "u1", repository.OAuthGrantTokenPrefix+"g1"); err == nil {
		t.Error("a revoked grant stops its token")
	}
}

func TestPostgresOAuthCountAndSweepAndDelete(t *testing.T) {
	s, _, now := oauthFixture(t)
	ctx := context.Background()
	for _, c := range []struct {
		id  string
		age time.Duration
	}{{"kbo_old", 48 * time.Hour}, {"kbo_new", time.Minute}} {
		if err := s.CreateClient(ctx, oauth.Client{ID: c.id, Name: c.id, RedirectURIs: []string{"https://a.example.com/cb"}, CreatedAt: now.Add(-c.age)}); err != nil {
			t.Fatal(err)
		}
	}
	newGrant(t, s, now.Add(-72*time.Hour), "g1", "kbo_used", "u1", "code-1")
	if n, err := s.CountUnusedClients(ctx, now.Add(-24*time.Hour)); err != nil || n != 1 {
		t.Fatalf("only a young client nobody used counts: %d %v", n, err)
	}
	if n, err := s.DeleteStale(ctx, now.Add(-24*time.Hour), now.Add(-30*24*time.Hour), 100); err != nil || n < 1 {
		t.Fatalf("sweep: %d %v", n, err)
	}
	if _, err := s.GetClient(ctx, "kbo_old"); !errors.Is(err, oauth.ErrNotFound) {
		t.Error("the old unused client is gone")
	}
	if _, err := s.GetClient(ctx, "kbo_new"); err != nil {
		t.Errorf("the new client stays: %v", err)
	}
	if _, err := s.GetClient(ctx, "kbo_used"); err != nil {
		t.Errorf("a client with a grant stays: %v", err)
	}
	if err := s.DeleteClient(ctx, "kbo_used"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.GetGrant(ctx, "g1"); !errors.Is(err, oauth.ErrNotFound) {
		t.Error("deleting a client takes its grants with it")
	}
	if err := s.DeleteClient(ctx, "kbo_used"); !errors.Is(err, oauth.ErrNotFound) {
		t.Errorf("a second delete: %v", err)
	}
}
