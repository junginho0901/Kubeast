package auth

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// A token made for an OAuth grant is taken from the Authorization header only: Go reads a cookie more loosely than the
// gateway matches it (quotes dropped, spaces around the name trimmed), so the middleware refuses the marked token from
// a cookie in every spelling it reads.
func TestMiddleware_RefusesAnOAuthTokenFromACookie(t *testing.T) {
	s := newJWKSServer(t, "kid-a")
	v := newValidator(s)
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{
		"sub": "u1", "email": "u1@example.com", "role": "admin",
		"permissions": map[string][]string{"*": {"*"}},
		"iss":         "iss", "aud": "aud", "akid": "oauth:g1",
		"iat": time.Now().Unix(), "exp": time.Now().Add(time.Minute).Unix(),
	})
	tok.Header["kid"] = "kid-a"
	tok.Header["Kubeast-Token-Use"] = "oauth"
	oauthTok, err := tok.SignedString(s.key)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(oauthTok, OAuthTokenMarker) || !IsOAuthMarked(oauthTok) {
		t.Fatalf("the test token starts with the marker: %.60s", oauthTok)
	}
	sessionTok := sign(t, s.key, "kid-a")
	if IsOAuthMarked(sessionTok) {
		t.Fatal("a session token is not marked")
	}
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })
	const hopSecret = "0123456789abcdef0123456789abcdef"
	t.Setenv("INTERNAL_API_TOKEN", hopSecret)
	mw := v.MiddlewareWithCookie("kubeast.token", ok)
	call := func(cookie, authorization string) int {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/namespaces", nil)
		req.Header.Set(CSRFHeader, CSRFHeaderValue)
		if cookie != "" {
			req.Header.Set("Cookie", cookie)
		}
		if authorization != "" {
			req.Header["Authorization"] = []string{authorization}
			req.Header.Set("X-Internal-Token", hopSecret)
		}
		rec := httptest.NewRecorder()
		mw.ServeHTTP(rec, req)
		return rec.Code
	}
	for name, c := range map[string]string{
		"plain":                "kubeast.token=" + oauthTok,
		"in quotes":            `kubeast.token="` + oauthTok + `"`,
		"space after the name": "kubeast.token =" + oauthTok,
	} {
		if got := call(c, ""); got != http.StatusUnauthorized {
			t.Errorf("cookie %s: %d, want 401", name, got)
		}
	}
	if got := call("", "Bearer "+oauthTok); got != http.StatusOK {
		t.Errorf("the token in the Authorization header is taken (the MCP hops send it so): %d", got)
	}
	if got := call(`kubeast.token="`+sessionTok+`"`, ""); got != http.StatusOK {
		t.Errorf("a session token in a quoted cookie is taken: %d", got)
	}
}
