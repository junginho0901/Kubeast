package auth

import (
	"encoding/base64"
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// cookieToken is a token by its header alone, which is all the cookie rules read.
func cookieToken(use, label string) string {
	header := `{"alg":"RS256"}`
	if use != "" {
		header = `{"Kubeast-Token-Use":"` + use + `","alg":"RS256"}`
	}
	return base64.RawURLEncoding.EncodeToString([]byte(header)) + "." + label + ".sig"
}

// TestSessionCookieCases holds the reading to testdata/session_cookie_cases.json, which ai-service's test reads too.
func TestSessionCookieCases(t *testing.T) {
	raw, err := os.ReadFile("testdata/session_cookie_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		About   string   `json:"about"`
		Name    string   `json:"name"`
		Headers []string `json:"headers"`
		Want    string   `json:"want"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil || len(cases) == 0 {
		t.Fatalf("cases: %d, %v", len(cases), err)
	}
	tokens := map[string]string{
		"session": cookieToken("", "session"), "host": cookieToken(TokenUseHostCookie, "host"),
		"headeronly": cookieToken(TokenUseHeaderOnly, "headeronly"), "oauth": cookieToken(TokenUseOAuth, "oauth"),
	}
	for _, c := range cases {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		for _, h := range c.Headers {
			for label, token := range tokens {
				h = strings.ReplaceAll(h, "{"+label+"}", token)
			}
			r.Header.Add("Cookie", h)
		}
		want := c.Want
		if token, ok := tokens[want]; ok {
			want = token
		}
		got, err := SessionCookieToken(r, c.Name)
		if err != nil {
			got = "refused"
		}
		if got != want {
			// the label only: a token's text stays out of the output
			for label, token := range tokens {
				got = strings.ReplaceAll(got, token, label)
			}
			t.Errorf("%s: got %q, want %q", c.About, got, c.Want)
		}
	}
}

func setCookies(w *httptest.ResponseRecorder) []string {
	var out []string
	for _, c := range w.Result().Cookies() {
		line := c.Name + "=" + c.Value
		if c.MaxAge < 0 {
			line = "clear " + c.Name
		}
		if c.Secure {
			line += " secure"
		}
		if c.Path != "/" || !c.HttpOnly || c.SameSite != http.SameSiteStrictMode || c.Domain != "" {
			line += " (attributes)"
		}
		out = append(out, line)
	}
	return out
}

func TestSessionCookieWrites(t *testing.T) {
	for _, c := range []struct {
		about string
		write func(w http.ResponseWriter)
		want  string
	}{
		{"set, Secure", func(w http.ResponseWriter) { SetSessionCookie(w, "kubeast.token", "v", 60, true) }, "__Host-kubeast.token=v secure"},
		{"set, plain http", func(w http.ResponseWriter) { SetSessionCookie(w, "kubeast.token", "v", 60, false) }, "kubeast.token=v"},
		{"set, unnamed", func(w http.ResponseWriter) { SetSessionCookie(w, "", "v", 60, true) }, "__Host-kubeast.token=v secure"},
		{"set, prefixed name", func(w http.ResponseWriter) { SetSessionCookie(w, "__Secure-x", "v", 60, true) }, "__Secure-x=v secure"},
		{"clear, Secure", func(w http.ResponseWriter) { ClearSessionCookie(w, "kubeast.token", true) }, "clear __Host-kubeast.token secure|clear kubeast.token secure"},
		{"clear, plain http", func(w http.ResponseWriter) { ClearSessionCookie(w, "kubeast.token", false) }, "clear __Host-kubeast.token secure|clear kubeast.token"},
		{"clear, prefixed name", func(w http.ResponseWriter) { ClearSessionCookie(w, "__Host-x", true) }, "clear __Host-x secure"},
		{"clear the plain name, Secure", func(w http.ResponseWriter) { ClearPlainSessionCookie(w, "kubeast.token", true) }, "clear kubeast.token secure"},
		{"clear the plain name, plain http", func(w http.ResponseWriter) { ClearPlainSessionCookie(w, "kubeast.token", false) }, ""},
		{"clear the plain name, prefixed name", func(w http.ResponseWriter) { ClearPlainSessionCookie(w, "__Secure-x", true) }, ""},
	} {
		w := httptest.NewRecorder()
		c.write(w)
		if got := strings.Join(setCookies(w), "|"); got != c.want {
			t.Errorf("%s: %q, want %q", c.about, got, c.want)
		}
	}
}

func TestHasBothSessionCookies(t *testing.T) {
	for header, want := range map[string]bool{
		"__Host-kubeast.token=a; kubeast.token=b": true,
		"__Host-kubeast.token=a":                  false,
		"kubeast.token=b":                         false,
	} {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.Header.Set("Cookie", header)
		if got := HasBothSessionCookies(r, "kubeast.token"); got != want {
			t.Errorf("%q: %v, want %v", header, got, want)
		}
	}
}

// The middleware reads the cookie JWKSConfig names, under its __Host- name too.
func TestMiddlewareReadsTheNamedCookie(t *testing.T) {
	s := newJWKSServer(t, "kid-a")
	v := newValidator(s)
	v.cfg.CookieName = "sid"
	tok := sign(t, s.key, "kid-a")
	mw := v.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) }))
	for name, want := range map[string]int{"__Host-sid": 200, "sid": 200, "kubeast.token": 401, "__Host-kubeast.token": 401} {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/sessions", nil)
		r.AddCookie(&http.Cookie{Name: name, Value: tok})
		rec := httptest.NewRecorder()
		mw.ServeHTTP(rec, r)
		if rec.Code != want {
			t.Errorf("cookie %s: %d, want %d", name, rec.Code, want)
		}
	}
}

// A request's cookies are read in session_cookie.go (the sign-in's) and in auth-service's oidc.go (the state cookie's)
// only, so that a new place cannot skip the rules; and every service that signs people in by cookie takes
// AUTH_COOKIE_NAME.
func TestCookiesAreReadInOnePlace(t *testing.T) {
	const services = "../.."
	goReads := regexp.MustCompile(`\.Cookie\(|\.Cookies\(\)|\.CookiesNamed\(|Header\.(Get|Values)\("Cookie"\)`)
	pyReads := regexp.MustCompile(`request\.cookies|\.cookies\.get\(|headers\.get(list)?\("cookie"`)
	allowed := map[string]bool{"pkg/auth/session_cookie.go": true, "auth-service-go/internal/handler/oidc.go": true, "ai-service/app/security.py": true}
	seen := 0
	err := filepath.WalkDir(services, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if name := d.Name(); name == "tests" || name == "node_modules" || name == "venv" || name == ".venv" {
				return filepath.SkipDir
			}
			return nil
		}
		reads := goReads
		switch {
		case strings.HasSuffix(path, "_test.go"):
			return nil
		case strings.HasSuffix(path, ".py"):
			reads = pyReads
		case !strings.HasSuffix(path, ".go"):
			return nil
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(services, path)
		if !reads.Match(raw) {
			return nil
		}
		if allowed[filepath.ToSlash(rel)] {
			seen++
			return nil
		}
		t.Errorf("%s reads a request's cookies: read the sign-in cookie with auth.SessionCookieToken", rel)
		return nil
	})
	if err != nil || seen != len(allowed) {
		t.Fatalf("found %d of the %d places that read cookies (%v)", seen, len(allowed), err)
	}
	for _, main := range []string{"k8s-service-go/cmd/server/main.go", "session-service-go/cmd/server/main.go", "dashboards-service-go/cmd/server/main.go"} {
		raw, err := os.ReadFile(filepath.Join(services, main))
		if err != nil || !regexp.MustCompile(`CookieName:\s+cfg\.AuthCookieName,`).Match(raw) {
			t.Errorf("%s does not hand AUTH_COOKIE_NAME to the sign-in check (%v)", main, err)
		}
	}
}
