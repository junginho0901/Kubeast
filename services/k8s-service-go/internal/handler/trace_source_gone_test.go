package handler

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
)

// A read that names a trace store the cluster does not have (removed since, or another cluster's) is told so: the
// install's store does not answer in its name, and it is not a cluster without a trace store.
func TestATraceSourceTheClusterDoesNotHaveIsToldSo(t *testing.T) {
	f, s := ownStoreFixture(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`{"traces":[]}`)) })
	s.OwnStores = func(context.Context, string) []traces.NamedPlace {
		return []traces.NamedPlace{{Name: "tempo-b", Default: true, Place: traces.Place{Kind: traces.BackendTempo, URL: "http://127.0.0.1:1", Registered: true, ClusterValue: "b"}}}
	}
	for _, id := range []string{"self", "other"} { // the install's store reads self, and not other
		r := logSearchRequestAs(traceTarget("/api/v1/namespaces/shop/traces/search", `{ status = error }`)+"&since=30m", id, "shop", podReader)
		w := f.serve(f.h.TraceSearchNamespace, r.WithContext(traces.WithSource(r.Context(), "gone")))
		if w.Code != http.StatusNotFound || !strings.Contains(w.Body.String(), "tempo-b") || len(f.requests) != 0 {
			t.Errorf("%s: %d %s, %d reads of the install's store", id, w.Code, w.Body, len(f.requests))
		}
	}
}
