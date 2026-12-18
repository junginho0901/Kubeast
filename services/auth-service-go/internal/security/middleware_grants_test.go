package security

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// auth-service's own routes read a marked sign-in token's grants themselves (the lookup the other services make is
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

	granted := func(context.Context, string) (auth.TokenGrants, error) {
		return auth.TokenGrants{Perms: auth.PermissionMatrix{"c1": {"menu.dashboard"}}, Roles: map[string]string{"c1": "Read"}, Namespaces: map[string][]string{"c1": {"web"}}}, nil
	}
	got, code := read(AuthMiddleware(m, nil, "kubeast.token", granted))
	if code != http.StatusOK || len(got.Perms) != 1 || !got.Perms.HasForCluster("menu.dashboard", "c1") || got.Roles["c1"] != "Read" || got.Namespaces["c1"][0] != "web" {
		t.Fatalf("%d %+v", code, got)
	}

	// no lookup given: nothing is granted
	got, code = read(AuthMiddleware(m, nil, "kubeast.token"))
	if code != http.StatusOK || len(got.Perms) != 0 || len(got.Roles) != 0 {
		t.Fatalf("no lookup: %d %+v", code, got)
	}

	// a lookup that fails refuses the request (503), granting nothing
	failing := func(context.Context, string) (auth.TokenGrants, error) { return auth.TokenGrants{}, errors.New("database") }
	_, code = read(AuthMiddleware(m, nil, "kubeast.token", failing))
	if code != http.StatusServiceUnavailable {
		t.Fatalf("failing lookup: %d", code)
	}
}

// A token that holds its grants is never sent to the grants lookup, a key's token included.
func TestAuthMiddleware_ATokenThatHoldsItsGrantsDoesNotAskForGrants(t *testing.T) {
	m := chartSizedManager(t)
	asked := false
	spy := func(context.Context, string) (auth.TokenGrants, error) {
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
