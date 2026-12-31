// app_shared.go reads, as kubeast:cache, what the Applications screen is made of once for everyone: one bundle for the
// cluster or for one namespace, kept a few seconds. Nothing here is cut to a person; app_view.go does that.

package k8s

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// appObjectBytes is about what one object of a bundle holds; appRowBytes what one pod row's pointer costs beside the
// row the informers hold.
const (
	appObjectBytes = 1024
	appRowBytes    = 16
)

// variables for the tests
var (
	appNow = time.Now
	// how long a read for everyone may take, and may wait for its places besides
	appReadLimit = time.Minute
	appWaitLimit = 45 * time.Second // the screen gives a request up at a minute
	// a bundle answers this long after its read ended: longer in a cluster known to take more than a page
	appFreshFor = 5 * time.Second
	appPagedFor = 30 * time.Second
	// a caller's cut that weighs more than this (objects, workloads and pods) takes a place of the large ones
	appLargeCut = 2000
	// a cut just under this holds at most about 5 MB, so two together hold less than the largest list cut alone: more is cut alone
	appHugeCut = 10000
	// a list makes a group of each owner of pods and a screen a row of each pod, either more memory than an object
	appPodWeight = 2
	// what every cluster's kept bundles may hold together
	appRoom = newKeptBudget(512, 64<<20)
)

// The places of the screen's list reads, for every cluster together: the reads for everyone, the reads as a caller, and
// the cutting of a bundle to a caller and deciding its applications. A holder of one waits for no other of these, for
// no access review and for no place of pod rows.
var (
	appReadShare = newClusterShare("app read", limits.NewSlots("app read", 4))
	appOwnShare  = newClusterShare("app read as the caller", limits.NewSlots("app read as the caller", 4))
	appViewShare = newClusterShare("app view", limits.NewSlots("app view", 3))
	// for the whole service: one read at a time of a cluster known to take more than a page, and two large cuts, or one
	// of more than appHugeCut, which takes both places
	appLargeRead = limits.NewSlots("app large read", 1)
	appLargeView = limits.NewSlots("app large view", 2)
	appHugeView  = limits.NewSlots("app huge view", 1)
)

// appApart counts the goroutines of these reads that may outlive the request that started them. The service waits for
// none; a test does, before it puts a variable of this package back.
var appApart sync.WaitGroup

// appSpec is what a read needs of the request that asked first.
type appSpec struct {
	labels  []string
	track   string
	rollout *schema.GroupVersionResource // nil where the cluster serves no Rollouts
}

// key is the place of namespace ("" for the cluster): a read of another Rollout version is another place.
func (s appSpec) key(namespace string) string {
	if s.rollout != nil {
		return namespace + "|" + s.rollout.Version
	}
	return namespace
}

// appShared are a cluster's places. Its zero value is ready.
type appShared struct {
	mu     sync.Mutex
	places map[string]*appPlace
	// when a read of a bundle last waited the cluster out with no kind answered, and its error
	silent    time.Time
	silentErr error
}

func (a *appShared) noteSilent(err error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.silent, a.silentErr = time.Now(), err
}

// silentSince is the error of a read the cluster did not answer after queued: whoever stood in line by then sends
// nothing. What is asked afterwards is sent as ever.
func (a *appShared) silentSince(queued time.Time) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.silent.After(queued) {
		return a.silentErr
	}
	return nil
}

func (a *appShared) place(key string) *appPlace {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.places == nil {
		a.places = map[string]*appPlace{}
	}
	p := a.places[key]
	if p == nil {
		p = &appPlace{}
		a.places[key] = p
	}
	return p
}

// appPlace is one place's read: the one under way and the one kept, numbered so that a caller can ask for one begun
// after its asking.
type appPlace struct {
	mu      sync.Mutex
	seq     uint64
	reading *appReading
	kept    *appBundle
	timer   *time.Timer
	release []func() // the bundle's bytes
	// and each of its ReplicaSets', by the namespace they were read in; "" is the cluster's, which answers for every one
	setsRelease map[string]func()
	wholeKept   bool // the kept bundle holds all of the cluster's ReplicaSets
	// what the last read told of the place, kept after its bundle goes
	paged, split bool // split: the cluster's read does not answer a person of some namespaces
	refused      map[string]bool
}

