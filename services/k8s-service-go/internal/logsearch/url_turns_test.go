package logsearch

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// lokiAtURL is a store read by its URL that holds each read until gate opens, counting how many it holds at once; at
// the end it opens the gate before it closes, so a failed test does not wait on its held reads.
func lokiAtURL(t *testing.T, gate <-chan struct{}, open func()) (*httptest.Server, *atomic.Int32, *atomic.Int32) {
	t.Helper()
	var running, most atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := running.Add(1)
		defer running.Add(-1)
		for m := most.Load(); n > m && !most.CompareAndSwap(m, n); m = most.Load() {
		}
		if r.URL.Path != "/loki/api/v1/labels" {
			<-gate
		}
		_, _ = w.Write([]byte(streamsAnswer))
	}))
	t.Cleanup(func() { open(); srv.Close() })
	return srv, &running, &most
}

// Without LOG_SEARCH_URL_CONCURRENCY (0, the default) the reads of a store URL take no turn: as many go at once as
// come, as before.
func TestReadsOfAStoreURLTakeNoTurnByDefault(t *testing.T) {
	gate, open := newGate(t)
	srv, running, _ := lokiAtURL(t, gate, open)
	s, err := New(testConfig(srv.URL))
	if err != nil {
		t.Fatal(err)
	}
	errs := make(chan error, 12)
	for i := 0; i < 12; i++ {
		go func() { _, err := s.Search(context.Background(), searchOn("self")); errs <- err }()
	}
	waitFor(t, func() bool { return running.Load() == 12 }, "twelve reads at the store at once")
	open()
	for i := 0; i < 12; i++ {
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
	}
}

// With it set, the reads of one store URL take its turns, which the clusters reading that URL share: one past them
// waits for a turn, up to LOG_SEARCH_PROXY_QUEUE_SECONDS, then is answered busy; the status read does not wait.
func TestReadsOfAStoreURLTakeItsTurnsWhenSet(t *testing.T) {
	gate, open := newGate(t)
	srv, running, most := lokiAtURL(t, gate, open)
	cfg := testConfig(srv.URL)
	cfg.URLConcurrency, cfg.ProxyQueue = 2, 300*time.Millisecond
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	errs := make(chan error, 2)
	go func() { _, err := s.Search(context.Background(), searchOn("self")); errs <- err }()
	go func() { _, err := s.Search(context.Background(), searchOn("b")); errs <- err }()
	waitFor(t, func() bool { return running.Load() == 2 }, "two reads at the store")

	start := time.Now()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second) // a read sent anyway ends here, not at the gate
	defer cancel()
	_, err = s.Search(ctx, searchOn("self"))
	var busy *BusyError
	if !errors.Is(err, ErrBusy) || !errors.As(err, &busy) || !busy.URL || busy.Places != 2 || busy.RetryAfter != 300*time.Millisecond {
		t.Fatalf("a read past the turns: %v", err)
	}
	if !strings.Contains(err.Error(), "log store is busy") {
		t.Errorf("busy text %q: the AI's tools read it by these words", err)
	}
	if waited := time.Since(start); waited < 250*time.Millisecond {
		t.Errorf("answered busy after %s, want the wait first", waited)
	}
	st := s.Status(context.Background(), "b")
	if st["available"] != false || st["busy"] != true {
		t.Errorf("status while every turn is taken: %v", st)
	}
	if n := most.Load(); n != 2 {
		t.Errorf("%d reads at the store at once with 2 turns", n)
	}

	open()
	for i := 0; i < 2; i++ {
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
	}
	if n := s.urlPlacesOf(srv.URL).InUse(); n != 0 {
		t.Errorf("%d turns taken after the reads", n)
	}
	if _, err := s.Search(context.Background(), searchOn("self")); err != nil {
		t.Errorf("a read once the turns are back: %v", err)
	}
}

func TestStoreURLTurnsAreReadFromTheEnvironment(t *testing.T) {
	if c := LoadConfig(); c.URLConcurrency != 0 {
		t.Errorf("default %d, want 0 (no turns)", c.URLConcurrency)
	}
	t.Setenv("LOG_SEARCH_URL_CONCURRENCY", "4")
	if c := LoadConfig(); c.URLConcurrency != 4 {
		t.Errorf("URLConcurrency %d", c.URLConcurrency)
	}
	cfg := testConfig("http://loki:3100")
	cfg.URLConcurrency = -1
	if err := cfg.Validate(); err == nil || !strings.Contains(err.Error(), "LOG_SEARCH_URL_CONCURRENCY") {
		t.Errorf("below 0: %v", err)
	}
}
