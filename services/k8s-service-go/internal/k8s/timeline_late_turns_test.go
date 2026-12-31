package k8s

import (
	"context"
	"fmt"
	"math/rand/v2"
	"net/http"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// turns gives the test one place for the reads of more than one page, given up every `pages` pages.
func turns(t *testing.T, pages int) {
	t.Helper()
	wasPages, wasShare := yieldPages, bigReadShare
	yieldPages, bigReadShare = pages, newClusterShare("t turns", limits.NewSlots("t turns", 1))
	t.Cleanup(func() { yieldPages, bigReadShare = wasPages, wasShare })
}

// sixPageEvents is windowEvents with six times as many again in namespaces of their own: six pages across the cluster,
// 500 then 2 000 each.
func sixPageEvents() []corev1.Event {
	events := bulkEvents()
	for i := range 6 {
		for _, e := range bulkEvents() {
			ns := fmt.Sprintf("other%d", i)
			e.Name, e.Namespace, e.InvolvedObject.Namespace = ns+"."+e.Name, ns, ns
			events = append(events, e)
		}
	}
	return events
}

type bulkWhileAgain struct {
	l     *lateSetup
	mu    sync.Mutex
	order []string
	first *TimelineResult
	again *TimelineResult
}

// readBulkWhileTheClusterIsReadAgain has the cluster's timeline read again and, with that read at its second page, a
// namespace's read that has nothing kept waiting for the place.
func readBulkWhileTheClusterIsReadAgain(t *testing.T) *bulkWhileAgain {
	t.Helper()
	turns(t, 8) // two later pages of the cluster's a turn, each counting as four
	b := &bulkWhileAgain{l: lateReads(t, sixPageEvents(), nil)}
	b.l.api.onNextPage = func(r *http.Request) {
		name := "cluster"
		if strings.Contains(r.URL.Path, "/namespaces/bulk/") {
			name = "bulk"
		}
		b.mu.Lock()
		b.order = append(b.order, name)
		b.mu.Unlock()
		b.l.gate.page(r)
	}
	b.first = timelineOf(t, b.l.s, wideCaller("first@example.com"), "")
	b.l.clock.advance(31 * time.Second)
	b.order = nil
	b.l.gate.hold()
	again := ask(b.l.s, lateCaller("a@example.com"), "")
	if !eventually(t, 5*time.Second, func() bool { return b.l.gate.arrived.Load() == 1 }) {
		t.Fatal("the read made again did not reach its second page")
	}
	bulk := ask(b.l.s, wideCaller("b@example.com"), "bulk")
	if !eventually(t, 5*time.Second, func() bool { return waitingForAPlace() == 1 }) {
		t.Fatal("the namespace's read does not wait for the place")
	}
	b.l.gate.free()
	answered(t, bulk)
	b.again = answered(t, again)
	return b
}

// Y1
func TestAReadMadeAgainOfTheWholeClusterLetsAWaitingReadIn(t *testing.T) {
	b := readBulkWhileTheClusterIsReadAgain(t)
	b.mu.Lock()
	defer b.mu.Unlock()
	want := []string{"cluster", "cluster", "bulk", "bulk", "cluster", "cluster", "cluster"}
	if !slices.Equal(b.order, want) {
		t.Errorf("pages past the first went out as %v, want %v", b.order, want)
	}
	if most := b.l.gate.most.Load(); most != 1 {
		t.Errorf("%d pages past the first at once with one place", most)
	}
}

// Y2
func TestAReadThatGaveItsPlaceUpGoesOnWhereItWas(t *testing.T) {
	b := readBulkWhileTheClusterIsReadAgain(t)
	// six of the first read, six of the one made again, three of the namespace's
	if pages, _ := b.l.api.count(overviewCacheUser); pages != 15 {
		t.Errorf("%d pages asked, want 15", pages)
	}
	// the cluster's events are the same: the read that gave its place up counts each once
	if got, want := b.again.Summary["events_matching"], b.first.Summary["events_matching"]; got != want {
		t.Errorf("%v events read again, %v read first", got, want)
	}
}

// Reads of several clusters, some that yield and some that leave, give back every place, their cluster's share too.
func TestYieldingReadsOfSeveralClustersGiveEveryPlaceBack(t *testing.T) {
	turns(t, 3)
	share := newClusterShare("t clusters", limits.NewSlots("t clusters", 2))
	bigReadShare = share
	share.registered(2)
	var now, most atomic.Int32
	var wg sync.WaitGroup
	ids := []cluster.ID{"a", "b", "c"}
	for i := range 24 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 20 {
				ctx, cancel := context.WithCancel(context.Background())
				ctx, _ = WithClusterCalls(ctx, ids[i%3], func() {})
				if i%2 == 0 {
					ctx = yielding(ctx)
				}
				if rand.IntN(4) == 0 {
					time.AfterFunc(time.Duration(rand.IntN(400))*time.Microsecond, cancel)
				}
				func() {
					var read pagedRead
					defer read.done()
					for range 11 {
						if read.nextPage(ctx) != nil {
							return
						}
						n := now.Add(1)
						for m := most.Load(); n > m && !most.CompareAndSwap(m, n); m = most.Load() {
						}
						if own := share.own.on(ids[i%3]).InUse(); own > 1 {
							t.Errorf("%d places of one cluster", own)
						}
						for range rand.IntN(30) {
							runtime.Gosched()
						}
						now.Add(-1)
					}
				}()
				cancel()
			}
		}()
	}
	done := make(chan struct{})
	go func() { wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(60 * time.Second):
		t.Fatal("stuck: a place was not given back")
	}
	if most.Load() > 2 {
		t.Errorf("%d pages at once with two places", most.Load())
	}
	for _, id := range ids {
		if n := share.own.on(id).InUse(); n != 0 {
			t.Errorf("%s: %d places left", id, n)
		}
	}
	if n := share.all.InUse(); n != 0 {
		t.Errorf("%d places left of all", n)
	}
}

