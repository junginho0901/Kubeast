package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
)

// With a VictoriaTraces store a TraceQL metrics read the store does not serve is said in VictoriaTraces' words, not Tempo's.
func TestAPoolMetricsReadOnAVictoriaTracesStoreDoesNotSayTempo(t *testing.T) {
	f := &traceFixture{store: &memAudit{}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.requests = append(f.requests, r)
		http.NotFound(w, r)
	}))
	t.Cleanup(srv.Close)
	s, err := traces.New(traces.Config{
		Enabled: true, Backend: traces.BackendVictoriaTraces, URL: srv.URL,
		ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
		Clusters:     map[string]string{"self": "kubeast"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxTraces: 20, Timeout: 500 * time.Millisecond, PerUserPerMinute: 20,
	})
	if err != nil {
		t.Fatal(err)
	}
	f.h = &Handler{auditStore: f.store}
	f.h.SetTraceStore(s)
	f.h.logSearchCanI = func(context.Context, string) (bool, error) { return true, nil }
	pool := NewQueryPool(f.h, QueryPoolOptions{NamespaceScope: true})
	w := poolTraceRead(pool.TraceMetrics, traceTarget("/api/v1/traces/metrics", `{} | rate()`)+"&since=1h", logqlUser)
	d := detailOf(t, w)
	if w.Code != http.StatusNotFound || !strings.Contains(d, "VictoriaTraces") || strings.Contains(d, "Tempo 3.0") {
		t.Fatalf("%d %q", w.Code, d)
	}
}