type appReading struct {
	done  chan struct{}
	seq   uint64
	probe bool
	// when the read was begun: a silence after it is this read's too
	queued time.Time
	b      *appBundle // nil without an error: a probe found more than one page
	err    error
}

// appBundle is one read of a place. It does not change once read but for the ReplicaSets added to it; a cut of it
// points into it and writes nothing there.
type appBundle struct {
	namespace string // "" for the cluster
	seq       uint64
	started   time.Time
	until     time.Time
	objects   []appObject
	workloads []appWorkload
	refused   map[string]bool // kinds kubeast:cache may not list here
	over      map[string]bool // kinds of more than appObjectCap
	failed    map[string]error
	unreached map[string]bool // of the failed kinds, those whose calls could not reach the cluster
	answered  bool            // the API server answered a call of the read
	broken    bool            // the API server answered a kind with 500, as one stored object it cannot read does
	paged     bool
	watched   bool // pods holds the informers' rows, taken after the lists
	pods      []*podRow
	owners    map[string]int // how many owners those pods have, by namespace: what a cut is weighed by

	mu   sync.Mutex
	sets map[string]*appSets
}

// appSets is the ReplicaSets of one namespace, or of the cluster.
type appSets struct {
	done          chan struct{}
	objects       []appObject
	refused, over bool
	err           error
}

// appBundleOf is a read of p numbered past minSeq: the kept one, the one under way, or a new one that goes on after its
// callers left. probe reads no second page and answers nil where there is one. watched takes no kept read made without
// the informers' rows. waited says the request started or waited for the read it is given.
func (s *Service) appBundleOf(ctx context.Context, cb *clientBundle, p *appPlace, namespace string, spec appSpec, minSeq uint64, probe, watched bool) (b *appBundle, waited bool, err error) {
	for {
		p.mu.Lock()
		if b := p.kept; b != nil && b.seq > minSeq && (b.watched || !watched) && appNow().Before(b.until) {
			p.mu.Unlock()
			return b, false, nil
		}
		rd := p.reading
		mine := rd == nil
		if rd == nil {
			p.seq++
			rd = &appReading{done: make(chan struct{}), seq: p.seq, probe: probe}
			p.reading = rd
			appApart.Go(func() { s.readAppPlace(cb, p, rd, namespace, spec) })
		}
		p.mu.Unlock()
		select {
		case <-rd.done:
		case <-ctx.Done():
			return nil, false, ctx.Err()
		}
		if rd.seq <= minSeq {
			continue
		}
		if rd.err != nil {
			noteNoAnswer(ctx, cb.id, rd.err)
			return nil, true, rd.err
		}
		// one begun before the informers were ready, by another request
		if watched && !mine && rd.b != nil && !rd.b.watched {
			continue
		}
		// a probe's "more than one page" answers only another probe
		if rd.b != nil || probe {
			return rd.b, true, nil
		}
	}
}

func (s *Service) readAppPlace(cb *clientBundle, p *appPlace, rd *appReading, namespace string, spec appSpec) {
	defer func() {
		if v := recover(); v != nil {
			rd.b, rd.err = nil, fmt.Errorf("read applications: %v", v)
		}
		p.mu.Lock()
		defer p.mu.Unlock()
		p.reading = nil
		if rd.err == nil {
			p.keep(rd.b)
		}
		close(rd.done)
	}()
	rd.b, rd.err = s.readAppBundle(cb, p, namespace, spec, rd)
}

