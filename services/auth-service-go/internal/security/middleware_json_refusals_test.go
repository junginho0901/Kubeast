package security

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A refusal of the token middleware is a JSON body and says so in its Content-Type (ASVS 5.0 V4.1.1); the body is
// the bytes it was before, so the console reads the same detail.
func TestAuthMiddlewareRefusalsAreJSON(t *testing.T) {
	m := newTestManager(t)
	perms := auth.PermissionMatrix{"*": {"*"}}
	tok, _ := m.CreateToken("u1", "u1@example.com", "admin", perms, nil, nil, 1)
	pending, _ := m.CreateToken("u1", "u1@example.com", "Pending", auth.PermissionMatrix{}, nil, nil, 1)
	moved := func(context.Context, string, string) (auth.SessionState, error) {
		return auth.SessionState{Version: 2}, nil
	}
	ok := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })

	for _, c := range []struct {
		name    string
		lookup  TokenVersionLookup
		request func(*http.Request)
		status  int
		detail  string
	}{
		{"no credential", nil, func(*http.Request) {}, http.StatusUnauthorized, "Missing Authorization header"},
		{"not a bearer", nil, func(r *http.Request) { r.Header.Set("Authorization", "Basic x") }, http.StatusUnauthorized, "Invalid Authorization header"},
		{"cookie write without X-Requested-With", nil, func(r *http.Request) {
			r.Method = http.MethodPost
			r.AddCookie(&http.Cookie{Name: "kubeast.token", Value: tok})
		}, http.StatusForbidden, "Missing X-Requested-With header"},
		{"token not signed here", nil, func(r *http.Request) { r.Header.Set("Authorization", "Bearer x.y.z") }, http.StatusUnauthorized, "Invalid token"},
		{"version moved on", moved, func(r *http.Request) { r.Header.Set("Authorization", "Bearer "+tok) }, http.StatusUnauthorized, "Token revoked"},
		{"pending account", nil, func(r *http.Request) { r.Header.Set("Authorization", "Bearer "+pending) }, http.StatusForbidden, "Account pending approval"},
	} {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/sessions", nil)
		c.request(req)
		rec := httptest.NewRecorder()
		AuthMiddleware(m, c.lookup, "kubeast.token")(ok).ServeHTTP(rec, req)
		want := `{"detail":"` + c.detail + `"}` + "\n"
		if rec.Code != c.status || rec.Header().Get("Content-Type") != "application/json" || rec.Body.String() != want {
			t.Errorf("%s: %d %q %q, want %d application/json %q", c.name, rec.Code, rec.Header().Get("Content-Type"), rec.Body.String(), c.status, want)
		}
	}
}

// http.Error sends text/plain whatever the body: a refusal in this package goes through response.Error.
func TestNoRefusalInThisPackageIsSentAsPlainText(t *testing.T) {
	plain := regexp.MustCompile(`http\.Error\(`)
	files, _ := filepath.Glob("*.go")
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for _, loc := range plain.FindAllIndex(b, -1) {
			t.Errorf("%s:%d answers with http.Error", f, strings.Count(string(b[:loc[0]]), "\n")+1)
		}
	}
}
