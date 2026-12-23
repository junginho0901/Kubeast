package main

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/metrics"
	"github.com/junginho0901/kubeast/services/pkg/probe"
)

const testKid = "test-key"

// signer stands in for auth-service: its JWKS is served to the validator the server checks tokens with.
type signer struct {
	key  *rsa.PrivateKey
	jwks *httptest.Server
}

func newSigner(t *testing.T) *signer {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	s := &signer{key: key}
	s.jwks = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []map[string]string{{
			"kty": "RSA", "kid": testKid, "use": "sig", "alg": "RS256",
			"n": base64.RawURLEncoding.EncodeToString(key.N.Bytes()),
			"e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(key.E)).Bytes()),
		}}})
	}))
	t.Cleanup(s.jwks.Close)
	return s
}

// token signs a token as auth-service issues one, with key (the signer's own when nil).
func (s *signer) token(t *testing.T, key *rsa.PrivateKey, expires time.Time) string {
	t.Helper()
	if key == nil {
		key = s.key
	}
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{
		"sub": "u1", "email": "u1@example.com", "role": "admin",
		"permissions": map[string][]string{"*": {"*"}},
		"iss":         "kubeast-auth", "aud": "kubeast",
		"iat": time.Now().Add(-time.Minute).Unix(), "exp": expires.Unix(),
	})
	tok.Header["kid"] = testKid
	signed, err := tok.SignedString(key)
	if err != nil {
		t.Fatal(err)
	}
	return signed
}

// newTestServer is the server as main builds it, with the database's ping given by the test.
func newTestServer(t *testing.T, s *signer, ping func(context.Context) error) (server, http.Handler) {
	t.Helper()
	v := auth.NewJWTValidator(auth.JWKSConfig{JWKSURL: s.jwks.URL, Issuer: "kubeast-auth", Audience: "kubeast"})
	m := metrics.New("dashboards")
	m.Route = metrics.ChiRoute
	srv := server{ready: probe.New(), metrics: m, signIn: v.Middleware, ping: ping}
	return srv, srv.handler()
}

func pingOK(context.Context) error { return nil }

