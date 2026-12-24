package handler

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// heldHandler is a handler on a fake API server that answers every read with body once gate lets it, counts them, and
// keeps answers for ttl.
func heldHandler(t *testing.T, body string, gate <-chan struct{}, ttl time.Duration) (*Handler, *atomic.Int64) {
	t.Helper()
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_SERVICE", "monitoring/prometheus:9090")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	var reads atomic.Int64
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "query_range") {
			reads.Add(1)
			if gate != nil {
				<-gate
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(api.Close)
	svc, err := k8s.NewService(context.Background(), metricsRegistry{blob: kubeconfigOf(api.URL)}, false, nil,
		k8s.ServiceOptions{QueryCacheTTL: ttl})
	if err != nil {
		t.Fatal(err)
	}
	return &Handler{svc: svc}, &reads
}

func rangeURL(query string, points int) string {
	return fmt.Sprintf("/api/v1/prometheus/query_range?query=%s&start=1764140000&end=%d&step=1", query, 1764140000+points-1)
}

func gateUsed(g *byteGate) int64 {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.used
}

// Forty reads of one large answer, joined on one store read and then from the kept answer: each waits for the room of
// its conversion and writing, all are answered and the heap stays under the default pod's memory limit.
func TestFortyOfOneLargeAnswerStayInMemory(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates tens of MiB")
	}
	const series, points = 200, 2500
	h, reads := heldHandler(t, largeMatrix(series, points), nil, time.Minute)
	g := newByteGate(defaultPodBudget)
	serve := g.middleware(queryPoolGateWait, http.HandlerFunc(h.PoolPrometheusQueryRange))
	one := poolSamplesCost(series * (points + 1))
	for _, when := range []string{"at once", "kept"} {
		var ok, other atomic.Int64
		var most int64
		stop, watched := make(chan struct{}), make(chan struct{})
		go func() {
			defer close(watched)
			for {
				most = max(most, gateUsed(g))
				select {
				case <-stop:
					return
				case <-time.After(time.Millisecond):
				}
			}
		}()
		before := reads.Load()
		peak := peakHeap(func() {
			var wg sync.WaitGroup
			for range 40 {
				wg.Add(1)
				go func() {
					defer wg.Done()
					r := logSearchRequestAs(rangeURL("up", points), "c1", "", poolReader)
					w := &discard{header: http.Header{}, code: http.StatusOK}
					serve.ServeHTTP(w, r)
					if w.code == http.StatusOK {
						ok.Add(1)
					} else {
						other.Add(1)
					}
				}()
			}
			wg.Wait()
		})
		close(stop)
		<-watched
		t.Logf("40 %s: %d answered, %d not, peak heap %.1f MiB, most held %.1f MiB, %d store reads",
			when, ok.Load(), other.Load(), float64(peak)/(1<<20), float64(most)/(1<<20), reads.Load()-before)
		if ok.Load() != 40 {
			t.Fatalf("%s: %d of 40 answered", when, ok.Load())
		}
		if peak > 435<<20 {
			t.Errorf("%s: peak heap %d MiB, over the pod's memory limit", when, peak>>20)
		}
		if most > g.budget+one {
			t.Errorf("%s: %d bytes held, past the budget and one answer", when, most)
		}
		if when == "kept" && reads.Load() != before {
			t.Errorf("the kept answer was read again")
		}
		if gateUsed(g) != 0 || len(g.waiting) != 0 || len(g.growing) != 0 || g.over != nil {
			t.Fatalf("%s: left in the gate: %d bytes, %d waiting", when, gateUsed(g), len(g.waiting))
		}
	}
}

// A kept answer waits for room when it is large and is written at once when it is small.
func TestAKeptAnswerWaitsForItsRoomUnlessSmall(t *testing.T) {
	for _, c := range []struct {
		name           string
		series, points int
		code           int
	}{{"small", 5, 100, http.StatusOK}, {"large", 20, 1000, http.StatusServiceUnavailable}} {
		t.Run(c.name, func(t *testing.T) {
			h, _ := heldHandler(t, largeMatrix(c.series, c.points), nil, time.Minute)
			g := newByteGate(defaultPodBudget)
			serve := g.middleware(200*time.Millisecond, http.HandlerFunc(h.PoolPrometheusQueryRange))
			read := func() int {
				w := httptest.NewRecorder()
				serve.ServeHTTP(w, logSearchRequestAs(rangeURL("up", c.points), "c1", "", poolReader))
				return w.Code
			}
			if code := read(); code != http.StatusOK {
				t.Fatalf("first read: %d", code)
			}
			release, err := g.acquire(context.Background(), "other", g.budget)
			if err != nil {
				t.Fatal(err)
			}
			defer release()
			if code := read(); code != c.code {
				t.Errorf("kept answer with the gate full: %d, want %d", code, c.code)
			}
		})
	}
}

