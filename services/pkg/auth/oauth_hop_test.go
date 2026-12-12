package auth

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const hopTestSecret = "0123456789abcdef0123456789abcdef"

func markedToken(t *testing.T, s *jwksServer) string {
	t.Helper()
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{
		"sub": "u1", "email": "u1@example.com", "role": "admin",
		"permissions": map[string][]string{"*": {"*"}},
		"iss":         "iss", "aud": "aud", "akid": "oauth:g1",
		"iat": time.Now().Unix(), "exp": time.Now().Add(time.Minute).Unix(),
	})
	tok.Header["kid"] = "kid-a"
	tok.Header["Kubeast-Token-Use"] = "oauth"
	out, err := tok.SignedString(s.key)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// A token made for an OAuth grant is taken from the Authorization header only together with the services' internal token.
func TestMiddleware_TakesAnOAuthTokenOnlyWithTheInternalToken(t *testing.T) {
	s := newJWKSServer(t, "kid-a")
	v := newValidator(s)
	oauthTok := markedToken(t, s)
	plainTok := sign(t, s.key, "kid-a")
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })
	mw := v.MiddlewareWithCookie("kubeast.token", ok)
	call := func(token string, hop ...string) int {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/namespaces", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		for _, h := range hop {
			req.Header.Add("X-Internal-Token", h)
		}
		rec := httptest.NewRecorder()
		mw.ServeHTTP(rec, req)
		return rec.Code
	}
	t.Setenv("INTERNAL_API_TOKEN", hopTestSecret)
	if got := call(oauthTok); got != http.StatusUnauthorized {
		t.Errorf("no internal token: %d, want 401", got)
	}
	if got := call(oauthTok, "wrong"); got != http.StatusUnauthorized {
		t.Errorf("a wrong internal token: %d, want 401", got)
	}
	if got := call(oauthTok, hopTestSecret[:len(hopTestSecret)-1]); got != http.StatusUnauthorized {
		t.Errorf("a prefix of the internal token: %d, want 401", got)
	}
	if got := call(oauthTok, hopTestSecret); got != http.StatusOK {
		t.Errorf("the right internal token: %d, want 200", got)
	}
	if got := call(plainTok); got != http.StatusOK {
		t.Errorf("a token that is not marked needs no internal token: %d", got)
	}
	t.Setenv("INTERNAL_API_TOKEN", "")
	if got := call(oauthTok, ""); got != http.StatusUnauthorized {
		t.Errorf("an unset secret takes no marked token, not even with an empty header: %d", got)
	}
}

func TestSetMarkedTokenHop_AddsTheInternalTokenForAMarkedTokenOnly(t *testing.T) {
	s := newJWKSServer(t, "kid-a")
	marked := "Bearer " + markedToken(t, s)
	plain := "Bearer " + sign(t, s.key, "kid-a")
	req := httptest.NewRequest(http.MethodGet, "/x", nil)
	SetMarkedTokenHop(req, marked, hopTestSecret)
	if got := req.Header.Get("X-Internal-Token"); got != hopTestSecret {
		t.Errorf("a marked token goes with the internal token: %q", got)
	}
	req = httptest.NewRequest(http.MethodGet, "/x", nil)
	SetMarkedTokenHop(req, plain, hopTestSecret)
	if _, set := req.Header["X-Internal-Token"]; set {
		t.Error("any other credential goes out as before")
	}
}
