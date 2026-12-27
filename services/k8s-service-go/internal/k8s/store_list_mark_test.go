package k8s

import (
	"context"
	"errors"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

type unlistableRegistry struct{ *mockRegistry }

func (unlistableRegistry) List(context.Context) ([]cluster.Info, error) {
	return nil, errors.New("registry down")
}

// A store-cluster list that could not read the registry says so to the caller that asked, and a read one does not.
func TestStoreClusterListsSayWhenTheRegistryWasNotRead(t *testing.T) {
	down := &Service{registry: unlistableRegistry{&mockRegistry{}}}
	up := &Service{registry: &mockRegistry{}}
	lists := map[string]func(*Service, context.Context) []string{
		"logs": (*Service).LogStoreClusters, "all logs": (*Service).LogStoreAllClusters,
		"traces": (*Service).TraceStoreClusters, "profiles": (*Service).ProfileStoreClusters,
	}
	for name, list := range lists {
		ctx, unread := WithListMark(context.Background())
		list(up, ctx)
		if unread() {
			t.Errorf("%s: a read list is marked unread", name)
		}
		list(down, ctx)
		if !unread() {
			t.Errorf("%s: a registry that does not answer is not marked", name)
		}
		list(down, context.Background()) // without a mark the list is read as before
	}
}
