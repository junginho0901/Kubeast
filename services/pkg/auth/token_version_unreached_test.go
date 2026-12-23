package auth

import (
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// A token-version lookup that cannot reach auth-service, or whose reply breaks off, fails with a text that holds no
// address (it reaches the caller's answer), and keeps its cause.
func TestFetchTokenVersion_FailureTextHoldsNoAddress(t *testing.T) {
	refused := httptest.NewServer(http.NotFoundHandler())
	refusedURL := refused.URL
	refused.Close()
	cut := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "1000")
		_, _ = w.Write([]byte(`{"tv":`))
		conn, _, _ := w.(http.Hijacker).Hijack()
		_ = conn.(*net.TCPConn).SetLinger(0)
		_ = conn.Close()
	}))
	defer cut.Close()
	for name, url := range map[string]string{"refused": refusedURL, "cut mid-reply": cut.URL} {
		v := NewJWTValidator(JWKSConfig{JWKSURL: url, Issuer: "iss", Audience: "aud", TokenVersionURL: url})
		_, err := v.fetchTokenVersion("tok", "u1")
		if err == nil {
			t.Fatalf("%s: no error", name)
		}
		host := strings.TrimPrefix(url, "http://")
		if strings.Contains(err.Error(), host) || strings.Contains(err.Error(), "127.0.0.1") || errors.Unwrap(err) == nil || !strings.Contains(err.Error(), "auth-service") {
			t.Errorf("%s: %q", name, err)
		}
	}
}
