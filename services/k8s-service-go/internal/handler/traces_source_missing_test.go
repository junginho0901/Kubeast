package handler

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
)

// A read that names a store the cluster does not have says so; the install store does not answer for it.
func TestAReadNamingATraceStoreTheClusterDoesNotHaveSaysSo(t *testing.T) {
	f, s := ownStoreFixture(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`{"traces":[]}`)) })
	s.OwnStores = func(context.Context, string) []traces.NamedPlace {
		return []traces.NamedPlace{{Name: "main", Default: true, Place: traces.Place{Kind: traces.BackendTempo, URL: "http://tempo.invalid", ClusterValue: "kubeast"}}}
	}
	r := logSearchRequestAs(traceTarget("/api/v1/traces/search", `{}`), "self", "", podReader)
	w := f.serve(f.h.TraceSearchAll, r.WithContext(traces.WithSource(r.Context(), "gone")))
	if d := detailOf(t, w); w.Code != http.StatusNotFound || !strings.HasPrefix(d, "trace store \"gone\" is not registered") || len(f.requests) != 0 {
		t.Fatalf("%d %q, %d store reads", w.Code, d, len(f.requests))
	}
}
