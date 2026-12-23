package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/api"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/answerheaders"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/metrics"
	"github.com/junginho0901/kubeast/services/pkg/probe"
)

// emptyStore holds no dashboard: every read of one is not found and the list is empty, so each route answers with what
// the service itself writes.
type emptyStore struct{}

func (emptyStore) List(context.Context, store.ListQuery) ([]store.Summary, string, error) {
	return nil, "", nil
}
func (emptyStore) Get(context.Context, string) (store.Dashboard, error) {
	return store.Dashboard{}, store.ErrNotFound
}
func (emptyStore) Head(context.Context, string) (store.Summary, error) {
	return store.Summary{}, store.ErrNotFound
}
func (emptyStore) Create(context.Context, store.Dashboard, string, store.Retention) (store.Dashboard, error) {
	return store.Dashboard{}, store.ErrNotFound
}
func (emptyStore) Update(context.Context, string, int, model.Dashboard, string, string, string, store.Retention, store.Check) (store.Dashboard, error) {
	return store.Dashboard{}, store.ErrNotFound
}
func (emptyStore) Delete(context.Context, string, store.Check) error { return store.ErrNotFound }
func (emptyStore) Versions(context.Context, string) ([]store.Version, error) {
	return nil, store.ErrNotFound
}
func (emptyStore) VersionDocument(context.Context, string, int) (model.Dashboard, error) {
	return model.Dashboard{}, store.ErrNotFound
}

type nopAudit struct{}

func (nopAudit) Write(context.Context, audit.Record) (int64, error) { return 1, nil }

var routeParam = regexp.MustCompile(`\{[^}]*\}`)

// Each route the server has, found by walking its router and the module's, is asked with no token, with a token and with
// a body that is no dashboard: what it answers has no header the gateway does not count on (services/pkg/answerheaders,
// as k8s-service's and auth-service's response_headers_test.go). The Go sources are read whole by that package's own
// test, which walks every service's.
func TestEveryAnswerOfARouteHasTheHeadersTheGatewayCountsOn(t *testing.T) {
	sg := newSigner(t)
	v := auth.NewJWTValidator(auth.JWKSConfig{JWKSURL: sg.jwks.URL, Issuer: "kubeast-auth", Audience: "kubeast"})
	m := metrics.New("dashboards")
	m.Route = metrics.ChiRoute
	pass := func(next http.Handler) http.Handler { return next }
	s := server{ready: probe.New(), metrics: m, signIn: v.Middleware, ping: pingOK, writable: pass,
		dashboards: &api.API{Store: emptyStore{}, Audit: nopAudit{}, Keep: store.Retention{Keep: 50}, NewID: uuid.NewString, ListLimit: api.DefaultListLimit}}
	h := s.handler()

	var routes [][2]string
	walk := func(prefix string, rs chi.Routes) {
		if err := chi.Walk(rs, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
			if !strings.HasSuffix(route, "/*") {
				routes = append(routes, [2]string{method, prefix + route})
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	walk("", h.(chi.Routes))
	walk(apiPrefix, s.moduleRouter().(chi.Routes))
	if len(routes) < 15 {
		t.Fatalf("only %d routes were found: the walk lost some", len(routes))
	}

	tok := sg.token(t, nil, time.Now().Add(time.Hour))
	id := "00000000-0000-4000-8000-000000000001"
	answers := map[int]int{}
	for _, route := range routes {
		method := route[0]
		path := strings.NewReplacer("{id}", id, "{version}", "1").Replace(route[1])
		path = routeParam.ReplaceAllString(path, "x")
		for who, token := range map[string]string{"no token": "", "a token": tok} {
			req := httptest.NewRequest(method, path, strings.NewReader("{}"))
			if token != "" {
				req.Header.Set("Authorization", "Bearer "+token)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			answers[rec.Code]++
			for _, fault := range answerheaders.Faults(rec.Header(), rec.Body.Bytes()) {
				t.Errorf("%s %s (%s, %d): %s", method, path, who, rec.Code, fault)
			}
		}
	}
	t.Logf("%d routes asked, answers by status %v", len(routes), answers)
	if answers[http.StatusUnauthorized] < 10 || answers[http.StatusNotFound] < 3 || answers[http.StatusOK] < 3 {
		t.Errorf("answers by status %v: the refusals and the answers were not read", answers)
	}
}
