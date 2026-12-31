package k8s

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strconv"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	corev1client "k8s.io/client-go/kubernetes/typed/core/v1"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// defaultBigReads: one read of a 50 000-pod namespace asked 39 to 78 pages a second of the client's 100 and held up to
// about 110 MiB, so two stay inside the GC's 435 MiB with the 90 MiB k8s-service holds anyway; three come near it.
const defaultBigReads = 2

// bigReadSlots bounds the reads of more than one page at once (BIG_READ_CONCURRENCY); the others wait their turn. It
// is taken before a read's second page, so what fits one page waits for no one. A holder only lists and folds pages, so
// it never waits for anything else that waits for it.
var bigReadSlots = limits.NewSlots("big read", bigReadConcurrency())

// bigReadShare gives out bigReadSlots, with more than one cluster at most half of them to one.
var bigReadShare = newClusterShare("big read", bigReadSlots)

// bigReadWaited times each take of bigReadSlots (kubeast_k8s_read_place_wait_seconds{places="big_read"}).
var bigReadWaited = clientWait.forPlaces(placesBigRead)

func bigReadConcurrency() int {
	if n, err := strconv.Atoi(os.Getenv("BIG_READ_CONCURRENCY")); err == nil && n > 0 {
		return n
	}
	return defaultBigReads
}

// yieldPages is how many pages a read marked by yielding asks before the next in line has its turn.
var yieldPages = 20

// pageWeightKey is how many of those one page of a read counts as, when its pages hold more (1 without).
type pageWeightKey struct{}

type yieldKey struct{}

type placeGivenKey struct{}

// graphPagesPlace marks a large graph's pods: their place is given up by time, and only while rc's line has large
// graphs behind (turnLimiter.standsBehind), asked before each page; else it is kept to the end.
func graphPagesPlace(ctx context.Context, rc rest.Interface) context.Context {
	ctx = yielding(behind(ctx, turnGraphPages))
	if l, ok := rc.GetRateLimiter().(*turnLimiter); ok {
		ctx = context.WithValue(ctx, placeGivenKey{}, l.graphsBehind)
	}
	return ctx
}

// yieldHeld is how long a yielding read behind the screens on the request line (a large graph's pods, an
// applications' list as a person) holds its place before the next in line has its turn, whatever it read; yieldClock
// is the time it is measured by. Its pages are slow only while the line is full, and giving the place up sooner costs it
// a turn in the line of places for nothing.
var (
	yieldHeld  = 5 * time.Second
	yieldClock = time.Now
)

// yielding marks a read that takes turns for its place: the Timeline's read made again of the whole cluster and the
// applications' read of it, both made once for everyone, a large graph's pods, and an applications' list as a person past
// its first page. The Timeline's first read keeps its place to its end, as does any other read of a namespace or as a
// person.
func yielding(ctx context.Context) context.Context { return context.WithValue(ctx, yieldKey{}, true) }

type placeWaitKey struct{}

// placeWait is what one read may wait for its places in all, and has; its own time limit does not count it.
type placeWait struct {
	limit, spent time.Duration
	start        time.Time // of the read; zero: it has no time limit
	read         time.Duration
}

// late says the read's own time has passed: its next page fails at once, so it stands in no line for it.
func (w *placeWait) late() bool { return !w.start.IsZero() && time.Since(w.start) > w.read+w.spent }

// errPlaceWaited is a read given up because it waited its limit for a place: the cluster was not asked.
var errPlaceWaited = apierrors.NewServiceUnavailable("Another large list of this cluster is being read. Try again in a moment.")

// placeTaken is told of each place a read takes; for the tests.
var placeTaken func()

// pagedRead is one read's place among bigReadSlots; a reader defers done.
type pagedRead struct {
	release func()
	pages   int // asked with the place held, by weight
	since   time.Time
}

// nextPage waits for the read's place, which it keeps until done or, for a yielding read, for yieldPages pages
// (for yieldHeld behind the screens on the request line); the
// wait is observed whether it got a place or its context ended first.
func (r *pagedRead) nextPage(ctx context.Context) error {
	id := clusterOf(ctx)
	weight, ok := ctx.Value(pageWeightKey{}).(int)
	if !ok {
		weight = 1
	}
	if r.release != nil {
		keep := ctx.Value(yieldKey{}) == nil || r.pages < yieldPages
		byTime := ctx.Value(yieldKey{}) != nil && (classOf(ctx) == turnGraphPages || classOf(ctx) == turnAppPages)
		if byTime {
			keep = yieldClock().Sub(r.since) < yieldHeld
			if behind, ok := ctx.Value(placeGivenKey{}).(func() bool); ok && !behind() {
				keep = true
			}
		}
		if keep {
			r.pages += weight
			return nil
		}
		since := r.since
		r.done()
		// none in line: taken back at once, and no wait to observe
		if release, ok := bigReadShare.tryTake(id); ok {
			r.took(release)
			if byTime {
				r.since = since // still held: one that comes to wait now has it before the next page
			}
			r.pages = weight
			return nil
		}
	}
	waitCtx := ctx
	wait, _ := ctx.Value(placeWaitKey{}).(*placeWait)
	if wait != nil && wait.late() {
		return nil
	}
	if wait != nil {
		var cancel context.CancelFunc
		waitCtx, cancel = context.WithTimeout(ctx, wait.limit-wait.spent)
		defer cancel()
	}
	start := time.Now()
	release, err := bigReadShare.take(waitCtx, id)
	waited := time.Since(start)
	bigReadWaited.Observe(waited.Seconds())
	if wait != nil {
		wait.spent += waited
		if err != nil && ctx.Err() == nil {
			return errPlaceWaited
		}
	}
	if err != nil {
		return err
	}
	r.took(release)
	r.pages = weight
	return nil
}