// waiter asks for the test's one place while a read holds it.
type waiter struct {
	got atomic.Bool
	wg  sync.WaitGroup
}

func (w *waiter) start(t *testing.T) {
	w.wg.Go(func() {
		give, err := bigReadShare.all.Take(context.Background())
		if err != nil {
			t.Error(err)
			return
		}
		w.got.Store(true)
		give()
	})
	if !eventually(t, 5*time.Second, func() bool { return waitingForAPlace() == 1 }) {
		t.Error("nothing waits for the place")
	}
}

// Y3
func TestOnlyAReadMadeAgainOfTheWholeClusterGivesItsPlaceUp(t *testing.T) {
	// namespace's timeline is read for the first time, or again past its time
	timeline := func(namespace string, again bool) func(*testing.T) {
		return func(t *testing.T) {
			turns(t, 1)
			l := lateReads(t, sixPageEvents(), nil)
			ctx := wideCaller("first@example.com")
			if again {
				timelineOf(t, l.s, ctx, namespace)
				l.clock.advance(31 * time.Second)
				ctx = lateCaller("a@example.com")
			}
			var w waiter
			var pages atomic.Int32
			l.api.onNextPage = func(*http.Request) {
				switch n := pages.Add(1); {
				case n == 1:
					w.start(t)
				case w.got.Load():
					t.Errorf("the place was given up before page %d", n+1)
				}
			}
			answered(t, ask(l.s, ctx, namespace))
			w.wg.Wait()
			if pages.Load() < 2 || !w.got.Load() {
				t.Errorf("%d pages past the first, the waiter got the place: %v", pages.Load(), w.got.Load())
			}
		}
	}
	t.Run("the first read of the cluster", timeline("", false))
	t.Run("a namespace read again", timeline("bulk", true))
	t.Run("a read of pods", func(t *testing.T) {
		turns(t, 1)
		api := &pagedPods{perNamespace: 4 * podListChunk}
		k := api.client(t)
		var w waiter
		n := 0
		err := eachPod(context.Background(), k.CoreV1(), "big-a", metav1.ListOptions{}, func(*corev1.Pod) {
			if n++; n == podListChunk+1 {
				w.start(t)
			}
			if n > podListChunk+1 && w.got.Load() {
				t.Fatalf("the place was given up before pod %d", n)
			}
		})
		w.wg.Wait()
		if err != nil || n != api.perNamespace || !w.got.Load() {
			t.Errorf("%d pods, %v, the waiter got the place: %v", n, err, w.got.Load())
		}
	})
}