func do(h http.Handler, method, path string, header http.Header, cookie *http.Cookie) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	for k, vs := range header {
		for _, v := range vs {
			req.Header.Add(k, v)
		}
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func bearer(tok string) http.Header {
	return http.Header{"Authorization": {"Bearer " + tok}}
}

func detail(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var body struct {
		Detail string `json:"detail"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body %q is not JSON: %v", rec.Body.String(), err)
	}
	return body.Detail
}

func TestTheAPIAnswersNoOneWithoutAValidToken(t *testing.T) {
	s := newSigner(t)
	_, h := newTestServer(t, s, pingOK)
	foreign, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name   string
		header http.Header
		want   string
	}{
		{"no token", nil, "Missing Authorization header"},
		{"not a token", bearer("not-a-token"), "Invalid token"},
		{"signed by another key", bearer(s.token(t, foreign, time.Now().Add(time.Hour))), "Invalid token"},
		{"expired", bearer(s.token(t, nil, time.Now().Add(-time.Second))), "Invalid token"},
	} {
		for _, path := range []string{apiPrefix, apiPrefix + "/", apiPrefix + "/d1", apiPrefix + "/d1/versions", apiPrefix + "/d1/versions/1", apiPrefix + "/import", apiPrefix + "/import/preview", apiPrefix + "/d1/export"} {
			for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete} {
				rec := do(h, method, path, c.header, nil)
				if rec.Code != http.StatusUnauthorized {
					t.Fatalf("%s: %s %s = %d, want 401", c.name, method, path, rec.Code)
				}
				if got := detail(t, rec); got != c.want {
					t.Fatalf("%s: %s %s says %q, want %q", c.name, method, path, got, c.want)
				}
			}
		}
	}
}

func TestASignedInRequestPassesTheCheckToTheModulesRouter(t *testing.T) {
	s := newSigner(t)
	_, h := newTestServer(t, s, pingOK)
	tok := s.token(t, nil, time.Now().Add(time.Hour))
	for _, path := range []string{apiPrefix, apiPrefix + "/d1"} {
		rec := do(h, http.MethodGet, path, bearer(tok), nil)
		// The module has no route yet: a request past the check gets the router's JSON 404, not a refusal.
		if rec.Code != http.StatusNotFound {
			t.Fatalf("GET %s with a valid token = %d, want 404", path, rec.Code)
		}
		if got := detail(t, rec); got != "Not found: no API has this path" {
			t.Fatalf("GET %s with a valid token says %q", path, got)
		}
	}
}

func TestTheSessionCookieSignsInAndAWriteByItNeedsTheCSRFHeader(t *testing.T) {
	s := newSigner(t)
	_, h := newTestServer(t, s, pingOK)
	cookie := &http.Cookie{Name: "kubeast.token", Value: s.token(t, nil, time.Now().Add(time.Hour))}
	if rec := do(h, http.MethodGet, apiPrefix+"/d1", nil, cookie); rec.Code != http.StatusNotFound {
		t.Fatalf("GET by cookie = %d, want 404 (signed in)", rec.Code)
	}
	rec := do(h, http.MethodPost, apiPrefix, nil, cookie)
	if rec.Code != http.StatusForbidden || detail(t, rec) != "Missing X-Requested-With header" {
		t.Fatalf("POST by cookie without the header = %d %q, want 403", rec.Code, rec.Body.String())
	}
	csrf := http.Header{"X-Requested-With": {"XMLHttpRequest"}}
	if rec := do(h, http.MethodPost, apiPrefix, csrf, cookie); rec.Code != http.StatusNotFound {
		t.Fatalf("POST by cookie with the header = %d, want 404 (signed in)", rec.Code)
	}
}

func TestTheProbesAskForNoSignInAndReadinessEndsOnLeave(t *testing.T) {
	s := newSigner(t)
	srv, h := newTestServer(t, s, pingOK)
	for _, path := range []string{"/livez", "/readyz", "/health", "/metrics"} {
		if rec := do(h, http.MethodGet, path, nil, nil); rec.Code != http.StatusOK {
			t.Fatalf("GET %s without a token = %d, want 200", path, rec.Code)
		}
	}
	srv.ready.Leave()
	if rec := do(h, http.MethodGet, "/readyz", nil, nil); rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("GET /readyz after Leave = %d, want 503", rec.Code)
	}
	if rec := do(h, http.MethodGet, "/livez", nil, nil); rec.Code != http.StatusOK {
		t.Fatalf("GET /livez after Leave = %d, want 200", rec.Code)
	}
}

func TestReadinessAndLivenessDoNotAskTheDatabase(t *testing.T) {
	s := newSigner(t)
	asked := 0
	_, h := newTestServer(t, s, func(context.Context) error { asked++; return errors.New("connection refused") })
	for _, path := range []string{"/livez", "/readyz"} {
		if rec := do(h, http.MethodGet, path, nil, nil); rec.Code != http.StatusOK {
			t.Fatalf("GET %s with the database down = %d, want 200", path, rec.Code)
		}
	}
	if asked != 0 {
		t.Fatalf("the probes asked the database %d times", asked)
	}
}

func TestHealthSaysWhetherTheDatabaseAnswersWithoutItsError(t *testing.T) {
	s := newSigner(t)
	for _, c := range []struct {
		ping   func(context.Context) error
		status string
		db     string
	}{
		{pingOK, "healthy", "connected"},
		{func(context.Context) error { return errors.New("dial tcp 192.0.2.7:5432: connection refused") }, "degraded", "disconnected"},
	} {
		_, h := newTestServer(t, s, c.ping)
		rec := do(h, http.MethodGet, "/health", nil, nil)
		var body map[string]string
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if rec.Code != http.StatusOK || body["status"] != c.status || body["database"] != c.db || body["service"] != "dashboards-service" {
			t.Fatalf("/health = %d %v, want 200 %s %s", rec.Code, body, c.status, c.db)
		}
		if strings.Contains(rec.Body.String(), "192.0.2.7") {
			t.Fatalf("/health names the database's address: %s", rec.Body.String())
		}
	}
}

func TestTheMetricsCountTheAPIByRoutePatternAndLeaveTheProbesOut(t *testing.T) {
	s := newSigner(t)
	_, h := newTestServer(t, s, pingOK)
	tok := s.token(t, nil, time.Now().Add(time.Hour))
	do(h, http.MethodGet, apiPrefix+"/d1", nil, nil)
	do(h, http.MethodGet, apiPrefix+"/d2", nil, nil)
	do(h, http.MethodGet, apiPrefix+"/d3", bearer(tok), nil)
	for _, path := range []string{"/livez", "/readyz", "/health"} {
		do(h, http.MethodGet, path, nil, nil)
	}
	rec := do(h, http.MethodGet, "/metrics", nil, nil)
	body, _ := io.ReadAll(rec.Body)
	scrape := string(body)
	for _, want := range []string{
		// promhttp writes the method in lower case.
		`kubeast_http_requests_total{code="401",method="get",route="/api/v1/dashboards/*",service="dashboards"} 2`,
		`kubeast_http_requests_total{code="404",method="get",route="/api/v1/dashboards/*",service="dashboards"} 1`,
		`kubeast_http_requests_in_flight{service="dashboards"} 0`,
	} {
		if !strings.Contains(scrape, want) {
			t.Fatalf("the scrape has no line %q:\n%s", want, grepLines(scrape, "kubeast_http_requests"))
		}
	}
	for _, probePath := range []string{"/livez", "/readyz", "/health", "/d1", "/d2", "/d3"} {
		if strings.Contains(scrape, `route="`+probePath+`"`) {
			t.Fatalf("the scrape counts %s by its path:\n%s", probePath, grepLines(scrape, "kubeast_http_requests"))
		}
	}
}

func TestAPathOutsideTheAPIIsAJSON404(t *testing.T) {
	s := newSigner(t)
	_, h := newTestServer(t, s, pingOK)
	rec := do(h, http.MethodGet, "/api/v1/clusters", nil, nil)
	if rec.Code != http.StatusNotFound || detail(t, rec) != "Not found: no API has this path" {
		t.Fatalf("GET /api/v1/clusters = %d %q, want the JSON 404", rec.Code, rec.Body.String())
	}
}

func grepLines(text, substr string) string {
	var out []string
	for _, line := range strings.Split(text, "\n") {
		if strings.Contains(line, substr) && !strings.HasPrefix(line, "#") {
			out = append(out, line)
		}
	}
	return strings.Join(out, "\n")
}