func (r *pagedRead) took(release func()) {
	r.release, r.pages, r.since = release, 1, yieldClock()
	if placeTaken != nil {
		placeTaken()
	}
}

func (r *pagedRead) done() {
	if r.release != nil {
		r.release()
		r.release = nil
	}
}

// eachPage lists with opts a page at a time and gives each page to keep. A read past its first page takes its place
// among bigReadSlots before the next page and waits holding the continue token only: the reads waiting for a place
// together held a page each, 16 MiB for 256 pods of 64 KiB (TestAReadWaitingForItsNextPageHoldsNoPageItAlreadyRead).
func eachPage[L metav1.ListInterface](ctx context.Context, opts metav1.ListOptions, list func(metav1.ListOptions) (L, error), keep func(L)) error {
	return eachPageAfter(ctx, opts, list, keep, nil)
}

// eachPageAfter is eachPage with wait, when given, called before each later page takes its place: the page read has been
// let go by then, so what waits in wait holds none of it.
func eachPageAfter[L metav1.ListInterface](ctx context.Context, opts metav1.ListOptions, list func(metav1.ListOptions) (L, error), keep func(L), wait func() error) error {
	var read pagedRead
	defer read.done()
	for {
		page, err := list(opts)
		if err != nil {
			return err
		}
		keep(page)
		// page is not used after this line, so the collector may take it while the read waits
		if opts.Continue = page.GetContinue(); opts.Continue == "" {
			return nil
		}
		opts.ResourceVersion, opts.ResourceVersionMatch = "", ""
		markPaged(ctx)
		if wait != nil {
			if err := wait(); err != nil {
				return err
			}
		}
		if err := read.nextPage(ctx); err != nil {
			return err
		}
	}
}

var errLaterPage = errors.New("the list ended on a later page")

// laterPageFailed is err of a list page asked with cont: only a first page's 404 says the kind is not served, a later one
// is a failed read that must not pass for the whole.
func laterPageFailed(err error, cont string) error {
	if cont != "" && apierrors.IsNotFound(err) {
		return fmt.Errorf("%w: %v", errLaterPage, err)
	}
	return err
}

// eachPod calls fn for every pod of namespace ("" for all) that opts selects, podListChunk at a time, as the
// client's identity: a caller keeps what it needs from each page instead of the whole list. A namespace of 50 000
// pods as one list took k8s-service past its 512 Mi from one request (the GPU dashboard, the Namespace and ReplicaSet
// drawers). An expired continue token on a later page is an error, as in eachEvent.
func eachPod(ctx context.Context, pods corev1client.PodsGetter, namespace string, opts metav1.ListOptions, fn func(*corev1.Pod)) error {
	if opts.Limit == 0 {
		opts.Limit = podListChunk
	}
	return eachPage(ctx, opts, func(o metav1.ListOptions) (*corev1.PodList, error) {
		return pods.Pods(namespace).List(ctx, o)
	}, func(l *corev1.PodList) {
		for i := range l.Items {
			fn(&l.Items[i])
		}
	})
}

// countList is how many objects a list holds without reading them: a first page of one item and the API server's
// remainingItemCount, which is exact without a selector. A server that leaves it out is counted podListChunk at a
// time. page lists with the options it is given and returns the items it got and the list's metadata.
func countList(page func(metav1.ListOptions) (int, metav1.ListMeta, error)) (int, error) {
	n, meta, err := page(metav1.ListOptions{Limit: 1})
	if err != nil {
		return 0, err
	}
	if meta.Continue == "" {
		return n, nil
	}
	if meta.RemainingItemCount != nil {
		return n + int(*meta.RemainingItemCount), nil
	}
	for opts := (metav1.ListOptions{Limit: podListChunk, Continue: meta.Continue}); opts.Continue != ""; {
		m, next, err := page(opts)
		if err != nil {
			return 0, err
		}
		n += m
		opts.Continue = next.Continue
	}
	return n, nil
}
