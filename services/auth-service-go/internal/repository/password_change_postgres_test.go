package repository_test

import (
	"context"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
)

// A write of one's own password lands only on the account as it was read, so an administrator's reset made between the
// read and the write stands; a write that lands on nothing forgets no wrong confirmation.
func TestPostgresOnesOwnPasswordWriteKeepsAResetMadeMeanwhile(t *testing.T) {
	pool := migratedDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	role := roleID(t, pool, "t-change")
	now := time.Now().UTC()
	for _, id := range []string{"c", "d"} {
		if err := repo.CreateUser(ctx, &model.User{ID: id, Name: id, Email: id + "@example.com", RoleID: role, PasswordHash: "known", CreatedAt: now, UpdatedAt: now}); err != nil {
			t.Fatal(err)
		}
	}
	read := func(id string) *model.User {
		t.Helper()
		u, err := repo.GetUserByID(ctx, id)
		if err != nil || u == nil {
			t.Fatalf("%s: %v", id, err)
		}
		return u
	}
	counted := func() (n int) {
		t.Helper()
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM password_confirm_failures WHERE user_id = 'c' AND auth_time = 0`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if _, err := repo.CountPasswordConfirm(ctx, "c", 1); err != nil {
		t.Fatal(err)
	}

	before := read("c")
	for name, stale := range map[string]struct {
		hash    string
		version int
	}{"another hash": {"other", before.TokenVersion}, "another token_version": {"known", before.TokenVersion + 1}} {
		if _, ok, err := repo.UpdateUserPasswordEndingTokens(ctx, "c", stale.hash, "new", stale.version); err != nil || ok {
			t.Errorf("%s: written %v, %v", name, ok, err)
		}
	}
	if _, ok, err := repo.ReplaceTemporaryPassword(ctx, "c", "known", "new", before.TokenVersion); err != nil || ok {
		t.Errorf("replaced a password that is not temporary: %v %v", ok, err)
	}
	if _, ok, err := repo.SetOwnTemporaryPassword(ctx, nil, "c", "new", before.TokenVersion+1); err != nil || ok {
		t.Errorf("own reset over another token_version: %v %v", ok, err)
	}
	if after := read("c"); after.PasswordHash != "known" || after.TokenVersion != before.TokenVersion || counted() != 1 {
		t.Fatalf("a write of nothing changed something: %q %d, counts %d", after.PasswordHash, after.TokenVersion, counted())
	}

	version, ok, err := repo.UpdateUserPasswordEndingTokens(ctx, "c", "known", "known", before.TokenVersion)
	if err != nil || !ok || version != before.TokenVersion+1 || counted() != 0 {
		t.Fatalf("a change: %d %v %v, counts %d", version, ok, err, counted())
	}

	// Another's reset has no condition: of two the later one stands.
	for _, hash := range []string{"first", "second"} {
		if err := repo.SetTemporaryPassword(ctx, nil, "c", hash); err != nil {
			t.Fatal(err)
		}
	}
	if got := read("c").PasswordHash; got != "second" {
		t.Fatalf("after two resets: %q", got)
	}

	// Somebody who knows the password changes it (or resets their own) over and over while an administrator resets it
	// once: the reset stands. A round that never wrote would prove nothing, so the writes are counted.
	for name, write := range map[string]func(u *model.User) (int, bool, error){
		"change": func(u *model.User) (int, bool, error) {
			return repo.UpdateUserPasswordEndingTokens(ctx, "d", u.PasswordHash, "known", u.TokenVersion)
		},
		"own reset": func(u *model.User) (int, bool, error) {
			return repo.SetOwnTemporaryPassword(ctx, nil, "d", "known", u.TokenVersion)
		},
	} {
		for round := range 10 {
			if _, err := pool.Exec(ctx, `UPDATE auth_users SET password_hash = 'known' WHERE id = 'd'`); err != nil {
				t.Fatal(err)
			}
			session := read("d").TokenVersion
			started, done := make(chan struct{}), make(chan int)
			go func() {
				writes := 0
				defer func() { done <- writes }()
				for range 200 {
					u, err := repo.GetUserByID(ctx, "d")
					if err != nil || u == nil || u.TokenVersion != session || u.PasswordHash != "known" {
						return
					}
					v, ok, err := write(u)
					if err != nil || !ok {
						return
					}
					session = v
					if writes++; writes == 1 {
						close(started)
					}
				}
			}()
			<-started
			if err := repo.SetTemporaryPassword(ctx, nil, "d", "reset"); err != nil {
				t.Fatal(err)
			}
			if writes := <-done; writes == 0 {
				t.Fatalf("%s round %d never wrote", name, round)
			}
			if got := read("d").PasswordHash; got != "reset" {
				t.Fatalf("%s round %d: the reset was written over: %q", name, round, got)
			}
		}
	}
}
