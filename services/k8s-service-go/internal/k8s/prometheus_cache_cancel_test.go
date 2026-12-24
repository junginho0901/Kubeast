package k8s

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// A person who leaves the screen stops the store's read: the context the read runs on is cancelled, and nothing is left
// running at the store.
func TestAPromQueryOfAPersonWhoLeavesStopsAtTheStore(t *testing.T) {
	c := newPromQueryCache(time.Minute)
	var running atomic.Int32
	started := make(chan struct{})
	ctx, leave := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		_, err := c.doCtx(ctx, "c1|range", func(ctx context.Context) ([]map[string]interface{}, error) {
			running.Add(1)
			defer running.Add(-1)
			close(started)
			<-ctx.Done()
			return nil, ctx.Err()
		})
		done <- err
	}()
	<-started
	leave()
	if err := <-done; err == nil {
		t.Fatal("the read of a person who left answered")
	}
	if n := running.Load(); n != 0 {
		t.Fatalf("%d reads still run at the store after the only caller left", n)
	}
}

// The person whose read was under way leaving does not fail the others waiting for the same read: they get an answer
// from one more read of their own (the old singleflight gave them the leader's "context canceled").
func TestTheLeaderOfAReadLeavingFailsNoOneWhoWaits(t *testing.T) {
	c := newPromQueryCache(time.Minute)
	started := make(chan struct{})
	var reads atomic.Int32
	fetch := func(ctx context.Context) ([]map[string]interface{}, error) {
		if reads.Add(1) == 1 {
			close(started)
			<-ctx.Done()
			return nil, ctx.Err()
		}
		return []map[string]interface{}{{"metric": "a"}}, nil
	}
	leaderCtx, leave := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		_, _ = c.doCtx(leaderCtx, "c1|range", fetch)
	}()
	<-started
	got := make(chan error, 1)
	go func() {
		rows, err := c.doCtx(context.Background(), "c1|range", fetch)
		if err == nil && len(rows) != 1 {
			err = context.DeadlineExceeded
		}
		got <- err
	}()
	// the waiter has joined once the key has a next read
	for i := 0; i < 200 && c.reads.Waiting("c1|range") == 0; i++ {
		time.Sleep(5 * time.Millisecond)
	}
	leave()
	wg.Wait()
	if err := <-got; err != nil {
		t.Fatalf("the waiting caller failed with the leader's leaving: %v", err)
	}
}