// keep notes what b told of p and keeps it while there is room; p.mu is held. A nil b is a probe's "more than a page".
// A namespace's bundle answers as long as a paged cluster's: they are read where the cluster's one does not serve.
func (p *appPlace) keep(b *appBundle) {
	if b == nil {
		return
	}
	// a kind that failed may be the one of more than a page: such a read does not take the mark away
	if b.paged || len(b.failed) == 0 {
		p.paged = b.paged
	}
	p.split, p.refused = b.split(), b.refused
	ttl := appFreshFor
	if p.paged || b.namespace != "" {
		ttl = appPagedFor
	}
	b.until = appNow().Add(ttl)
	p.drop()
	room := appRoom // given back later, to the budget it was taken from
	place, ok := room.take(int64(len(b.objects)+len(b.workloads))*appObjectBytes + int64(len(b.pods))*appRowBytes)
	if !ok {
		return
	}
	p.kept, p.release = b, []func(){func() { room.free(place) }}
	p.timer = time.AfterFunc(ttl, func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		if p.kept == b {
			p.drop()
		}
	})
}

// split says b, a read of the cluster, leaves those of some namespaces to read their own: a kind past the cap, or one
// an object outside may have failed.
func (b *appBundle) split() bool { return len(b.over) > 0 || b.broken }

// drop gives up the kept bundle; p.mu is held.
func (p *appPlace) drop() {
	if p.kept == nil {
		return
	}
	p.timer.Stop()
	for _, release := range p.release {
		release()
	}
	for _, release := range p.setsRelease {
		release()
	}
	p.kept, p.release, p.setsRelease, p.wholeKept, p.timer = nil, nil, nil, false, nil // a stopped timer still holds the bundle
}

// wholeSets is the ReplicaSets of the cluster read with b, where all of them were read; else nil. It waits for none.
func (b *appBundle) wholeSets() *appSets {
	b.mu.Lock()
	st := b.sets[""]
	b.mu.Unlock()
	if st == nil {
		return nil
	}
	select {
	case <-st.done:
	default:
		return nil
	}
	if st.err != nil || st.refused || st.over {
		return nil
	}
	return st
}

// apartKind is k read apart from any request, into its own record of calls so one kind's wait ends no other's, with a
// panic as its error.
func apartKind(k appKind, calls *ClusterCalls) appKind {
	page := k.page
	k.page = func(ctx context.Context, namespace string, opts metav1.ListOptions) (meta metav1.ListMeta, n int, err error) {
		defer func() {
			if v := recover(); v != nil {
				err = fmt.Errorf("unreadable answer: %v", v)
			}
		}()
		return page(context.WithValue(ctx, clusterCallsKey{}, calls), namespace, opts)
	}
	return k
}

// readAppBundle reads a place. The cluster known to take more than a page is read one at a time for the whole service;
// where it is not known yet the first pages are read, and read again in that turn if there are more.
func (s *Service) readAppBundle(cb *clientBundle, p *appPlace, namespace string, spec appSpec, rd *appReading) (*appBundle, error) {
	rd.queued = time.Now()
	if namespace != "" || rd.probe {
		return s.readAppPages(cb, p, namespace, spec, rd, rd.probe)
	}
	p.mu.Lock()
	paged := p.paged
	p.mu.Unlock()
	if !paged {
		if b, err := s.readAppPages(cb, p, namespace, spec, rd, true); b != nil || err != nil {
			return b, err
		}
	}
	give, err := appLargeRead.Take(context.Background())
	if err != nil {
		return nil, err
	}
	defer give()
	return s.readAppPages(cb, p, namespace, spec, rd, false)
}

// boundPage ends each page of k appReadLimit after start, not counting what the read waited for places.
func boundPage(k appKind, start time.Time, wait *placeWait) appKind {
	page := k.page
	k.page = func(ctx context.Context, namespace string, opts metav1.ListOptions) (metav1.ListMeta, int, error) {
		ctx, cancel := context.WithDeadline(ctx, start.Add(appReadLimit+wait.spent))
		defer cancel()
		return page(ctx, namespace, opts)
	}
	return k
}

// waitingRead is the context of a read for everyone of namespace: what it waits for places is counted, and one of the
// whole cluster takes turns.
func waitingRead(base context.Context, namespace string) (context.Context, *placeWait) {
	wait := &placeWait{limit: appWaitLimit, start: time.Now(), read: appReadLimit}
	ctx := context.WithValue(base, placeWaitKey{}, wait)
	if namespace == "" {
		ctx = yielding(ctx)
	}
	return ctx, wait
}

