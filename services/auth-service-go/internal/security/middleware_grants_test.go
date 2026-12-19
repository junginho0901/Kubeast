package security

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// auth-service's own routes read a marked token's grants themselves (the lookup the other services make is
// auth-service's own route): the grants function, and nothing of the token's.
func TestAuthMiddleware_AMarkedTokenIsGrantedWhatTheGrantsLookupSays(t *testing.T) {
	m := chartSizedManager(t)
	perms, roles := grantsOf(50, []string{"Read"}, builtinLists())
	tok, err := m.CreateToken("u1", "u1@example.com", "Member", perms, roles, nil, 1)
	if err != nil {
		t.Fatal(err)
	}
	claims, _ := m.ValidateToken(tok)
	if !auth.GrantsByLookup(claims) {
		t.Fatal("the token is not marked")
	}
	read := func(mw func(http.Handler) http.Handler) (auth.TokenPayload, int) {
		var got auth.TokenPayload
		rec := httptest.NewRecorder()
		req := httptest.NewRequest("GET", "/api/v1/auth/me", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { got, _ = auth.FromContext(r.Context()) })).ServeHTTP(rec, req)
		return got, rec.Code
	}

	var asked struct {
		user, akid string
		tv         int
	}
	granted := func(_ context.Context, userID, akid string, tv int) (auth.TokenGrants, error) {
		asked.user, asked.akid, asked.tv = userID, akid, tv
		return auth.TokenGrants{Perms: auth.PermissionMatrix{"c1": {"menu.dashboard"}}, Roles: map[string]string{"c1": "Read"}, Namespaces: map[string][]string{"c1": {"web"}}}, nil
	}
	got, code := read(AuthMiddleware(m, nil, "kubeast.token", granted))
	if code != http.StatusOK || len(got.Perms) != 1 || !got.Perms.HasForCluster("menu.dashboard", "c1") || got.Roles["c1"] != "Read" || got.Namespaces["c1"][0] != "web" {
		t.Fatalf("%d %+v", code, got)
	}
	if asked.user != "u1" || asked.akid != "" || asked.tv != 1 {
		t.Fatalf("asked %+v", asked)
	}

	// no lookup given: nothing is granted
	got, code = read(AuthMiddleware(m, nil, "kubeast.token"))
	if code != http.StatusOK || len(got.Perms) != 0 || len(got.Roles) != 0 {
		t.Fatalf("no lookup: %d %+v", code, got)
	}

	// a lookup that fails refuses the request (503), granting nothing
	failing := func(context.Context, string, string, int) (auth.TokenGrants, error) {
		return auth.TokenGrants{}, errors.New("database")
	}
	_, code = read(AuthMiddleware(m, nil, "kubeast.token", failing))
	if code != http.StatusServiceUnavailable {
		t.Fatalf("failing lookup: %d", code)
	}
}

// The token of an API key that does not fit is marked too, and its lookup is the key's: the lookup is asked with its akid.
func TestAuthMiddleware_AMarkedKeyTokenAsksForTheKeysGrants(t *testing.T) {
	m := chartSizedManager(t)
	big, bigRoles := grantsOf(50, []string{"Read"}, builtinLists())
	tok, err := m.CreateAPIKeyToken("u1", "u1@example.com", "Member", big, bigRoles, nil, 2, "key-1")
	if err != nil {
		t.Fatal(err)
	}
	var akid string
	lookup := func(_ context.Context, _ string, k string, _ int) (auth.TokenGrants, error) {
		akid = k
		return auth.TokenGrants{Perms: auth.PermissionMatrix{"c1": {"resource.pod.read"}}}, nil
	}
	var got auth.TokenPayload
	req := httptest.NewRequest("GET", "/api/v1/auth/me", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	AuthMiddleware(m, nil, "kubeast.token", lookup)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { got, _ = auth.FromContext(r.Context()) })).ServeHTTP(httptest.NewRecorder(), req)
	if akid != "key-1" || len(got.Perms) != 1 || got.APIKeyID != "key-1" {
		t.Fatalf("akid %q payload %+v", akid, got)
	}
}

// A token that holds its grants is never sent to the grants lookup.
func TestAuthMiddleware_ATokenThatHoldsItsGrantsDoesNotAskForGrants(t *testing.T) {
	m := chartSizedManager(t)
	asked := false
	spy := func(context.Context, string, string, int) (auth.TokenGrants, error) {
		asked = true
		return auth.TokenGrants{Perms: auth.PermissionMatrix{"other": {"*"}}}, nil
	}
	small := auth.PermissionMatrix{"c": {"resource.pod.read"}}
	signIn, _ := m.CreateToken("u1", "u1@example.com", "Member", small, map[string]string{"c": "Read"}, nil, 1)
	key, _ := m.CreateAPIKeyToken("u1", "u1@example.com", "Member", small, map[string]string{"c": "Read"}, nil, 1, "key-1")
	for name, tok := range map[string]string{"sign-in": signIn, "key": key} {
		var got auth.TokenPayload
		req := httptest.NewRequest("GET", "/api/v1/auth/me", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		AuthMiddleware(m, nil, "kubeast.token", spy)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { got, _ = auth.FromContext(r.Context()) })).ServeHTTP(httptest.NewRecorder(), req)
		if asked || len(got.Perms) != 1 || !got.Perms.HasForCluster("resource.pod.read", "c") {
			t.Fatalf("%s: asked %v perms %v", name, asked, got.Perms)
		}
	}
}

