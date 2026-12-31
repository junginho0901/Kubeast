package security

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A token made for an OAuth grant travels in the Authorization header only. The gateway matches the marker as text,
// but Go reads a cookie more loosely (quotes dropped, spaces around the name trimmed), so the service itself refuses
// such a token from a cookie in every spelling it reads.
func TestAnOAuthTokenInACookieIsRefusedInEverySpellingTheServiceReads(t *testing.T) {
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
	const hopSecret = "0123456789abcdef0123456789abcdef"
	t.Setenv("INTERNAL_API_TOKEN", hopSecret)
	mw := AuthMiddleware(m, nil, "kubeast.token")
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })
	call := func(cookieHeader, authorization string) int {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/me", nil)
		req.Header.Set(auth.CSRFHeader, auth.CSRFHeaderValue)
		if cookieHeader != "" {
			req.Header.Set("Cookie", cookieHeader)
		}
		if authorization != "" {
			req.Header["Authorization"] = []string{authorization}
			req.Header.Set("X-Internal-Token", hopSecret)
		}
		rec := httptest.NewRecorder()
		mw(ok).ServeHTTP(rec, req)
		return rec.Code
	}
	cookies := map[string]string{
		"plain":                 "kubeast.token=" + oauthTok,
		"in quotes":             `kubeast.token="` + oauthTok + `"`,
		"space after the name":  "kubeast.token =" + oauthTok,
		"space before the name": "a=b;  kubeast.token=" + oauthTok,
	}
	for name, c := range cookies {
		if got := call(c, ""); got != http.StatusUnauthorized {
			t.Errorf("cookie %s: status %d, want 401", name, got)
		}
	}
	if got := call("", "Bearer "+oauthTok); got != http.StatusOK {
		t.Errorf("the same token in the Authorization header is taken: %d", got)
	}
	if got := call("", "Bearer  "+oauthTok); got != http.StatusOK {
		t.Errorf("Go's trim of Unicode space takes it from the header too, which only the gateway refuses outside the MCP address: %d", got)
	}
	sessionTok, _ := m.CreateToken("u1", "u1@example.com", "Member", perms, roles, nil, 0)
	if got := call(`kubeast.token="`+sessionTok+`"`, ""); got != http.StatusOK {
		t.Errorf("a session token in a quoted cookie is still taken: %d", got)
	}
}