// readAppPages reads the kinds of namespace and, right after, takes the pod rows. firstOnly answers nil where a kind has
// a second page. What it holds is counted in appRoom while it reads.
func (s *Service) readAppPages(cb *clientBundle, p *appPlace, namespace string, spec appSpec, rd *appReading, firstOnly bool) (*appBundle, error) {
	var reading atomic.Int64
	defer func() { appRoom.bytes.Add(-reading.Load()) }()
	base := cluster.WithID(context.Background(), cb.id)
	done := func() {}
	// the whole of a large cluster is bounded by appLargeRead: it holds no place of the other reads while it waits
	if namespace != "" || firstOnly {
		give, err := appReadShare.take(base, cb.id)
		if err != nil {
			return nil, err
		}
		done = sync.OnceFunc(give)
		defer done()
	}
	if err := cb.apps.silentSince(rd.queued); err != nil {
		return nil, err
	}
	ctx, wait := waitingRead(base, namespace)
	start := wait.start
	r := &appRead{started: s.appTables.now(), labels: spec.labels, track: spec.track, left: map[string]map[string]bool{},
		failed: map[string]error{}, firstOnly: firstOnly, labelMaps: map[string]map[string]string{}, onePlace: true, onPaged: func() {
			p.mu.Lock()
			defer p.mu.Unlock()
			p.paged = true
		}}
	kinds := appListKinds(cb.cacheClient, r)
	dyn := cb.listDynamic
	if dyn == nil {
		dyn = cb.dynamic
	}
	if spec.rollout != nil && dyn != nil {
		kinds = append(kinds, appRolloutKind(dyn, *spec.rollout, r))
	}
	calls := map[string]*ClusterCalls{}
	var answered atomic.Bool
	for i := range kinds {
		calls[kinds[i].name] = &ClusterCalls{id: cb.id, answered: func() {}}
		kinds[i] = apartKind(boundPage(kinds[i], start, wait), calls[kinds[i].name])
		page := kinds[i].page
		kinds[i].page = func(ctx context.Context, namespace string, opts metav1.ListOptions) (metav1.ListMeta, int, error) {
			// a read being answered is not cut short by another's silence
			if !answered.Load() {
				if err := cb.apps.silentSince(rd.queued); err != nil {
					return metav1.ListMeta{}, 0, err
				}
			}
			meta, n, err := page(ctx, namespace, opts)
			var status apierrors.APIStatus
			switch {
			case err == nil || errors.As(err, &status):
				answered.Store(true)
			case errors.Is(err, ErrClusterNoAnswer) && !answered.Load():
				cb.apps.noteSilent(err)
			}
			reading.Add(int64(n) * appObjectBytes)
			appRoom.bytes.Add(int64(n) * appObjectBytes)
			return meta, n, err
		}
	}
	over := map[string]bool{}
	err := readAppKinds(ctx, r, kinds, []string{namespace}, func(kind string) error {
		over[kind] = true
		return nil
	})
	if errors.Is(err, errAppMorePages) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	done()
	drop := func(kind string) bool { return over[kind] || r.failed[kind] != nil }
	// every person's read sorts what it takes of these again, which costs little on what is in order already
	slices.SortFunc(r.objects, compareAppObjects)
	slices.SortFunc(r.workloads, func(a, b *appWorkload) int { return compareOwners(a.Owner, b.Owner) })
	b := &appBundle{namespace: namespace, seq: rd.seq, started: r.started, refused: map[string]bool{}, over: over,
		failed: r.failed, paged: r.paged,
		objects:   appValues(slices.DeleteFunc(r.objects, func(o *appObject) bool { return drop(o.Kind) })),
		workloads: appValues(slices.DeleteFunc(r.workloads, func(w *appWorkload) bool { return drop(w.Kind) })),
		unreached: map[string]bool{}}
	for kind, c := range calls {
		b.answered = b.answered || c.gotAnswer.Load()
		if err := r.failed[kind]; err != nil {
			var status apierrors.APIStatus
			b.broken = b.broken || errors.As(err, &status) && status.Status().Code == http.StatusInternalServerError
			b.unreached[kind] = c.Unreached()
			slog.Warn("applications: a kind was not read", "cluster", cb.id, "namespace", namespace, "kind", kind, "error", err)
		}
	}
	for kind, in := range r.left {
		if in[namespace] {
			b.refused[kind] = true
		}
	}
	if ci := cb.overviewInformers(); ci != nil && ci.isSynced() && !ci.isStopped() {
		b.watched = true
		if namespace == "" {
			b.pods = ci.podRows(true, nil)
		} else {
			b.pods = ci.podRows(false, []string{namespace})
		}
		b.owners = appOwnersOf(b.pods, spec.labels)
	}
	return b, nil
}