// The reads for a marked token are kept 30 s by person, key and version: the same token's requests read once, a new
// version (a grant changed) reads at once, another key reads for itself, and a read that failed is not kept.
func TestCachedGrants_KeepsAReadByPersonKeyAndVersion(t *testing.T) {
	reads := 0
	fail := false
	lookup := func(_ context.Context, userID, akid string, tv int) (auth.TokenGrants, error) {
		reads++
		if fail {
			return auth.TokenGrants{}, errors.New("database")
		}
		return auth.TokenGrants{Roles: map[string]string{userID + "|" + akid: "Read"}}, nil
	}
	cached := CachedGrants(lookup, time.Minute)
	ctx := context.Background()
	for i := 0; i < 5; i++ {
		if _, err := cached(ctx, "u1", "", 3); err != nil {
			t.Fatal(err)
		}
	}
	if reads != 1 {
		t.Fatalf("five requests of one token read %d times", reads)
	}
	if _, err := cached(ctx, "u1", "", 4); err != nil || reads != 2 {
		t.Fatalf("a new version: reads %d err %v", reads, err)
	}
	if g, _ := cached(ctx, "u1", "key-1", 3); g.Roles["u1|key-1"] != "Read" || reads != 3 {
		t.Fatalf("another key reads for itself: %v reads %d", g.Roles, reads)
	}
	if g, _ := cached(ctx, "u2", "", 3); g.Roles["u2|"] != "Read" || reads != 4 {
		t.Fatalf("another person: %v reads %d", g.Roles, reads)
	}
	fail = true
	if _, err := cached(ctx, "u3", "", 3); err == nil {
		t.Fatal("a failed read is an error")
	}
	fail = false
	if _, err := cached(ctx, "u3", "", 3); err != nil || reads != 6 {
		t.Fatalf("a failed read is not kept: reads %d err %v", reads, err)
	}
	// past its time it reads again
	short := CachedGrants(lookup, time.Millisecond)
	before := reads
	_, _ = short(ctx, "u9", "", 1)
	time.Sleep(3 * time.Millisecond)
	_, _ = short(ctx, "u9", "", 1)
	if reads != before+2 {
		t.Fatalf("past the time: %d reads", reads-before)
	}
}

// The version and the grants a marked token reads after it share one TokenVersionReadTimeout: a version read that
// takes most of it leaves the grants read the rest, and one that does not end is refused (503) at the limit, not at the
// request's own deadline.
func TestAuthMiddleware_TheGrantsReadSharesTheVersionReadsLimit(t *testing.T) {
	const timeout = time.Second
	was := TokenVersionReadTimeout
	TokenVersionReadTimeout = timeout
	t.Cleanup(func() { TokenVersionReadTimeout = was })
	freshPacing(t, ReadInMiddleware)

	m := chartSizedManager(t)
	perms, roles := grantsOf(50, []string{"Read"}, builtinLists())
	tok, err := m.CreateToken("u1", "u1@example.com", "Member", perms, roles, nil, 1)
	if err != nil {
		t.Fatal(err)
	}
	slowVersion := func(ctx context.Context, userID, apiKeyID string) (auth.SessionState, error) {
		time.Sleep(300 * time.Millisecond)
		return auth.SessionState{Version: 1}, nil
	}
	var left time.Duration
	hangingGrants := func(ctx context.Context, userID, akid string, tv int) (auth.TokenGrants, error) {
		deadline, ok := ctx.Deadline()
		if !ok {
			return auth.TokenGrants{}, errors.New("the grants read has no deadline")
		}
		left = time.Until(deadline)
		<-ctx.Done()
		return auth.TokenGrants{}, ctx.Err()
	}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	started := time.Now()
	AuthMiddleware(m, slowVersion, "kubeast.token", hangingGrants)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("the request got through")
	})).ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("%d, want 503", rec.Code)
	}
	if left <= 0 || left > 800*time.Millisecond {
		t.Fatalf("the grants read had %v left, want what the version read left of %v (at most 800ms)", left, timeout)
	}
	if took := time.Since(started); took > timeout+2*time.Second {
		t.Fatalf("refused after %v, want about %v", took, timeout)
	}
}
