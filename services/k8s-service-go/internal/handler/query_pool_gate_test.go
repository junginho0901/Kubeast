package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

func waitingAt(g *byteGate) int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.waiting)
}

func gateEventually(t *testing.T, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); !ok(); time.Sleep(time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("timed out")
		}
	}
}

func TestFortyLargeReadsAtOnceReachTheStoreAFewAtATime(t *testing.T) {
	g := newByteGate(256 << 20)
	hold := make(chan struct{})
	var mu sync.Mutex
	now, most := 0, 0
	h := g.middleware(time.Minute, http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		if err := k8s.ReadRoomOf(r.Context()).Admit(r.Context()); err != nil {
			t.Error(err)
			return
		}
		mu.Lock()
		now++
		most = max(most, now)
		mu.Unlock()
		<-hold
		mu.Lock()
		now--
		mu.Unlock()
	}))
	// 11,000 steps: each may keep the most samples an answer holds
	const url = "/api/v1/prometheus/query_range?start=0&end=11000&step=1&query=up%2B"
	// all one person's: half the budget, one read at least
	fit := max(int((g.budget/2)/poolReadCost(httptest.NewRequest(http.MethodGet, url, nil))), 1)
	var wg sync.WaitGroup
	for i := range 40 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, fmt.Sprintf("%s%d", url, i), nil))
		}()
	}
	gateEventually(t, func() bool {
		mu.Lock()
		defer mu.Unlock()
		return now == fit && waitingAt(g) == 40-fit
	})
	close(hold)
	wg.Wait()
	if most != fit || fit > 2 || g.used != 0 || len(g.held) != 0 {
		t.Fatalf("most %d at once (fit %d), %d still reserved", most, fit, g.used)
	}
}

func TestOnePersonsReadsLeaveRoomForAnothers(t *testing.T) {
	g := newByteGate(100)
	ctx := context.Background()
	first, err := g.acquire(ctx, "a", 40)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan func())
	go func() { r, _ := g.acquire(ctx, "a", 40); done <- r }() // past a's half
	gateEventually(t, func() bool { return waitingAt(g) == 1 })
	other, err := g.acquire(ctx, "b", 40) // passes a's waiting read
	if err != nil || waitingAt(g) != 1 {
		t.Fatal(err)
	}
	first()
	second := <-done
	second()
	other()
	other() // giving back twice gives back once
	if g.used != 0 {
		t.Fatalf("%d still reserved", g.used)
	}
}

func TestAWaitingReadCanLeaveOrIsRefused(t *testing.T) {
	g := newByteGate(queryPoolReadBytes)
	release, err := g.acquire(context.Background(), "a", g.budget)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error)
	go func() { _, err := g.acquire(ctx, "b", 1); done <- err }()
	gateEventually(t, func() bool { return waitingAt(g) == 1 })
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) || waitingAt(g) != 0 {
		t.Fatalf("%v, %d waiting", err, waitingAt(g))
	}
	reached := false
	w := httptest.NewRecorder()
	g.middleware(10*time.Millisecond, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := k8s.ReadRoomOf(r.Context()).Admit(r.Context()); err != nil {
			(&Handler{}).handleError(w, err)
			return
		}
		reached = true
	})).ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/prometheus/query?query=up", nil))
	if reached || w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") == "" {
		t.Fatalf("%v %d %v", reached, w.Code, w.Header())
	}
	release()
	if g.used != 0 || len(g.held) != 0 {
		t.Fatalf("%d still reserved", g.used)
	}
}
