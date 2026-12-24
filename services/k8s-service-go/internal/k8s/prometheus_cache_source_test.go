package k8s

import (
	"context"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// The metrics read's cache and sharing key has a slot for the store's name from the start: an empty name is the
// cluster's default store, and two named stores of one cluster never share a key.
func TestPromCacheKeyHasASlotForTheStoreName(t *testing.T) {
	base := cluster.WithID(context.Background(), "c1")
	proxy := &promSource{proxy: &promServiceInfo{Namespace: "monitoring", Name: "prometheus", Port: 9090}}
	const path = "/api/v1/query?query=up"

	def := promCacheKey(base, proxy, path)
	if promCacheKey(WithPromSource(base, ""), proxy, path) != def {
		t.Fatalf("an empty store name is not the default store's key")
	}
	a := promCacheKey(WithPromSource(base, "thanos"), proxy, path)
	b := promCacheKey(WithPromSource(base, "mimir"), proxy, path)
	if a == b || a == def || b == def {
		t.Fatalf("stores of one cluster share a key: default %q, thanos %q, mimir %q", def, a, b)
	}
}
