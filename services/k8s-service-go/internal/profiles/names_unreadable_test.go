package profiles

import (
	"context"
	"errors"
	"net/http"
	"sync/atomic"
	"testing"
	"time"
)

// A cluster whose settings could not be read is refused by every read of its profiles and the store is asked nothing,
// yet it still counts as one that has profile reads (the refusal is what a read answers).
func TestNamesUnreadable_EveryReadIsRefusedAndTheStoreIsNotAsked(t *testing.T) {
	var asked atomic.Int32
	s := namedStore(t, func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		_, _ = w.Write([]byte(flameJSON))
	}, nil)
	s.NamesUnreadable = func(context.Context, string) bool { return true }
	_, err := s.Top(context.Background(), Scope{Cluster: "c1", Namespace: "shop"}, Filter{Type: "process_cpu:cpu:nanoseconds:cpu:nanoseconds", Service: "api"}, time.Now().Add(-time.Hour), time.Now(), 2)
	if !errors.Is(err, ErrNamesUnreadable) || errors.Is(err, ErrNotConfigured) {
		t.Fatalf("top: %v", err)
	}
	end := time.Now()
	scope := Scope{Cluster: "c1", Namespace: "shop"}
	filter := Filter{Type: "process_cpu:cpu:nanoseconds:cpu:nanoseconds", Service: "api"}
	if _, err := s.Render(context.Background(), scope, filter, end.Add(-time.Hour), end); !errors.Is(err, ErrNamesUnreadable) {
		t.Fatalf("render: %v", err)
	}
	if _, err := s.Types(context.Background(), scope, end.Add(-time.Hour), end); !errors.Is(err, ErrNamesUnreadable) {
		t.Fatalf("types: %v", err)
	}
	if _, _, err := s.Labels(context.Background(), scope, "", end.Add(-time.Hour), end); !errors.Is(err, ErrNamesUnreadable) {
		t.Fatalf("labels: %v", err)
	}
	if err := s.Ready(context.Background(), "c1"); !errors.Is(err, ErrNamesUnreadable) {
		t.Fatalf("ready: %v", err)
	}
	// the refusal comes before any store is looked for: a source named for a cluster that has no such store is refused too
	if _, err := s.Top(WithSource(context.Background(), "mine"), scope, filter, end.Add(-time.Hour), end, 2); !errors.Is(err, ErrNamesUnreadable) {
		t.Fatalf("top by a named source: %v", err)
	}
	if n := asked.Load(); n != 0 {
		t.Fatalf("the store was asked %d times", n)
	}
	if !s.Configured(context.Background(), "c1") {
		t.Error("a cluster with a store reads as not configured")
	}
	// the decided behaviour: a cluster with no store of its own counts too while its settings cannot be read
	if !s.Configured(context.Background(), "unlisted") {
		t.Error("a cluster with no store reads as not configured while its settings cannot be read")
	}
}
