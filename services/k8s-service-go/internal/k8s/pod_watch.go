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
	// podWatchQuiet is the longest a watch that has had two bookmarks may say nothing. kube-apiserver sends one a minute,
	// but one at the watch's own starting version only once (cacher processInterval): after a second, each minute.
	podWatchQuiet = 150 * time.Second
	// podWatchOverrun is how long past its asked timeout a watch may stay open before its connection is taken as dead.
	podWatchOverrun = 30 * time.Second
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
	// of the watch open now: when it last said anything, its bookmarks, and when it should have ended (zero: unknown)
	heard     time.Time
	bookmarks int
	overdue   time.Time
	kept      time.Time // when the rows were last heard to be kept up, of any watch
}

// current says whether the rows are being kept up now: a watch is open, past a watch list's opening, after a break open
// for podWatchSettle, and not silent longer than a live one is. A connection gone silent over HTTP/2 is closed by its
// health check (30 s idle and 15 s); one over HTTP/1.1 behind a proxy that holds it is told only by the silence.
func (p *podWatch) current() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.upToDate()
}

func (p *podWatch) upToDate() bool {
	return p.open && !p.initial && (!p.behind || time.Since(p.since) >= podWatchSettle) && !p.silent()
}

// staleSince is when the rows were last heard to be kept up, and zero while they are: also zero between one watch and the
// next within podWatchGap, and where none was heard yet.
func (p *podWatch) staleSince() time.Time {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.upToDate() || !p.open && time.Since(p.ended) <= podWatchGap {
		return time.Time{}
	}
	return p.kept
}

func (p *podWatch) silent() bool {
	return p.bookmarks >= 2 && time.Since(p.heard) >= podWatchQuiet || !p.overdue.IsZero() && time.Now().After(p.overdue)
}

// opened notes a watch that has just opened; initial is a watch list, whose opening events end with told, and timeout
// is what it asked to be ended after (0: none).
func (p *podWatch) opened(initial bool, timeout time.Duration) uint64 {
	p.mu.Lock()
	defer p.mu.Unlock()
	// read before the last watch's marks are dropped: one that fell silent left changes behind, however soon this one opens
	lost := p.silent()
	// nor has a watch caught up that was behind and ended within podWatchSettle, or before its list did
	unsettled := p.initial || p.behind && p.ended.Sub(p.since) < podWatchSettle
	p.n++
	p.open, p.initial, p.since = true, initial, time.Now()
	p.behind = lost || unsettled || !p.ended.IsZero() && p.since.Sub(p.ended) > podWatchGap
	p.heard, p.bookmarks, p.overdue = p.since, 0, time.Time{}
	if timeout > 0 {
		p.overdue = p.since.Add(timeout + podWatchOverrun)
	}
	if p.upToDate() {
		p.kept = p.since
	}
	return p.n
}

// said notes an event of watch n. One that ends a silence is as the first after a break.
func (p *podWatch) said(n uint64, bookmark bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if n != p.n {
		return
	}
	if p.silent() {
		p.behind, p.since = true, time.Now()
	}
	p.heard = time.Now()
	if bookmark {
		p.bookmarks++
	}
	if p.upToDate() {
		p.kept = p.heard
	}
}

func (p *podWatch) told(n uint64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if n == p.n && p.initial {
		// the whole list is put into the rows from here: as after a break
		p.initial, p.behind, p.since = false, p.behind || !p.ended.IsZero(), time.Now()
		if p.upToDate() {
			p.kept = p.since
		}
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
func (p *podWatch) follow(w watch.Interface, initial bool, timeout time.Duration) watch.Interface {
	n := p.opened(initial, timeout)
	return passWatch(w, func(e watch.Event) {
		p.said(n, e.Type == watch.Bookmark)
		if initial && endsInitialEvents(e) {
			p.told(n)
		}
	}, func() { p.closed(n) })
}

func endsInitialEvents(e watch.Event) bool {
	if e.Type != watch.Bookmark {
		return false
	}
	m, err := meta.Accessor(e.Object)
	return err == nil && m.GetAnnotations()[metav1.InitialEventsAnnotationKey] == "true"
}

// passWatch is w with each event given to see before it is handed on, and stopped (nil: nothing) told of Stop. Unlike
// watch.Filter it ends at Stop even while it holds an event no one will take.
func passWatch(w watch.Interface, see func(watch.Event), stopped func()) watch.Interface {
	p := &passedWatch{from: w, out: make(chan watch.Event), done: make(chan struct{}), stopped: stopped}
	go func() {
		defer close(p.out)
		for e := range w.ResultChan() {
			see(e)
			select {
			case p.out <- e:
			case <-p.done:
				return
			}
		}
	}()
	return p
}

type passedWatch struct {
	from    watch.Interface
	out     chan watch.Event
	done    chan struct{}
	once    sync.Once
	stopped func()
}

func (p *passedWatch) ResultChan() <-chan watch.Event { return p.out }

func (p *passedWatch) Stop() {
	p.once.Do(func() {
		if p.stopped != nil {
			p.stopped()
		}
		close(p.done)
		p.from.Stop()
	})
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
				var timeout time.Duration
				if opts.TimeoutSeconds != nil {
					timeout = time.Duration(*opts.TimeoutSeconds) * time.Second
				}
				return p.follow(w, opts.SendInitialEvents != nil && *opts.SendInitialEvents, timeout), nil
			},
		}
		return cache.NewSharedIndexInformerWithOptions(cache.ToListWatcherWithWatchListSemantics(lw, client), &corev1.Pod{},
			cache.SharedIndexInformerOptions{ResyncPeriod: resync, Indexers: cache.Indexers{cache.NamespaceIndex: cache.MetaNamespaceIndexFunc}})
	}
}
