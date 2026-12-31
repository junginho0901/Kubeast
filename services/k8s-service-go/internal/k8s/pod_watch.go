package k8s

import (
	"context"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/tools/cache"
)

var (
	// podWatchGap is the longest a watch that ended and the next one may be apart with nothing to catch up on: the
	// reflector opens the next one at once after a watch's own end, and backs off 800 ms or more after a failure.
	podWatchGap = 500 * time.Millisecond
	// podWatchSettle is how long after a break the rows are given to take what the new watch brings.
	podWatchSettle = 2 * time.Second
)

// podWatch is what is known of the watch that keeps the pod rows.
type podWatch struct {
	mu      sync.Mutex
	n       uint64 // the watch opened last
	open    bool
	initial bool // it is still sending what there is (a watch list): the rows are the ones before it
	behind  bool // it opened after a break
	since   time.Time
	ended   time.Time
}

// current says whether the rows are being kept up now: a watch is open, past a watch list's opening, and, after a break,
// open for podWatchSettle. A connection gone silent is closed by its HTTP/2 health check (30 s idle and 15 s).
func (p *podWatch) current() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.open && !p.initial && (!p.behind || time.Since(p.since) >= podWatchSettle)
}

// opened notes a watch that has just opened; initial is a watch list, whose opening events end with told.
func (p *podWatch) opened(initial bool) uint64 {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.n++
	p.open, p.initial, p.since = true, initial, time.Now()
	p.behind = !p.ended.IsZero() && p.since.Sub(p.ended) > podWatchGap
	return p.n
}

func (p *podWatch) told(n uint64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if n == p.n && p.initial {
		// the whole list is put into the rows from here: as after a break
		p.initial, p.behind, p.since = false, p.behind || !p.ended.IsZero(), time.Now()
	}
}

func (p *podWatch) closed(n uint64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if n == p.n && p.open {
		p.open, p.ended = false, time.Now()
	}
}

// follow is w, noted in p until it is stopped: the reflector stops a watch however it ends.
func (p *podWatch) follow(w watch.Interface, initial bool) watch.Interface {
	n := p.opened(initial)
	if initial {
		w = watch.Filter(w, func(e watch.Event) (watch.Event, bool) {
			if e.Type == watch.Bookmark {
				if m, err := meta.Accessor(e.Object); err == nil && m.GetAnnotations()[metav1.InitialEventsAnnotationKey] == "true" {
					p.told(n)
				}
			}
			return e, true
		})
	}
	return &followedWatch{Interface: w, stopped: func() { p.closed(n) }}
}

type followedWatch struct {
	watch.Interface
	stopped func()
}

func (w *followedWatch) Stop() {
	w.stopped()
	w.Interface.Stop()
}

// followedPodInformer is the factory's pod informer with its watches noted in p.
func followedPodInformer(p *podWatch) func(kubernetes.Interface, time.Duration) cache.SharedIndexInformer {
	return func(client kubernetes.Interface, resync time.Duration) cache.SharedIndexInformer {
		lw := &cache.ListWatch{
			ListWithContextFunc: func(ctx context.Context, opts metav1.ListOptions) (runtime.Object, error) {
				return client.CoreV1().Pods("").List(ctx, opts)
			},
			WatchFuncWithContext: func(ctx context.Context, opts metav1.ListOptions) (watch.Interface, error) {
				w, err := client.CoreV1().Pods("").Watch(ctx, opts)
				if err != nil {
					return w, err
				}
				return p.follow(w, opts.SendInitialEvents != nil && *opts.SendInitialEvents), nil
			},
		}
		return cache.NewSharedIndexInformerWithOptions(cache.ToListWatcherWithWatchListSemantics(lw, client), &corev1.Pod{},
			cache.SharedIndexInformerOptions{ResyncPeriod: resync, Indexers: cache.Indexers{cache.NamespaceIndex: cache.MetaNamespaceIndexFunc}})
	}
}
