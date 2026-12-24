package k8s

import (
	"context"
	"sort"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// storeRegistry is a registry that keeps stores, as PostgresRegistry does.
type storeRegistry struct {
	*mockRegistry
	stores map[cluster.ID][]cluster.Store
}

func (r *storeRegistry) GetStores(_ context.Context, id cluster.ID) ([]cluster.Store, error) {
	return r.stores[id], nil
}

func (r *storeRegistry) ClustersWithStores(_ context.Context, signal cluster.Signal) ([]cluster.ID, error) {
	var out []cluster.ID
	for id, list := range r.stores {
		for _, s := range list {
			if s.Signal == signal {
				out = append(out, id)
				break
			}
		}
	}
	return out, nil
}

// A cluster whose stores are all non-default has empty old columns and still reads its stores.
func TestClustersWithOnlyNonDefaultStoresAreListed(t *testing.T) {
	reg := &storeRegistry{
		mockRegistry: &mockRegistry{clusters: map[cluster.ID]cluster.Info{
			"old":      {ID: "old", LogSearchURL: "http://loki:3100"},
			"nodef":    {ID: "nodef"},
			"none":     {ID: "none"},
			"tracedef": {ID: "tracedef"},
		}},
		stores: map[cluster.ID][]cluster.Store{
			"nodef":    {{Signal: cluster.SignalLogs, Name: "app", Kind: "loki", URL: "http://app"}},
			"tracedef": {{Signal: cluster.SignalTraces, Name: "tempo", Kind: "tempo", URL: "http://t", ClusterValue: "c"}},
		},
	}
	s := &Service{registry: reg}
	got := s.LogStoreClusters(context.Background())
	sort.Strings(got)
	if strings.Join(got, ",") != "nodef,old" {
		t.Errorf("log clusters: %v", got)
	}
	tr := s.TraceStoreClusters(context.Background())
	if strings.Join(tr, ",") != "tracedef" {
		t.Errorf("trace clusters: %v", tr)
	}
}

func TestStoresOfReadTheAddressAndDropWhatCannotBeRead(t *testing.T) {
	stores := []cluster.Store{
		{Signal: cluster.SignalLogs, Name: "app", Kind: "loki", URL: "http://app/", Tenant: "t", ClusterValue: "c", IsDefault: true, AuthHeader: "Bearer x"},
		{Signal: cluster.SignalLogs, Name: "svc", Service: "mon/loki:3100"},
		{Signal: cluster.SignalLogs, Name: "bad", Service: "not a service"},
		{Signal: cluster.SignalTraces, Name: "tempo", Kind: "tempo", URL: "http://t", ClusterValue: "c"},
		{Signal: cluster.SignalTraces, Name: "novalue", Kind: "tempo", URL: "http://t"},
	}
	logs := logStoresOf("c1", stores)
	if len(logs) != 2 || logs[0].Name != "app" || !logs[0].Default || logs[0].Store.URL != "http://app" || !logs[0].Store.Registered ||
		logs[0].Store.AuthHeader != "Bearer x" || logs[0].Store.ClusterLabel != "c" || logs[1].Store.Service == nil {
		t.Fatalf("log stores: %+v", logs)
	}
	trs := traceStoresOf("c1", stores)
	if len(trs) != 1 || trs[0].Name != "tempo" || trs[0].Place.ClusterValue != "c" {
		t.Fatalf("trace stores: %+v", trs)
	}
}
