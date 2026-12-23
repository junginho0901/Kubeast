package routes

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
)

// The reads the AI's tools make of the metrics, log and trace stores through k8s-service (role all or api) are counted
// as caller ai (kubeast_query_origin_reads_total), before the handler runs.
func TestTheAIsStoreReadsOfTheAPIRoutesAreCounted(t *testing.T) {
	r := chi.NewRouter()
	h := &handler.Handler{}
	RegisterPods(r, h)
	RegisterGPU(r, h)
	for _, path := range []string{
		"/api/v1/prometheus/query", "/api/v1/prometheus/query_range",
		"/api/v1/logsearch", "/api/v1/namespaces/a/logsearch", "/api/v1/logsearch/query", "/api/v1/logsearch/logql",
		"/api/v1/namespaces/a/logsearch/logql", "/api/v1/traces/search", "/api/v1/traces/metrics",
		"/api/v1/traces/trace/abc", "/api/v1/namespaces/a/traces/search",
	} {
		count := func(origin string) (hit bool) {
			req := httptest.NewRequest(http.MethodGet, path, nil)
			if origin != "" {
				req.Header.Set(handler.QueryOriginHeader, origin)
			}
			before := aiCount(t)
			func() {
				defer func() { _ = recover() }() // the zero Handler fails after the count
				r.ServeHTTP(httptest.NewRecorder(), req)
			}()
			return aiCount(t)-before == 1
		}
		if !count("ai") {
			t.Errorf("%s: a read with origin ai was not counted", path)
		}
		if count("dashboard/timeseries") {
			t.Errorf("%s: a console read was counted here", path)
		}
	}
}

func aiCount(t *testing.T) float64 {
	t.Helper()
	reg := prometheus.NewRegistry()
	reg.MustRegister(handler.QueryOriginCollectors()...)
	families, err := reg.Gather()
	if err != nil {
		t.Fatal(err)
	}
	var n float64
	for _, f := range families {
		for _, s := range f.GetMetric() {
			for _, p := range s.GetLabel() {
				if p.GetName() == "caller" && p.GetValue() == "ai" {
					n += s.GetCounter().GetValue()
				}
			}
		}
	}
	return n
}
