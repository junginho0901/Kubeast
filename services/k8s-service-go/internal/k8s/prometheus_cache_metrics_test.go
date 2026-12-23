package k8s

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
)

func cacheEventCount(t *testing.T, cache, event string) float64 {
	t.Helper()
	reg := prometheus.NewRegistry()
	reg.MustRegister(promCacheEvents)
	families, err := reg.Gather()
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range families {
		for _, m := range f.GetMetric() {
			labels := map[string]string{}
			for _, l := range m.GetLabel() {
				labels[l.GetName()] = l.GetValue()
			}
			if labels["cache"] == cache && labels["kind"] == "external" && labels["event"] == event {
				return m.GetCounter().GetValue()
			}
		}
	}
	t.Fatalf("no series %s/%s", cache, event)
	return 0
}

func externalCtx() context.Context {
	return withPromKind(context.Background(), &promSource{ext: &promExternal{}})
}

type cacheEvents struct{ hit, miss, join, store float64 }

func readCacheEvents(t *testing.T, cache string) cacheEvents {
	return cacheEvents{cacheEventCount(t, cache, "hit"), cacheEventCount(t, cache, "miss"), cacheEventCount(t, cache, "join"), cacheEventCount(t, cache, "store")}
}

func (a cacheEvents) since(b cacheEvents) cacheEvents {
	return cacheEvents{a.hit - b.hit, a.miss - b.miss, a.join - b.join, a.store - b.store}
}

// The same key twice within the TTL is one miss (the store read) and one store, then one hit.
func TestTheQueryCacheCountsAMissAStoreAndAHit(t *testing.T) {
	c := newPromQueryCache(time.Minute)
	before := readCacheEvents(t, "answers")
	fetch := func(context.Context) ([]map[string]interface{}, error) {
		return []map[string]interface{}{{"a": 1.0}}, nil
	}
	for i := 0; i < 2; i++ {
		if _, _, err := c.doCtxRan(externalCtx(), "k", fetch); err != nil {
			t.Fatal(err)
		}
	}
	if got, want := readCacheEvents(t, "answers").since(before), (cacheEvents{hit: 1, miss: 1, store: 1}); got != want {
		t.Fatalf("events %+v, want %+v", got, want)
	}
}

// A failed read stores nothing and counts no hit, and with the cache off (TTL 0) the store is read every time and
// nothing is stored.
func TestTheQueryCacheStoresNothingForAnErrorOrWithTTLZero(t *testing.T) {
	c := newPromQueryCache(time.Minute)
	before := readCacheEvents(t, "answers")
	_, _, err := c.doCtxRan(externalCtx(), "k", func(context.Context) ([]map[string]interface{}, error) { return nil, errors.New("down") })
	if err == nil {
		t.Fatal("no error")
	}
	if got := readCacheEvents(t, "answers").since(before); got != (cacheEvents{}) {
		t.Fatalf("an error counted %+v", got)
	}
	off := newPromQueryCache(0)
	before = readCacheEvents(t, "answers")
	fetch := func(context.Context) ([]map[string]interface{}, error) {
		return []map[string]interface{}{{"a": 1.0}}, nil
	}
	for i := 0; i < 2; i++ {
		if _, _, err := off.doCtxRan(externalCtx(), "k", fetch); err != nil {
			t.Fatal(err)
		}
	}
	if got, want := readCacheEvents(t, "answers").since(before), (cacheEvents{miss: 2}); got != want {
		t.Fatalf("TTL 0 events %+v, want %+v", got, want)
	}
}

// The cut cache counts the same, under its own cache label.
func TestTheCutCacheCountsAMissAStoreAndAHit(t *testing.T) {
	c := newPromCutCache(time.Minute)
	before := readCacheEvents(t, "cut")
	fetch := func(context.Context) (*promCutAnswer, error) { return &promCutAnswer{}, nil }
	for i := 0; i < 2; i++ {
		if _, _, err := c.doCtxRan(externalCtx(), "k", fetch); err != nil {
			t.Fatal(err)
		}
	}
	if got, want := readCacheEvents(t, "cut").since(before), (cacheEvents{hit: 1, miss: 1, store: 1}); got != want {
		t.Fatalf("events %+v, want %+v", got, want)
	}
}

// Of callers that wait on one read of a key, the one that takes the read's count is a miss and the other a join.
func TestTheQueryCacheCountsAJoinForACallerWhoWaitedOnAnothersRead(t *testing.T) {
	c := newPromQueryCache(0)
	release := make(chan struct{})
	started := make(chan struct{})
	done := make(chan struct{}, 3)
	quick := func(context.Context) ([]map[string]interface{}, error) {
		return []map[string]interface{}{{"a": 1.0}}, nil
	}
	before := readCacheEvents(t, "answers")
	go func() {
		_, _, _ = c.doCtxRan(externalCtx(), "k", func(context.Context) ([]map[string]interface{}, error) {
			close(started)
			<-release
			return quick(nil)
		})
		done <- struct{}{}
	}()
	<-started
	for i := 0; i < 2; i++ {
		go func() {
			_, _, _ = c.doCtxRan(externalCtx(), "k", quick)
			done <- struct{}{}
		}()
	}
	for c.reads.Waiting("k") < 2 {
		time.Sleep(time.Millisecond)
	}
	close(release)
	for i := 0; i < 3; i++ {
		<-done
	}
	got := readCacheEvents(t, "answers").since(before)
	if got.join < 1 || got.miss < 1 || got.hit != 0 {
		t.Fatalf("events %+v, want at least one miss and one join and no hit", got)
	}
}
