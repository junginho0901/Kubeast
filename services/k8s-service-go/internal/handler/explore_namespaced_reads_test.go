package handler

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// Explore opens a link that names a namespace through the console's namespaced routes (`/cluster/namespaces/{ns}/…`,
// the gateway sends them here as `/api/v1/namespaces/{ns}/…`) and not through the query pool. These hold the six routes
// it reads through: a grant limited to namespaces is refused a namespace outside it before any store is asked, and the
// store is asked for that namespace only, for a limited grant and for one that is not. The label names a store is
// configured with are held by TestReadsAcrossNamespacesReadTheStreamsAStructuredSearchReads and the traces' and
// VictoriaLogs' tests of the same routes; this holds that the two checks stand on the routes as registered.

const exploreScopeNS = `resource.k8s.cluster.name = "kubeast" && resource.k8s.namespace.name = "apps"`

type exploreRoute struct {
	name    string
	pattern string
	query   string
}

var exploreRoutes = []exploreRoute{
	{"logsearch query", "/api/v1/namespaces/{namespace}/logsearch/query", "q=" + url.QueryEscape(`{app="web"}`)},
	{"logsearch logql", "/api/v1/namespaces/{namespace}/logsearch/logql", "q=" + url.QueryEscape(`count_over_time({app="web"}[5m])`)},
	{"logsearch labels", "/api/v1/namespaces/{namespace}/logsearch/labels", ""},
	{"traces search", "/api/v1/namespaces/{namespace}/traces/search", "q=" + url.QueryEscape(`{ status = error }`)},
	{"traces metrics", "/api/v1/namespaces/{namespace}/traces/metrics", "q=" + url.QueryEscape(`{ } | rate()`)},
	{"traces trace", "/api/v1/namespaces/{namespace}/traces/trace/00f92f3577b34da6a3ce929d0e0e4736", ""},
}

func exploreRouter(logs *logSearchFixture, tr *traceFixture) http.Handler {
	r := chi.NewRouter()
	r.Group(func(g chi.Router) {
		g.Use(logs.h.NamespaceScopeMiddleware)
		g.Get("/api/v1/namespaces/{namespace}/logsearch/query", logs.h.LogQLNamespace)
		g.Get("/api/v1/namespaces/{namespace}/logsearch/logql", logs.h.LogQLSearchNamespace)
		g.Get("/api/v1/namespaces/{namespace}/logsearch/labels", logs.h.LogLabelsNamespace)
		g.Get("/api/v1/namespaces/{namespace}/traces/search", tr.h.TraceSearchNamespace)
		g.Get("/api/v1/namespaces/{namespace}/traces/metrics", tr.h.TraceMetricsNamespace)
		g.Get("/api/v1/namespaces/{namespace}/traces/trace/{traceID}", tr.h.TraceGetNamespace)
	})
	return r
}

func TestExploreNamespacedReadsAreHeldToTheGrantAndAskTheStoreForOneNamespace(t *testing.T) {
	logs := newLogQLFixture(t, lokiAnswers("panic: boom"))
	tr := newTraceFixture(t, func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(`{"traces":[],"series":[]}`)) })
	router := exploreRouter(logs, tr)
	users := 0
	call := func(route exploreRoute, ns string, perms auth.TokenPayload) int {
		users++
		perms.UserID = fmt.Sprintf("u%d", users)
		path := strings.Replace(route.pattern, "{namespace}", ns, 1)
		if route.query != "" {
			path += "?" + route.query
		}
		req := httptest.NewRequest(http.MethodGet, path, nil)
		ctx := auth.WithPayload(cluster.WithID(req.Context(), cluster.ID("self")), perms)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req.WithContext(ctx))
		return rec.Code
	}
	limited := auth.TokenPayload{Perms: auth.PermissionMatrix{"*": {"resource.pod.read"}}, Namespaces: map[string][]string{"self": {"apps"}}}
	whole := auth.TokenPayload{Perms: auth.PermissionMatrix{"*": {"resource.pod.read"}}}
	asked := func() int { return len(logs.queries) + len(tr.requests) }

	for _, route := range exploreRoutes {
		// outside the grant: refused, nothing asked of a store, no check of the cluster
		before := asked()
		reviews := len(logs.reviews) + len(tr.reviews)
		if code := call(route, "db", limited); code != http.StatusForbidden || asked() != before || len(logs.reviews)+len(tr.reviews) != reviews {
			t.Errorf("%s, limited grant, namespace db: %d, stores asked %d times", route.name, code, asked()-before)
		}
		// inside it, and for a grant that is not limited: answered, for that one namespace only
		for name, grant := range map[string]auth.TokenPayload{"limited": limited, "whole": whole} {
			logsBefore, tracesBefore := len(logs.queries), len(tr.requests)
			if code := call(route, "apps", grant); code == http.StatusForbidden || code == http.StatusUnauthorized {
				t.Errorf("%s, %s grant, namespace apps: %d", route.name, name, code)
			}
			for _, q := range logs.queries[logsBefore:] {
				if !strings.Contains(q, `k8s_namespace_name="apps"`) || strings.Contains(q, `k8s_namespace_name=~`) {
					t.Errorf("%s, %s grant: the log store was asked %q", route.name, name, q)
				}
			}
			for _, r := range tr.requests[tracesBefore:] {
				if q := r.URL.Query().Get("q"); q != "" && !strings.Contains(q, exploreScopeNS) {
					t.Errorf("%s, %s grant: the trace store was asked %q", route.name, name, q)
				}
			}
		}
	}
	if len(logs.queries) == 0 || len(tr.requests) == 0 {
		t.Fatalf("the stores were never asked (%d, %d): the cases above prove nothing", len(logs.queries), len(tr.requests))
	}
}
