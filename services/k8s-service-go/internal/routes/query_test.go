package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"sort"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/ws"
)

// The dashboards' panels' and variables' reads of the metrics, log and trace stores, as the query pool serves them.
var queryRoutes = []string{
	"GET /api/v1/logsearch/estimate",
	"GET /api/v1/logsearch/labels",
	"GET /api/v1/logsearch/logql",
	"GET /api/v1/logsearch/query",
	"GET /api/v1/logsearch/status",
	"GET /api/v1/profiles/flamechart",
	"GET /api/v1/profiles/labels",
	"GET /api/v1/profiles/render",
	"GET /api/v1/profiles/series",
	"GET /api/v1/profiles/status",
	"GET /api/v1/profiles/top",
	"GET /api/v1/profiles/types",
	"GET /api/v1/prometheus/labels",
	"GET /api/v1/prometheus/metrics",
	"GET /api/v1/prometheus/query",
	"GET /api/v1/prometheus/query_exemplars",
	"GET /api/v1/prometheus/query_range",
	"GET /api/v1/prometheus/status",
	"GET /api/v1/traces/metrics",
	"GET /api/v1/traces/search",
	"GET /api/v1/traces/trace",
}

// The gateway sends under /api/v1/obs/ the query pool's routes and no other path (the dashboards module's contract,
// routes of its /api/v1/obs/ entry), so with the pool off, when that prefix reaches k8s-service's own pods, none of
// k8s-service's other routes is reached by it (the review of 12-04, L3).
func TestTheGatewaySendsTheQueryPoolItsRoutesOnly(t *testing.T) {
	b, err := os.ReadFile("../../../../helm/kubeast/files/modules/dashboards.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var sent []string
	in := false
	for _, line := range strings.Split(string(b), "\n") {
		switch trimmed := strings.TrimSpace(line); {
		case trimmed == "routes:":
			in = true
		case in && strings.HasPrefix(trimmed, "- "):
			sent = append(sent, "GET /api/v1/"+strings.TrimPrefix(trimmed, "- "))
		default:
			in = false
		}
	}
	sort.Strings(sent)
	if strings.Join(sent, "\n") != strings.Join(queryRoutes, "\n") {
		t.Fatalf("the gateway sends\n%s\nthe pool serves\n%s", strings.Join(sent, "\n"), strings.Join(queryRoutes, "\n"))
	}
}

func TestAQueryServerServesTheMetricsAndLogStoreReadsOnly(t *testing.T) {
	got := sortedKeys(roleRoutes(t, config.RoleQuery))
	if strings.Join(got, "\n") != strings.Join(queryRoutes, "\n") {
		t.Fatalf("role query serves\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(queryRoutes, "\n"))
	}
}

// Each of them is a read the whole service and the API server serve under the same path, so the gateway's /api/v1/obs/
// reaches the same route on k8s-service when the pool is off; the stream server serves none, and the other roles serve
// what they served before the query role (TestTheWholeServiceIsTheAPIAndTheStreamsWithNothingInBoth).
func TestTheQueryServersRoutesAreReadsOfTheWholeService(t *testing.T) {
	all, api, stream := roleRoutes(t, config.RoleAll), roleRoutes(t, config.RoleAPI), roleRoutes(t, config.RoleStream)
	for _, route := range queryRoutes {
		if !strings.HasPrefix(route, "GET ") {
			t.Errorf("%s is not a read", route)
		}
		if !all[route] || !api[route] {
			t.Errorf("%s: role all %v, api %v; want both", route, all[route], api[route])
		}
		if stream[route] {
			t.Errorf("%s is served by the stream server", route)
		}
	}
}

func TestARouteTheQueryServerDoesNotServeIsNotFound(t *testing.T) {
	r := roleRouter(config.RoleQuery)
	for _, c := range []struct{ method, path string }{
		{http.MethodGet, "/api/v1/pods/all"},
		{http.MethodGet, "/api/v1/wsMultiplexer"},
		{http.MethodGet, "/api/v1/namespaces/default/pods/web/logs"},
		{http.MethodGet, "/api/v1/namespaces/default/pods/web/exec/ws"},
		{http.MethodGet, "/api/v1/namespaces/default/logsearch/query"},
		{http.MethodGet, "/api/v1/logsearch"},
		{http.MethodGet, "/api/v1/logsearch/patterns"},
		{http.MethodGet, "/api/v1/prometheus/rules"},
		{http.MethodGet, "/api/v1/prometheus/targets"},
		{http.MethodGet, "/api/v1/prometheus/tsdb"},
		{http.MethodGet, "/api/v1/traces/compare"},
		{http.MethodGet, "/api/v1/traces/tags"},
		{http.MethodGet, "/api/v1/traces/trace/0af7651916cd43dd8448eb211c80319c"},
		{http.MethodGet, "/api/v1/namespaces/default/traces/search"},
		{http.MethodGet, "/api/v1/alertstore/alerts"},
		{http.MethodGet, "/api/v1/gpu/metrics"},
		{http.MethodGet, "/api/v1/cluster/features"},
		{http.MethodPost, "/api/v1/alertstore/silences"},
		{http.MethodDelete, "/api/v1/namespaces/default/pods/web"},
	} {
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest(c.method, c.path, nil))
		if rec.Code != http.StatusNotFound {
			t.Errorf("role query: %s %s = %d, want 404", c.method, c.path, rec.Code)
		}
	}
}

// The Prometheus reads and the log store's status, which asks the store's health each time, take the person's minute
// on the pod (QUERY_POOL_PER_PERSON_PER_MINUTE, read when the routes are registered); the log reads keep the log
// search's own limit and audit row, so the pool's minute does not count them.
func TestTheQueryServersPrometheusReadsTakeThePersonsMinuteAndTheLogReadsDoNot(t *testing.T) {
	t.Setenv("QUERY_POOL_PER_PERSON_PER_MINUTE", "1")
	r := roleRouter(config.RoleQuery)
	get := func(path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		return rec
	}
	// a query with no PromQL is answered 400 before anything is read, so the handler needs no service here
	if rec := get("/api/v1/prometheus/query"); rec.Code != http.StatusBadRequest {
		t.Fatalf("first read: %d %s, want the handler's 400", rec.Code, rec.Body.String())
	}
	if rec := get("/api/v1/prometheus/query_range"); rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("second read in the minute: %d %s, want 429 with Retry-After", rec.Code, rec.Body.String())
	}
	if rec := get("/api/v1/logsearch/status"); rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("the log store's status past the minute: %d %s, want 429 with Retry-After", rec.Code, rec.Body.String())
	}
	// a panel query's exemplars take the minute only when they read the store: with the signal links off they read
	// nothing, so past the minute they still answer why
	if rec := get("/api/v1/prometheus/query_exemplars?query=up&start=1&end=2&step=1"); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"off"`) {
		t.Fatalf("exemplars with the signal links off, past the minute: %d %s, want 200 off", rec.Code, rec.Body.String())
	}
	for i := 0; i < 3; i++ {
		// no log search configured: the LogQL route's own 404, not the pool's 429
		if rec := get("/api/v1/logsearch/query"); rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), "LogQL queries are off") {
			t.Fatalf("log read %d: %d %s", i+1, rec.Code, rec.Body.String())
		}
	}
}

// queryHeadersRouter is a query server's routes as main.go registers them, on a cluster that does not answer.
func queryHeadersRouter(t *testing.T) chi.Router {
	t.Helper()
	svc, err := k8s.NewService(context.Background(), unreachableCluster{}, false, cache.New("", 0, 0, ""), k8s.ServiceOptions{NoInformers: true})
	if err != nil {
		t.Fatal(err)
	}
	h := handler.New(svc, config.Config{ModulesOn: []string{"dashboards"}}, nil)
	r := chi.NewRouter()
	r.Use(chimw.Recoverer)
	r.Group(func(g chi.Router) {
		g.Use(h.ReadGateMiddleware)
		RegisterRole(g, h, ws.NewMultiplexer(nil), config.RoleQuery)
	})
	return r
}

// The query server's answers — its refusals, its reads of a cluster that does not answer, the pool's own 400 and its
// 429 — have no header the gateway does not count on, as TestEveryRefusalAndFailureOfARouteHasTheHeadersTheGatewayCountsOn
// holds the whole service's.
func TestTheQueryServersAnswersHaveTheHeadersTheGatewayCountsOn(t *testing.T) {
	r := queryHeadersRouter(t)
	routes := everyRoute(t, r)
	if len(routes) != len(queryRoutes) {
		t.Fatalf("%d routes walked, want %d", len(routes), len(queryRoutes))
	}
	for _, route := range routes {
		holdToTheGateway(t, "refused", route[0], route[1], askFor(r, []string{"ai.tool.*"}, route[0], route[1]))
		holdToTheGateway(t, "cluster down", route[0], route[1], askFor(r, []string{"*"}, route[0], route[1]))
	}
	for _, path := range []string{"/api/v1/prometheus/query_range?query=up&start=1.5&end=2&step=1", "/api/v1/prometheus/query?query=up&time=x"} {
		rec := askFor(r, []string{"*"}, http.MethodGet, path)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%s: %d, want the pool's 400", path, rec.Code)
		}
		holdToTheGateway(t, "the pool's 400", http.MethodGet, path, rec)
	}
	t.Setenv("QUERY_POOL_PER_PERSON_PER_MINUTE", "1")
	limited := queryHeadersRouter(t)
	askFor(limited, []string{"*"}, http.MethodGet, "/api/v1/prometheus/status")
	rec := askFor(limited, []string{"*"}, http.MethodGet, "/api/v1/prometheus/status")
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("second read in the minute: %d, want 429", rec.Code)
	}
	holdToTheGateway(t, "the pool's 429", http.MethodGet, "/api/v1/prometheus/status", rec)
}

// main.go registers the pool's counts on a query server only, so the other roles' /metrics read as before.
func TestOnlyAQueryServerRegistersThePoolsCounts(t *testing.T) {
	raw, err := os.ReadFile("../../cmd/server/main.go")
	if err != nil {
		t.Fatal(err)
	}
	src := string(raw)
	if n := strings.Count(src, "handler.QueryPoolCollectors()"); n != 1 {
		t.Fatalf("main.go registers the pool's counts %d times, want once", n)
	}
	if !strings.Contains(src, "if role == config.RoleQuery {\n\t\tm.Registry.MustRegister(handler.QueryPoolCollectors()...)\n\t}") {
		t.Fatal("main.go registers the pool's counts outside a role query check")
	}
}
