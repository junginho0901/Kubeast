package handler

import (
	"context"
	"net/http"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// The stores lists of features.logSearch and features.traceStore belong to the dashboards module's pickers: with the
// module off the key is not in the answer, so the answer is the bytes it was before the lists existed.
func TestTraceAndLogStoreListsAreInTheFeaturesOnlyWithTheModuleOn(t *testing.T) {
	f, ts := ownStoreFixture(t, func(http.ResponseWriter, *http.Request) {})
	ts.OwnStores = func(_ context.Context, id string) []traces.NamedPlace {
		if id != "jg" {
			return nil
		}
		return []traces.NamedPlace{{Name: "jaeger", Default: true, Place: traces.Place{Kind: traces.BackendJaeger, URL: "http://j", Registered: true, ClusterValue: "kb"}}}
	}
	ctx := cluster.WithID(context.Background(), "jg")
	if _, ok := f.h.traceStoreFeature(ctx)["stores"]; ok {
		t.Fatal("traceStore.stores is in the answer with the module off")
	}
	f.h.SetModulesOn("dashboards")
	if _, ok := f.h.traceStoreFeature(ctx)["stores"]; !ok {
		t.Fatal("traceStore.stores is missing with the module on")
	}

	ls, release, _ := serviceStoreFixture(t, true)
	defer release()
	ls.h.logSearch.OwnStores = func(_ context.Context, id string) []logsearch.NamedStore {
		if id != "own" {
			return nil
		}
		return []logsearch.NamedStore{{Name: "loki", Default: true, Store: logsearch.Store{URL: "http://l"}}}
	}
	lctx := cluster.WithID(context.Background(), "own")
	if _, ok := ls.h.logSearchFeature(lctx)["stores"]; ok {
		t.Fatal("logSearch.stores is in the answer with the module off")
	}
	ls.h.SetModulesOn("dashboards")
	if _, ok := ls.h.logSearchFeature(lctx)["stores"]; !ok {
		t.Fatal("logSearch.stores is missing with the module on")
	}
}

// "shared" of the metrics status: only with the module on, true for a store that holds other clusters' series (a
// cluster label value), false for one of its own, and no key when the status names no store.
func TestPrometheusStatusSaysSharedOnlyWithTheModuleOn(t *testing.T) {
	cases := []struct {
		name   string
		module bool
		status map[string]interface{}
		want   interface{} // nil = no key
	}{
		{"module off, shared store", false, map[string]interface{}{"source": "external", "cluster_label": "prod"}, nil},
		{"module off, proxy", false, map[string]interface{}{"source": "proxy"}, nil},
		{"external with a cluster label", true, map[string]interface{}{"source": "external", "cluster_label": "prod"}, true},
		{"external without a cluster label", true, map[string]interface{}{"source": "external", "cluster_label": ""}, false},
		{"proxy", true, map[string]interface{}{"source": "proxy"}, false},
		{"no store", true, map[string]interface{}{"source": "none", "available": false}, nil},
	}
	for _, c := range cases {
		h := &Handler{}
		if c.module {
			h.SetModulesOn("dashboards")
		}
		h.markSharedStore(c.status)
		got, has := c.status["shared"]
		if (c.want == nil) == has || (has && got != c.want) {
			t.Errorf("%s: shared = %v (present %v), want %v", c.name, got, has, c.want)
		}
	}
}
