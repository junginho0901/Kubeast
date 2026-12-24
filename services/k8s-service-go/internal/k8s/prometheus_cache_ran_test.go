package k8s

import (
	"context"
	"testing"
	"time"
)

// The store's own count of what a read took (the answer's samples row) is of the read it made: a caller served from the
// cache, or by the read another caller's wait made, is told the store was not read for it, so a refresh that reads
// nothing from the store is not shown as a heavy read (5-8).
func TestACacheSaysWhetherTheStoreWasReadForTheCaller(t *testing.T) {
	c := newPromQueryCache(time.Minute)
	reads := 0
	fetch := func(context.Context) ([]map[string]interface{}, error) {
		reads++
		return []map[string]interface{}{{promStatsRow: int64(5)}}, nil
	}
	if _, ran, err := c.doCtxRan(context.Background(), "k", fetch); err != nil || !ran {
		t.Fatalf("the first read: ran %v, err %v, want the store read for it", ran, err)
	}
	if _, ran, err := c.doCtxRan(context.Background(), "k", fetch); err != nil || ran {
		t.Fatalf("the same read from the cache: ran %v, err %v, want not", ran, err)
	}
	if reads != 1 {
		t.Fatalf("the store was read %d times, want 1", reads)
	}
}

// A caller whose answer is a read another caller waited for, or who waited with it, is not the one the store's count is
// for either.
func TestAJoinedCallerIsNotToldTheStoreWasReadForIt(t *testing.T) {
	c := newPromQueryCache(0)
	release := make(chan struct{})
	started := make(chan struct{})
	slow := func(context.Context) ([]map[string]interface{}, error) {
		close(started)
		<-release
		return []map[string]interface{}{{promStatsRow: int64(5)}}, nil
	}
	quick := func(context.Context) ([]map[string]interface{}, error) {
		return []map[string]interface{}{{promStatsRow: int64(5)}}, nil
	}
	first := make(chan bool, 1)
	go func() {
		_, ran, _ := c.doCtxRan(context.Background(), "k", slow)
		first <- ran
	}()
	<-started
	second := make(chan bool, 1)
	third := make(chan bool, 1)
	go func() {
		_, ran, _ := c.doCtxRan(context.Background(), "k", quick)
		second <- ran
	}()
	for c.reads.Waiting("k") < 1 {
		time.Sleep(time.Millisecond)
	}
	go func() {
		_, ran, _ := c.doCtxRan(context.Background(), "k", quick)
		third <- ran
	}()
	for c.reads.Waiting("k") < 2 {
		time.Sleep(time.Millisecond)
	}
	close(release)
	if !<-first {
		t.Error("the caller that read alone was told the store was not read for it")
	}
	// of the two who waited, one's read ran the one more read and the other joined it: exactly one is told the store was
	// read for it, the one whose read it was, and the joined caller is not
	a, b := <-second, <-third
	if a == b {
		t.Errorf("of the two who waited exactly one is told the store was read for it, got (%v, %v)", a, b)
	}
}

// When the caller whose wait made the one more read leaves before it starts, the read still runs for those who stay,
// and one of them is told the store was read for it, so the store's count is not lost.
func TestTheCountOfAReadPassesToACallerWhoStaysWhenTheFirstWaiterLeaves(t *testing.T) {
	c := newPromQueryCache(0)
	release := make(chan struct{})
	started := make(chan struct{})
	slow := func(context.Context) ([]map[string]interface{}, error) {
		close(started)
		<-release
		return []map[string]interface{}{{promStatsRow: int64(5)}}, nil
	}
	quick := func(context.Context) ([]map[string]interface{}, error) {
		return []map[string]interface{}{{promStatsRow: int64(5)}}, nil
	}
	go func() { _, _, _ = c.doCtxRan(context.Background(), "k", slow) }()
	<-started
	leaving, leave := context.WithCancel(context.Background())
	gone := make(chan struct{})
	go func() {
		_, _, _ = c.doCtxRan(leaving, "k", quick)
		close(gone)
	}()
	for c.reads.Waiting("k") < 1 {
		time.Sleep(time.Millisecond)
	}
	stay := make(chan bool, 2)
	for i := 0; i < 2; i++ {
		go func() {
			_, ran, _ := c.doCtxRan(context.Background(), "k", quick)
			stay <- ran
		}()
		for c.reads.Waiting("k") < i+2 {
			time.Sleep(time.Millisecond)
		}
	}
	leave()
	<-gone
	close(release)
	a, b := <-stay, <-stay
	if a == b {
		t.Errorf("of the two who stayed exactly one is told the store was read for it, got (%v, %v)", a, b)
	}
}
