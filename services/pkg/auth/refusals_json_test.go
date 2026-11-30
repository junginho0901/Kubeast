package auth

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/golang-jwt/jwt/v5"
)

// A refusal of the token middleware is a JSON body and says so in its Content-Type (ASVS 5.0 V4.1.1); the body is
// the bytes it was before, so the console reads the same detail.
func TestMiddlewareRefusalsAreJSON(t *testing.T) {
	s := newJWKSServer(t, "kid-a")
	v := newValidator(s)
	tok := sign(t, s.key, "kid-a")
	pending := signClaims(t, s.key, "kid-a", jwt.MapClaims{"role": "Pending", "permissions": map[string][]string{}})
	ok := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	mw := v.MiddlewareWithCookie("kubeast.token", ok)

	for _, c := range []struct {
		name    string
		request func(*http.Request)
		status  int
		detail  string
	}{
		{"no credential", func(*http.Request) {}, http.StatusUnauthorized, "Missing Authorization header"},
		{"cookie write without X-Requested-With", func(r *http.Request) {
			r.Method = http.MethodPost
			r.AddCookie(&http.Cookie{Name: "kubeast.token", Value: tok})
		}, http.StatusForbidden, "Missing X-Requested-With header"},
		{"token not signed here", func(r *http.Request) { r.Header.Set("Authorization", "Bearer x.y.z") }, http.StatusUnauthorized, "Invalid token"},
		{"pending account", func(r *http.Request) { r.Header.Set("Authorization", "Bearer "+pending) }, http.StatusForbidden, "Account pending approval"},
	} {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/pods", nil)
		c.request(req)
		rec := httptest.NewRecorder()
		mw.ServeHTTP(rec, req)
		want := `{"detail":"` + c.detail + `"}` + "\n"
		if rec.Code != c.status || rec.Header().Get("Content-Type") != "application/json" || rec.Body.String() != want {
			t.Errorf("%s: %d %q %q, want %d application/json %q", c.name, rec.Code, rec.Header().Get("Content-Type"), rec.Body.String(), c.status, want)
		}
	}
}
