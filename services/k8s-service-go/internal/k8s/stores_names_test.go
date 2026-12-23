package k8s

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// unreadableLogStore is a registry whose one store is a log store with a header that cannot be read.
type unreadableLogStore struct{ *mockRegistry }

func (unreadableLogStore) GetStores(context.Context, cluster.ID) ([]cluster.Store, error) {
	return []cluster.Store{{Signal: cluster.SignalLogs, Name: "logs", Kind: "loki", URL: "https://l.example", IsDefault: true, AuthUnreadable: true}}, nil
}

// A store's unreadable header leaves the stores' names known: a name the cluster has not is said not registered, not
// unreadable.
func TestAWrongStoreNameIsNotRegisteredWhileAHeaderIsUnreadable(t *testing.T) {
	saved := storesRetryAfter
	storesRetryAfter = time.Hour
	t.Cleanup(func() { storesRetryAfter = saved })
	s := newTestService(t, unreadableLogStore{&mockRegistry{def: "d", clusters: map[cluster.ID]cluster.Info{"d": extCluster("d"), "a": extCluster("a")}}})
	in := cluster.WithID(context.Background(), "a")
	var missing *PromSourceMissingError
	if err := s.PromSourceProblem(in, "centarl"); !errors.As(err, &missing) {
		t.Fatalf("PromSourceProblem = %v, want a missing store", err)
	}
}
