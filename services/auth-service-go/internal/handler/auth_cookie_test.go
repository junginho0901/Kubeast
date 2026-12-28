package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
)

// The session cookie's Secure flag follows configuration, whatever
// X-Forwarded-Proto says: the chart's nginx rewrites that header to the
// scheme it was reached over, which is plain http behind a TLS-terminating
// proxy.
func TestSetAuthCookie_SecureFromConfig(t *testing.T) {
	for _, tc := range []struct {
		name   string
		secure bool
		proto  string
	}{
		{"secure config, http header", true, "http"},
		{"insecure config, https header", false, "https"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := &AuthHandler{cfg: config.Config{AuthCookieName: "kubeast.token", JWTExpiresMinutes: 60, CookieSecure: tc.secure}}
			rr := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", nil)
			req.Header.Set("X-Forwarded-Proto", tc.proto)
			h.setAuthCookie(rr, req, "tok")
			cookies := rr.Result().Cookies()
			want := "kubeast.token"
			if tc.secure {
				want = "__Host-kubeast.token"
			}
			if len(cookies) != 1 || cookies[0].Name != want {
				t.Fatalf("cookies = %v", cookies)
			}
			if cookies[0].Secure != tc.secure {
				t.Fatalf("Secure = %v, want %v (header %s must not decide)", cookies[0].Secure, tc.secure, tc.proto)
			}
			if !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteStrictMode {
				t.Fatalf("HttpOnly/SameSite unchanged: %+v", cookies[0])
			}
		})
	}
}

// The OIDC callback's clear of the state cookie follows the same configuration
// as the cookie it clears (OIDCLogin sets it with Secure: CookieSecure).
func TestOIDCCallbackStateCookieClear_SecureFromConfig(t *testing.T) {
	mgr, err := security.NewJWTManager(t.TempDir(), "iss", "aud", 5, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, secure := range []bool{true, false} {
		h := &AuthHandler{jwtMgr: mgr, auditStore: &memAuditStore{}, cfg: config.Config{CookieSecure: secure, OIDC: config.OIDCConfig{Enabled: true}}}
		rr := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/v1/auth/oidc/callback?state=s1&code=c1", nil)
		name, path := "kubeast.oidc", "/api/v1/auth/oidc"
		if secure {
			name, path = "__Host-kubeast.oidc", "/"
		}
		req.AddCookie(&http.Cookie{Name: name, Value: "not-a-signed-state"})
		h.OIDCCallback(rr, req)
		var cleared *http.Cookie
		for _, c := range rr.Result().Cookies() {
			if c.Name == name {
				cleared = c
			}
		}
		if cleared == nil || cleared.MaxAge >= 0 || cleared.Value != "" {
			t.Fatalf("secure=%v: state cookie not cleared: %+v", secure, cleared)
		}
		if cleared.Secure != secure {
			t.Fatalf("Secure = %v, want %v", cleared.Secure, secure)
		}
		if !cleared.HttpOnly || cleared.SameSite != http.SameSiteLaxMode || cleared.Path != path {
			t.Fatalf("HttpOnly/SameSite/Path unchanged: %+v", cleared)
		}
	}
}

// A __Host- state cookie is the only one a Secure install's callback takes: another host of the site can plant the plain
// name with its own signed state, to sign the person in to its account.
func TestOIDCCallbackRefusesAStateCookieUnderThePlainName(t *testing.T) {
	mgr, err := security.NewJWTManager(t.TempDir(), "iss", "aud", 5, false)
	if err != nil {
		t.Fatal(err)
	}
	cookie, err := signState(mgr.SharedSecret(), oidcState{State: "s1", Nonce: "n", Verifier: "v", Exp: time.Now().Add(time.Minute).Unix()})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		secure bool
		name   string
		taken  bool
	}{
		{true, "kubeast.oidc", false},
		{true, "__Host-kubeast.oidc", true},
		{false, "kubeast.oidc", true},
	} {
		h := &AuthHandler{jwtMgr: mgr, auditStore: &memAuditStore{}, cfg: config.Config{CookieSecure: c.secure, OIDC: config.OIDCConfig{Enabled: true}}}
		rr := httptest.NewRecorder()
		// error=denied: a callback that takes the state answers the provider's refusal before it reaches the provider
		req := httptest.NewRequest(http.MethodGet, "/api/v1/auth/oidc/callback?state=s1&error=denied", nil)
		req.AddCookie(&http.Cookie{Name: c.name, Value: cookie})
		h.OIDCCallback(rr, req)
		want := "oidc_state"
		if c.taken {
			want = "oidc_denied"
		}
		if got := rr.Header().Get("Location"); !strings.Contains(got, want) {
			t.Errorf("secure=%v, cookie %s: went to %q, want %s", c.secure, c.name, got, want)
		}
	}
}
