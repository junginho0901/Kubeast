package security

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A token made for an OAuth grant is taken from the Authorization header only together with the services' internal token.
func TestAnOAuthTokenInTheHeaderNeedsTheInternalToken(t *testing.T) {
	m, err := NewJWTManager(t.TempDir(), "iss", "aud", 5, false)
	if err != nil {
		t.Fatal(err)
	}
	perms := auth.PermissionMatrix{"c": {"resource.pod.read"}}
	roles := map[string]string{"c": "Read"}
	oauthTok, err := m.CreateAPIKeyToken("u1", "u1@example.com", "Member", perms, roles, nil, 0, "oauth:g1")
	if err != nil {
		t.Fatal(err)
	}
	sessionTok, err := m.CreateToken("u1", "u1@example.com", "Member", perms, roles, nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	const secret = "0123456789abcdef0123456789abcdef"
	mw := AuthMiddleware(m, nil, "kubeast.token")
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })
	call := func(token string, hop ...string) int {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		for _, h := range hop {
			req.Header.Add("X-Internal-Token", h)
		}
		rec := httptest.NewRecorder()
		mw(ok).ServeHTTP(rec, req)
		return rec.Code
	}
	t.Setenv("INTERNAL_API_TOKEN", secret)
	if got := call(oauthTok); got != http.StatusUnauthorized {
		t.Errorf("no internal token: %d, want 401", got)
	}
	if got := call(oauthTok, "wrong"); got != http.StatusUnauthorized {
		t.Errorf("a wrong internal token: %d, want 401", got)
	}
	if got := call(oauthTok, secret); got != http.StatusOK {
		t.Errorf("the right internal token: %d, want 200", got)
	}
	if got := call(sessionTok); got != http.StatusOK {
		t.Errorf("a token that is not marked needs no internal token: %d", got)
	}
	t.Setenv("INTERNAL_API_TOKEN", "")
	if got := call(oauthTok, ""); got != http.StatusUnauthorized {
		t.Errorf("an unset secret takes no marked token: %d", got)
	}
}