// appOwnersOf counts, in each namespace, the groups a list folds pods into.
func appOwnersOf(pods []*podRow, labels []string) map[string]int {
	seen, owners := map[appPodKey]bool{}, map[string]int{}
	for _, p := range pods {
		if k := appPodKeyOf(p, labels); !seen[k] {
			seen[k] = true
			owners[p.namespace]++
		}
	}
	return owners
}

// appSetsOf is the ReplicaSets of namespace ("" for every one), read once for as long as b is kept.
func (s *Service) appSetsOf(ctx context.Context, cb *clientBundle, p *appPlace, b *appBundle, namespace string, spec appSpec) (*appSets, error) {
	b.mu.Lock()
	if b.sets == nil {
		b.sets = map[string]*appSets{}
	}
	st := b.sets[namespace]
	if st == nil {
		st = &appSets{done: make(chan struct{})}
		b.sets[namespace] = st
		appApart.Go(func() { s.readAppSets(cb, p, b, st, namespace, spec) })
	}
	b.mu.Unlock()
	select {
	case <-st.done:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if st.err != nil {
		noteNoAnswer(ctx, cb.id, st.err)
		return nil, st.err
	}
	return st, nil
}

func (s *Service) readAppSets(cb *clientBundle, p *appPlace, b *appBundle, st *appSets, namespace string, spec appSpec) {
	queued := time.Now()
	forget := func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		if b.sets[namespace] == st {
			delete(b.sets, namespace)
		}
	}
	// stays with the bundle only while the bundle is kept and there is room
	keep := func() bool {
		p.mu.Lock()
		defer p.mu.Unlock()
		// the cluster's answers for a namespace: its own is not kept beside them
		if p.kept != b || namespace != "" && p.wholeKept {
			return false
		}
		room := appRoom
		place, ok := room.take(int64(len(st.objects)) * appObjectBytes)
		if !ok {
			return false
		}
		if p.setsRelease == nil {
			p.setsRelease = map[string]func(){}
		}
		if namespace == "" && b.namespace == "" && !st.refused && !st.over {
			p.wholeKept = true
			for ns, give := range p.setsRelease {
				give()
				delete(p.setsRelease, ns)
			}
			b.mu.Lock()
			for ns := range b.sets {
				if ns != "" {
					delete(b.sets, ns)
				}
			}
			b.mu.Unlock()
		}
		p.setsRelease[namespace] = func() { room.free(place) }
		return true
	}
	defer func() {
		if v := recover(); v != nil {
			st.err = fmt.Errorf("read replicasets: %v", v)
		}
		if st.err != nil || !keep() {
			forget()
		}
		close(st.done)
	}()
	base := cluster.WithID(context.Background(), cb.id)
	give, err := appReadShare.take(base, cb.id)
	if err != nil {
		st.err = err
		return
	}
	defer give()
	if st.err = cb.apps.silentSince(queued); st.err != nil {
		return
	}
	ctx, wait := waitingRead(base, namespace)
	r := &appRead{labels: spec.labels, track: spec.track, left: map[string]map[string]bool{}, labelMaps: map[string]map[string]string{}}
	kind := boundPage(appSetKind(cb.cacheClient, r), wait.start, wait)
	st.err = readAppKinds(ctx, r, []appKind{apartKind(kind, &ClusterCalls{id: cb.id, answered: func() {}})}, []string{namespace}, func(string) error {
		st.over = true
		return nil
	})
	st.refused = !r.isRead("ReplicaSet", namespace)
	if !st.over {
		st.objects = appValues(r.replicaSets)
	}
}
