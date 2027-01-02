package k8s

import (
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"k8s.io/client-go/discovery"
	"k8s.io/client-go/rest"
)

// A miss that comes while a read is being put away asks for no second one: the lists it wants are the ones being kept.
// The read is held there by what it logs when a group does not answer.
func TestAMissWhileAReadIsKeptAsksForNoOther(t *testing.T) {
	var reads atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api":
			_, _ = w.Write([]byte(`{"kind":"APIVersions","versions":["v1"]}`))
		case "/api/v1":
			reads.Add(1)
			_, _ = w.Write([]byte(`{"kind":"APIResourceList","groupVersion":"v1","resources":[{"name":"configmaps","kind":"ConfigMap","namespaced":true,"verbs":["list"]}]}`))
		case "/apis":
			_, _ = w.Write([]byte(`{"kind":"APIGroupList","apiVersion":"v1","groups":[{"name":"down.example.com","versions":[{"groupVersion":"down.example.com/v1","version":"v1"}],"preferredVersion":{"groupVersion":"down.example.com/v1","version":"v1"}}]}`))
		default:
			w.WriteHeader(http.StatusServiceUnavailable)
		}
	}))
	t.Cleanup(srv.Close)
	disc, err := discovery.NewDiscoveryClientForConfig(&rest.Config{Host: srv.URL, QPS: -1})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{discovery: disc})
	ctx := context.Background()

	var missed atomic.Bool
	was := slog.Default()
	slog.SetDefault(slog.New(onRecord{was.Handler(), func(message string) {
		if message == "some API groups are not answering" && missed.CompareAndSwap(false, true) {
			s.newerAPIResources(ctx, time.Now())
		}
	}}))
	t.Cleanup(func() { slog.SetDefault(was) })

	if _, err := s.GetAPIResources(ctx); err != nil {
		t.Fatal(err)
	}
	// one read of discovery may ask twice when a group does not answer
	first := reads.Load()
	if _, err := s.GetAPIResources(ctx); err != nil {
		t.Fatal(err)
	}
	if !missed.Load() || reads.Load() != first {
		t.Fatalf("missed %v, %d reads after %d, want no more", missed.Load(), reads.Load(), first)
	}
}

// onRecord tells see of each record and writes none.
type onRecord struct {
	slog.Handler
	see func(message string)
}

func (h onRecord) Enabled(context.Context, slog.Level) bool { return true }

func (h onRecord) Handle(_ context.Context, r slog.Record) error {
	h.see(r.Message)
	return nil
}
