package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// A full gate does not keep a grant held to namespaces from being told that a metric has no namespace.
func TestTheOutOfScopeProbeDoesNotWaitAtAFullGate(t *testing.T) {
	_, pool, _ := newScopedPool(t, true)
	g := newByteGate(8 << 20)
	release := fillGate(t, g)
	defer release()
	answer := map[string]interface{}{}
	probe := g.middleware(3*time.Second, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pool.scoped(r.Context(), answer, []string{"a"}, `sum(rate(node_cpu_seconds_total[5m]))`)
	}))
	began := time.Now()
	probe.ServeHTTP(httptest.NewRecorder(), logSearchRequestAs("/api/v1/prometheus/query?query=up", "c1", "", scopedReader))
	out, _ := answer["outOfScope"].([]string)
	if strings.Join(out, ",") != "node_cpu_seconds_total" || time.Since(began) > 2*time.Second {
		t.Fatalf("after %v: %v", time.Since(began), answer)
	}
}
