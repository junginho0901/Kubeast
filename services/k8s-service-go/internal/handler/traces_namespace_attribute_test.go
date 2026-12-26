package handler

import (
	"context"
	"net/http"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// features.traceStore.namespaceAttribute is the attribute a screen filters a cluster's spans by namespace with: the
// cluster's own name, else the installation's; absent where the cluster's names cannot be read.
func TestTraceStoreFeatureSaysTheNamespaceAttributeOfTheCluster(t *testing.T) {
	f, s := ownStoreFixture(t, func(http.ResponseWriter, *http.Request) {})
	s.Names = func(_ context.Context, id string) *cluster.TraceNames {
		if id != "vt" {
			return nil
		}
		return &cluster.TraceNames{Namespace: "team.space"}
	}
	s.NamesUnreadable = func(_ context.Context, id string) bool { return id == "jg" }
	at := func(id string) (interface{}, bool) {
		v, ok := f.h.traceStoreFeature(cluster.WithID(context.Background(), cluster.ID(id)))["namespaceAttribute"]
		return v, ok
	}
	if v, ok := at("vt"); ok {
		t.Fatalf("%v is in the answer with the dashboards module off", v)
	}
	f.h.SetModulesOn("dashboards")
	for id, want := range map[string]string{"vt": "team.space", "self": "k8s.namespace.name"} {
		if v, _ := at(id); v != want {
			t.Errorf("%s: %v, want %s", id, v, want)
		}
	}
	if v, ok := at("jg"); ok {
		t.Errorf("a name is told for unreadable settings: %v", v)
	}
}
