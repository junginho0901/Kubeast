package k8s

import (
	"context"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

func TestProfileStoresOfKeepsTheReadableOnesAndTheirDefault(t *testing.T) {
	got := profileStoresOf("c1", []cluster.Store{
		{Signal: cluster.SignalProfiles, Name: "pyro", Kind: "pyroscope", URL: "http://p:4040/", ClusterValue: " c1 ", IsDefault: true, Tenant: " t "},
		{Signal: cluster.SignalProfiles, Name: "nokind", URL: "http://p", ClusterValue: "c1"},
		{Signal: cluster.SignalProfiles, Name: "noaddr", Kind: "pyroscope", ClusterValue: "c1"},
		{Signal: cluster.SignalProfiles, Name: "novalue", Kind: "pyroscope", URL: "http://p"},
		{Signal: cluster.SignalTraces, Name: "tempo", Kind: "tempo", URL: "http://t", ClusterValue: "c1"},
		{Signal: cluster.SignalProfiles, Name: "parca", Kind: cluster.StoreKindParca, URL: "http://parca:7070", ClusterValue: "c1"},
	})
	if len(got) != 2 || got[1].Place.Kind != "parca" {
		t.Fatalf("got %d stores: %+v", len(got), got)
	}
	p := got[0]
	if p.Name != "pyro" || !p.Default || p.Place.URL != "http://p:4040" || p.Place.ClusterValue != "c1" || p.Place.Tenant != "t" || p.Place.Kind != "pyroscope" {
		t.Fatalf("store %+v", p)
	}
}

// The clusters that registered a profile store are the profile reads' own-store clusters, as main.go wires them, so
// features.profileStore.clusters lists one the chart's map leaves out; a cluster with other signals' stores is not one.
func TestProfileStoreClustersListTheClustersWithAProfileStore(t *testing.T) {
	reg := &storeRegistry{
		mockRegistry: &mockRegistry{clusters: map[cluster.ID]cluster.Info{"a": {ID: "a"}, "b": {ID: "b"}, "c": {ID: "c"}}},
		stores: map[cluster.ID][]cluster.Store{
			"a": {{Signal: cluster.SignalProfiles, Name: "pyro", Kind: "pyroscope", URL: "http://p", ClusterValue: "a"}},
			"b": {{Signal: cluster.SignalTraces, Name: "tempo", Kind: "tempo", URL: "http://t", ClusterValue: "b"}},
		},
	}
	s := &Service{registry: reg}
	if got := s.ProfileStoreClusters(context.Background()); len(got) != 1 || got[0] != "a" {
		t.Fatalf("profile store clusters %v, want [a]", got)
	}
}
