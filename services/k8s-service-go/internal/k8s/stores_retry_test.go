package k8s

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// flakyStores is a registry whose stores read fails fails times, or gives them with a header it could not read
// unreadable times, and then whole.
type flakyStores struct {
	*mockRegistry
	fails, unreadable int
	sawCanceled       bool
}

func (r *flakyStores) GetStores(ctx context.Context, _ cluster.ID) ([]cluster.Store, error) {
	if ctx.Err() != nil {
		r.sawCanceled = true
		return nil, ctx.Err()
	}
	if r.fails > 0 {
		r.fails--
		return nil, errors.New("database not answering")
	}
	s := cluster.Store{Signal: cluster.SignalMetrics, Name: "central", Kind: "prometheus", URL: "https://c.example", IsDefault: true, AuthHeader: "Bearer x"}
	if r.unreadable > 0 {
		r.unreadable--
		s.AuthHeader, s.AuthUnreadable = "", true
	}
	return []cluster.Store{s}, nil
}

// cancelable is a registry whose Get fails once its context is done, as a database read does, and counts its reads.
type cancelable struct {
	*flakyStores
	gets, lists int
}

func (r *cancelable) Get(ctx context.Context, id cluster.ID) (*cluster.Info, error) {
	r.gets++
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return r.mockRegistry.Get(ctx, id)
}

func (r *cancelable) GetStores(ctx context.Context, id cluster.ID) ([]cluster.Store, error) {
	r.lists++
	return r.flakyStores.GetStores(ctx, id)
}

// The build is every waiting request's: the one that started it leaving does not fail it, the cluster's own columns
// serve while the stores cannot be read, and a whole bundle reads nothing again.
func TestForBuildsForEveryoneWaitingAndReadsOnce(t *testing.T) {
	info := extCluster("a")
	info.PrometheusURL = "https://own.example"
	reg := &cancelable{flakyStores: &flakyStores{mockRegistry: &mockRegistry{def: "d", clusters: map[cluster.ID]cluster.Info{"d": extCluster("d"), "a": info}}}}
	saved := storesRetryAfter
	storesRetryAfter = time.Hour
	t.Cleanup(func() { storesRetryAfter = saved })
	// the service builds the default cluster's bundle at start; "a" is built by the request below
	s := newTestService(t, reg)
	gets, lists := reg.gets, reg.lists
	reg.fails = 1
	gone, cancel := context.WithCancel(context.Background())
	cancel()
	b, err := s.For(gone, "a")
	if err != nil {
		t.Fatalf("the build failed with its first caller gone: %v", err)
	}
	if b.promExt == nil {
		t.Fatal("the cluster's own metrics address does not serve while the stores cannot be read")
	}
	for range 3 {
		if again, err := s.For(context.Background(), "a"); err != nil || again != b {
			t.Fatal(err)
		}
	}
	if reg.gets-gets != 1 || reg.lists-lists != 1 {
		t.Fatalf("%d cluster reads and %d store reads within the pause", reg.gets-gets, reg.lists-lists)
	}
}

// A bundle built while the stores, or a store's header, could not be read reads them again, and a request that left
// does not fail the read the whole cluster shares.
func TestForReadsTheStoresAgainAfterAFailedRead(t *testing.T) {
	saved := storesRetryAfter
	storesRetryAfter = 20 * time.Millisecond
	t.Cleanup(func() { storesRetryAfter = saved })
	for name, reg := range map[string]*flakyStores{"the read failed": {fails: 1}, "a header was unreadable": {unreadable: 1}} {
		// the service builds the default cluster's bundle at start, so the failures are set after it
		fails, unreadable := reg.fails, reg.unreadable
		reg.fails, reg.unreadable = 0, 0
		reg.mockRegistry = &mockRegistry{def: "d", clusters: map[cluster.ID]cluster.Info{"d": extCluster("d"), "a": extCluster("a")}}
		s := newTestService(t, reg)
		reg.fails, reg.unreadable = fails, unreadable
		gone, cancel := context.WithCancel(context.Background())
		cancel()
		first, err := s.For(gone, "a")
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if reg.sawCanceled {
			t.Fatalf("%s: the stores were read on the request's own context", name)
		}
		if b, _ := s.For(context.Background(), "a"); b != first {
			t.Fatalf("%s: read again before its time", name)
		}
		time.Sleep(30 * time.Millisecond)
		b, err := s.For(context.Background(), "a")
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		n, ok := b.promStoreNamed("central")
		if !ok || n.ext.authHeader != "Bearer x" {
			t.Fatalf("%s: the store is still not read whole: %v %+v", name, ok, n)
		}
		time.Sleep(30 * time.Millisecond)
		if again, _ := s.For(context.Background(), "a"); again != b {
			t.Fatalf("%s: a whole bundle was dropped", name)
		}
	}
}

// slowStores is a registry whose stores read fails once and then takes held to answer.
type slowStores struct {
	*mockRegistry
	held  chan struct{}
	lists atomic.Int32 // two reads can be open at once
}

func (r *slowStores) GetStores(context.Context, cluster.ID) ([]cluster.Store, error) {
	switch r.lists.Add(1) {
	case 1: // the default cluster's, at start
		return nil, nil
	case 2:
		return nil, errors.New("database not answering")
	}
	<-r.held
	return []cluster.Store{{Signal: cluster.SignalMetrics, Name: "central", Kind: "prometheus", URL: "https://c.example", IsDefault: true}}, nil
}

// While the stores cannot be read, a read that names one is told so, not that the cluster has none; a read of the
// stores that does not end holds its request a moment only, and drops the bundle when it does end.
func TestAStoreReadThatDoesNotEndHoldsItsRequestAMomentOnly(t *testing.T) {
	saved := storesRetryAfter
	storesRetryAfter = 20 * time.Millisecond
	t.Cleanup(func() { storesRetryAfter = saved })
	reg := &slowStores{held: make(chan struct{}), mockRegistry: &mockRegistry{def: "d", clusters: map[cluster.ID]cluster.Info{"d": extCluster("d"), "a": extCluster("a")}}}
	s := newTestService(t, reg)
	in := cluster.WithID(context.Background(), "a")
	if err := s.PromSourceProblem(in, "central"); !errors.Is(err, ErrStoresUnreadable) {
		t.Fatalf("%v", err)
	}
	first, err := s.For(context.Background(), "a")
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(30 * time.Millisecond)
	began := time.Now()
	b, err := s.For(context.Background(), "a")
	if err != nil || b != first || time.Since(began) > 3*storesRetryWait {
		t.Fatalf("waited %v: %v", time.Since(began), err)
	}
	close(reg.held)
	for end := time.Now().Add(5 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		if b, _ := s.For(context.Background(), "a"); b != first {
			if _, ok := b.promStoreNamed("central"); !ok {
				t.Fatal("rebuilt without the store")
			}
			return
		}
		if time.Now().After(end) {
			t.Fatal("the bundle was never dropped")
		}
	}
}
