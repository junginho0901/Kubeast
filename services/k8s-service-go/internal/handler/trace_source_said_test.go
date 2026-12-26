package handler

import (
	"context"
	"net/http"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
)

// With two or more trace stores a read's answer says in a header which one it was read from.
func TestATraceReadSaysWhichStoreItRead(t *testing.T) {
	f, s := ownStoreFixture(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`{"traces":[]}`)) })
	s.OwnStores = func(context.Context, string) []traces.NamedPlace {
		return []traces.NamedPlace{{Name: "tempo-b", Default: true, Place: traces.Place{Kind: traces.BackendTempo, URL: "http://127.0.0.1:1", Registered: true, ClusterValue: "b"}}}
	}
	for id, want := range map[string]string{"self": "tempo-b", "other": ""} { // two stores (the install's too), and one
		r := logSearchRequestAs(traceTarget("/api/v1/namespaces/shop/traces/search", `{ status = error }`)+"&since=30m", id, "shop", podReader)
		if got := f.serve(f.h.TraceSearchNamespace, r).Header().Get("X-Kubeast-Trace-Source"); got != want {
			t.Errorf("%s: %q, want %q", id, got, want)
		}
	}
}
