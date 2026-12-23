package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// One person's tabs asking the same log read of a dashboard at the same moment cost the log store about two reads, not
// one a tab (5-3 for the log reads); another person's same read is a read of their own.
func TestTheSamePersonsTabsAskingTheSameLogReadReadTheStoreAtMostTwice(t *testing.T) {
	var reads atomic.Int32
	answers := lokiAnswers("line")
	f := newLogQLFixture(t, func(w http.ResponseWriter, r *http.Request) {
		reads.Add(1)
		time.Sleep(80 * time.Millisecond)
		answers(w, r)
	})
	pool := NewQueryPool(f.h, QueryPoolOptions{LogAuditWindow: 5 * time.Minute, LogReadsPerMinute: 1000, DashboardsURL: newDashboardsService(t).url})
	target := logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=1h&dashboard=d1")
	serve := pool.SharedLog(pool.LogQL)

	const tabs = 8
	codes := make([]int, tabs)
	var wg sync.WaitGroup
	for i := 0; i < tabs; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			codes[i] = poolLog(serve, target, logqlUser).Code
		}(i)
	}
	wg.Wait()
	for i, c := range codes {
		if c != http.StatusOK {
			t.Fatalf("tab %d: %d", i, c)
		}
	}
	if got := reads.Load(); got > 2 {
		t.Fatalf("%d tabs of one person reached the log store %d times, want at most 2", tabs, got)
	}

	// another person asking the same read while this one's is under way is never answered from it: A reads alone,
	// B (A's person) waits for one more read, C (another person) reads for themself, three reads in all. With the
	// claims out of the key C would wait with B and the store would be read twice.
	before := reads.Load()
	var other sync.WaitGroup
	other.Add(1)
	go func() {
		defer other.Done()
		poolLog(serve, target, logqlUser)
	}()
	for reads.Load() == before {
		time.Sleep(time.Millisecond)
	}
	for _, p := range []auth.TokenPayload{logqlUser, otherLogReader} {
		other.Add(1)
		go func(p auth.TokenPayload) {
			defer other.Done()
			if w := poolLog(serve, target, p); w.Code != http.StatusOK {
				t.Errorf("%s: %d", p.UserID, w.Code)
			}
		}(p)
	}
	other.Wait()
	if got := reads.Load() - before; got != 3 {
		t.Fatalf("a person's two reads and another's reached the store %d times, want 3", got)
	}
}

// The tabs whose read another tab's run answered are reads of their own for the audit fold (Q6): 8 tabs of one person
// are one row and 7 folded, as 8 reads one after another are, never fewer.
func TestTheTabsAnsweredByASharedLogReadAreFoldedAsReads(t *testing.T) {
	answers := lokiAnswers("line")
	f := newLogQLFixture(t, func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(80 * time.Millisecond)
		answers(w, r)
	})
	pool := NewQueryPool(f.h, QueryPoolOptions{LogAuditWindow: 5 * time.Minute, LogReadsPerMinute: 1000, DashboardsURL: newDashboardsService(t).url})
	pool.fold.after = func(time.Duration, func()) {}
	target := logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=1h&dashboard=d1")
	serve := pool.SharedLog(pool.LogQL)
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			poolLog(serve, target, logqlUser)
		}()
	}
	wg.Wait()
	pool.Flush(context.Background())
	f.store.mu.Lock()
	defer f.store.mu.Unlock()
	if len(f.store.rows) != 2 {
		t.Fatalf("%d rows, want the first read's and one summary", len(f.store.rows))
	}
	var sum map[string]any
	if err := json.Unmarshal(f.store.rows[1].After, &sum); err != nil || sum["summary"] != true || sum["folded"] != float64(7) {
		t.Fatalf("summary row %s (%v), want folded 7", f.store.rows[1].After, err)
	}
}

// A read that is not made for a dashboard the person may read writes a row each, so it is never shared.
func TestALogReadOutsideADashboardIsNotShared(t *testing.T) {
	var reads atomic.Int32
	answers := lokiAnswers("line")
	f := newLogQLFixture(t, func(w http.ResponseWriter, r *http.Request) {
		reads.Add(1)
		time.Sleep(60 * time.Millisecond)
		answers(w, r)
	})
	pool := NewQueryPool(f.h, QueryPoolOptions{LogAuditWindow: 5 * time.Minute, LogReadsPerMinute: 1000, DashboardsURL: newDashboardsService(t).url})
	target := logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=1h")
	serve := pool.SharedLog(pool.LogQL)
	var wg sync.WaitGroup
	for i := 0; i < 3; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			poolLog(serve, target, logqlUser)
		}()
	}
	wg.Wait()
	if got := reads.Load(); got != 3 {
		t.Fatalf("3 reads with no dashboard reached the store %d times, want 3", got)
	}
}
