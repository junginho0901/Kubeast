package traces

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// A cluster whose settings could not be read is refused by every read of its traces, whichever store reads it, and the
// store is asked nothing.
func TestNamesUnreadable_EveryReadIsRefusedAndTheStoreIsNotAsked(t *testing.T) {
	var asked atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		_, _ = w.Write([]byte(`{"traces":[]}`))
	}))
	t.Cleanup(srv.Close)
	s := namesStore(t, srv.URL, "", nil)
	s.NamesUnreadable = func(_ context.Context, id string) bool { return id == "self" }
	now := time.Now()
	if _, err := s.Search(context.Background(), Scope{Cluster: "self", Namespace: "apps"}, "{}", now.Add(-time.Hour), now, 5, 3); !errors.Is(err, ErrNamesUnreadable) || errors.Is(err, ErrNotConfigured) {
		t.Fatalf("search: %v", err)
	}
	if _, err := s.Tags(context.Background(), Scope{Cluster: "self"}, "resource", "", now.Add(-time.Hour), now); !errors.Is(err, ErrNamesUnreadable) {
		t.Fatalf("tags: %v", err)
	}
	if _, err := s.AttributeProbe(context.Background(), "self", nil, now.Add(-time.Hour), now); !errors.Is(err, ErrNamesUnreadable) {
		t.Fatalf("probe: %v", err)
	}
	if _, err := s.Metrics(context.Background(), Scope{Cluster: "self", Namespace: "apps"}, "{} | rate()", now.Add(-time.Hour), now, time.Minute); !errors.Is(err, ErrNamesUnreadable) {
		t.Fatalf("metrics: %v", err)
	}
	if _, err := s.Trace(context.Background(), Scope{Cluster: "self", Namespace: "apps"}, "0123456789abcdef0123456789abcdef", now.Add(-time.Hour), now); !errors.Is(err, ErrNamesUnreadable) {
		t.Fatalf("trace: %v", err)
	}
	if n := asked.Load(); n != 0 {
		t.Fatalf("the store was asked %d times", n)
	}
	// the refusal comes before any store is looked for: a cluster the install does not list and that has no store of its
	// own is refused too while its settings cannot be read, not answered "not configured"
	s.NamesUnreadable = func(context.Context, string) bool { return true }
	if _, err := s.Search(WithSource(context.Background(), "mine"), Scope{Cluster: "unlisted", Namespace: "apps"}, "{}", now.Add(-time.Hour), now, 5, 3); !errors.Is(err, ErrNamesUnreadable) {
		t.Fatalf("a cluster with no store, named by source: %v", err)
	}
	s.NamesUnreadable = func(_ context.Context, id string) bool { return id == "self" }
	// a cluster the hook does not name reads as before
	if _, err := s.Search(context.Background(), Scope{Cluster: "other", Namespace: "apps"}, "{}", now.Add(-time.Hour), now, 5, 3); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("a cluster with no store: %v", err)
	}
}