// A read shared by those who waited runs on the first of them: that one leaving while others wait keeps its room held
// until the read ends.
func TestTheRoomOfAReadOutlivesItsFirstCaller(t *testing.T) {
	store := make(chan struct{})
	// no kept answers, so the waiting callers' read goes to the store
	h, reads := heldHandler(t, largeMatrix(20, 1000), store, 0)
	g := newByteGate(defaultPodBudget)
	serve := g.middleware(queryPoolGateWait, http.HandlerFunc(h.PoolPrometheusQueryRange))
	ask := func() (leave func(), done chan struct{}, w *httptest.ResponseRecorder) {
		r := logSearchRequestAs(rangeURL("up", 1000), "c1", "", poolReader)
		ctx, cancel := context.WithCancel(r.Context())
		done, w = make(chan struct{}), httptest.NewRecorder()
		go func() {
			defer close(done)
			serve.ServeHTTP(w, r.WithContext(ctx))
		}()
		return cancel, done, w
	}
	_, first, _ := ask()
	gateEventually(t, func() bool { return reads.Load() == 1 })
	leave, second, _ := ask()
	time.Sleep(100 * time.Millisecond)
	_, third, joined := ask()
	time.Sleep(100 * time.Millisecond)
	store <- struct{}{} // the first read ends, the waiting callers' starts
	<-first
	gateEventually(t, func() bool { return reads.Load() == 2 })
	leave()
	<-second
	if gateUsed(g) == 0 {
		t.Error("the read goes on and holds no room")
	}
	close(store)
	<-third
	gateEventually(t, func() bool { return gateUsed(g) == 0 })
	if joined.Code != http.StatusOK || reads.Load() != 2 {
		t.Fatalf("joined: %d, %d store reads", joined.Code, reads.Load())
	}
}

// An answer already in memory waits ahead of a read that has not been made.
func TestAHeldAnswerIsAdmittedBeforeANewRead(t *testing.T) {
	g := newByteGate(64 << 20)
	ctx := context.Background()
	release, err := g.acquire(ctx, "full", g.budget)
	if err != nil {
		t.Fatal(err)
	}
	order := make(chan string, 2)
	wait := func(name string, holding bool) {
		r := &reservation{g: g, person: name, holding: holding}
		go func() {
			if err := r.admit(ctx, g.budget); err == nil {
				order <- name
				r.release()
			}
		}()
	}
	wait("new", false)
	gateEventually(t, func() bool { return gateWaiting(g) == 1 })
	wait("held", true)
	gateEventually(t, func() bool { return gateWaiting(g) == 2 })
	release()
	if first, second := <-order, <-order; first != "held" || second != "new" {
		t.Errorf("admitted %s then %s", first, second)
	}
}

func gateWaiting(g *byteGate) int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.waiting)
}

// Reads that each hold room and ask for more do not stop one another: they pass the limits one at a time.
func TestReadsThatHoldAndAskForMoreAllEnd(t *testing.T) {
	g := newByteGate(64 << 20)
	ctx := context.Background()
	var rooms []*gateRoom
	for range 4 {
		res, err := g.reserve(ctx, "a", 8<<20)
		if err != nil {
			t.Fatal(err)
		}
		rooms = append(rooms, &gateRoom{r: res, wait: 2 * time.Second})
	}
	var wg sync.WaitGroup
	for i, room := range rooms {
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer room.r.release()
			// the first two by their answer arriving, the others by what it came to
			var err error
			if i < 2 {
				err = room.Grow(ctx, 200_000)
			} else {
				err = room.Hold(ctx, 200_000, 0)
			}
			if err != nil {
				t.Errorf("read %d: %v", i, err)
			}
		}()
	}
	wg.Wait()
	if g.used != 0 || len(g.growing) != 0 || g.over != nil {
		t.Fatalf("left in the gate: %d bytes, %d growing", g.used, len(g.growing))
	}
}

var _ k8s.ReadRoom = (*gateRoom)(nil)
