package k8s

import (
	"context"
	"log/slog"
	"math/rand/v2"
	"runtime/debug"
	"sync"
	"sync/atomic"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/watch"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A cluster's whole list the Timeline reads is read once and then followed by a watch as kubeast:cache, while anyone
// asks: the answer is made of a table in memory instead of another read of everything.

// followSource is how one kind is read a page at a time and then followed by a watch.
type followSource struct {
	kind  string // events, replicasets, controllerrevisions, deployments
	page  func(ctx context.Context, o metav1.ListOptions) (items []runtime.Object, meta metav1.ListMeta, err error)
	watch func(ctx context.Context, o metav1.ListOptions) (watch.Interface, error)
	table func() followTable // an empty one, a new one at each read
}

// followTable holds what of a kind the Timeline answers from. put merges by UID and resource version, drop removes;
// whole says the first read ended, so what was noted as removed during it can go. size is about what it holds. Its
// methods lock themselves.
type followTable interface {
	put(o runtime.Object)
	drop(o runtime.Object)
	whole()
	size() (rows int, bytes int64)
}

// variables for the tests
var (
	followIdle       = 10 * time.Minute // no one asked: the watch stops and the table goes
	followCheck      = time.Minute
	followSmallFor   = 10 * time.Minute // a list of one page is not followed
	followRefusedFor = overviewRetryAfter
	followLost       = 2 * time.Second  // broken off longer: the answer says since when
	followStale      = 30 * time.Second // longer: only for a late reader
	followGone       = 2 * time.Minute  // longer: the table goes
	followSettle     = time.Second      // open again: still broken off while what it missed comes
	followKeepAsked  = time.Minute      // asked for longer ago: may give its room to another
	followTooOldSoon = time.Minute      // a version too old this soon after its read: the next one waits, then none
	followQuiet      = 30 * time.Second // the events' watch gave nothing for longer: a drawer lists
	followMost       = int64(64 << 20)  // of one table
	followMostAll    = int64(64 << 20)  // of every table of the process
)

// followMemoryShort says the process holds too much to start another table (SetFollowMemoryCheck).
var followMemoryShort = func() bool { return false }

// SetFollowMemoryCheck sets what says memory is short, the live lists' own measure: no new table is started then, and
// the next asking looks again.
func SetFollowMemoryCheck(short func() bool) { followMemoryShort = short }

// followHeld is what the tables of this process hold, about.
var followHeld atomic.Int64

// followEventsKind is the kind of the events' followSource.
const followEventsKind = "events"

// followRuns counts the followers running, for the tests.
var followRuns sync.WaitGroup

// followLive are the followers running (*follower → *followers), for the counts and for making room.
var followLive sync.Map

// followers are the kinds of one cluster that are followed. Its zero value follows nothing.
type followers struct {
	on      bool // set as the bundle is built
	cluster cluster.ID

	mu     sync.Mutex // taken before a follower's table's, never after
	closed bool
	kinds  map[string]*follower
	not    map[string]time.Time // kind → not started before
	small  map[string]bool      // of not: only because the list was one page

	confirmed time.Time     // when the cluster was last known to answer
	check     *clusterCheck // the last one asked (timeline_now.go)
}

// follower is one kind followed. Its fields are under followers.mu, but for progress.
type follower struct {
	cancel   context.CancelFunc
	progress atomic.Pointer[readProgress]
	table    followTable   // whole; nil while first read
	ready    chan struct{} // closed once a table is whole, or with none ever
	one      followTable   // a list of one page, for those who waited for it
	asked    time.Time
	broken   time.Time     // since when the watch is off; zero: on
	healed   time.Time     // when it came on again
	back     chan struct{} // closed when broken ends
	held     int64         // counted in followHeld
	err      error         // why the first read failed
	open     followTable   // the table the open watch puts into
	wholeAt  time.Time     // when this generation's table was installed
	reading  bool          // everything is read again beside table
	waiting  int           // waiting for a first read without asking again
	stopIdle func() bool
	heard    atomic.Int64 // when the watch last gave a change
	resumed  atomic.Int64 // when it last gave one after followQuiet without
}

// ask is the followed table of src's kind, only for a caller whose review of that list has passed. start starts one
// where there is none. A table with a zero readAt is as of now, one with a readAt as of when its watch broke off; off
// says to read as without it. err is *StillReading or ctx's.
func (f *followers) ask(ctx context.Context, age *readAge, src followSource, start bool) (t followTable, readAt time.Time, off bool, err error) {
	waited := false // the cluster was waited for, so a list as of now came while this asking did
	for {
		f.mu.Lock()
		if !f.on || f.closed {
			f.mu.Unlock()
			return nil, readAt, true, nil
		}
		w := f.kinds[src.kind]
		if w == nil {
			if !start || keptNow().Before(f.not[src.kind]) || followMemoryShort() {
				f.mu.Unlock()
				return nil, readAt, true, nil
			}
			w = f.startLocked(ctx, src)
		}
		w.asked = keptNow()
		table, ready := w.table, w.ready
		broken, healed, back := w.broken, w.healed, w.back
		f.mu.Unlock()
		again := table != nil // what is waited for is the watch coming on again

		if table != nil {
			now := keptNow()
			if joined(broken, healed, now) {
				if waited {
					age.answered(nil)
				}
				return table, readAt, false, nil
			}
			switch off := now.Sub(broken); {
			case off <= followLost:
				return table, readAt, false, nil
			case off <= followStale, off <= followGone && age != nil && age.takesLate:
				return table, broken, false, nil
			case off > followGone:
				f.tooOld(src.kind, w)
				continue
			}
			ready = back // wait until it is on again
		} else if !start { // a read of one namespace does not wait for the cluster's first read
			return nil, readAt, true, nil
		}

		if age != nil && age.progress {
			progress := w.progress.Load
			if !start { // the counts are the whole cluster's
				progress = func() *readProgress { return nil }
			}
			if err := waitRead(ctx, ready, age.left(), progress); err != nil {
				return nil, readAt, false, err
			}
		} else {
			f.waits(w, 1)
			select {
			case <-ready:
				f.waits(w, -1)
			case <-ctx.Done():
				f.waits(w, -1)
				return nil, readAt, false, ctx.Err()
			}
		}
		f.mu.Lock()
		same, table, one, failed := f.kinds[src.kind] == w, w.table, w.one, w.err
		f.mu.Unlock()
		waited = true
		switch {
		case one != nil:
			age.answered(nil)
			return one, readAt, false, nil
		case failed != nil && !cacheRefused(failed):
			return nil, readAt, false, failed
		case !same || table == nil:
			return nil, readAt, true, nil
		}
		// whole, or on again: read the state once more
		if again && !broken.IsZero() {
			select {
			case <-time.After(followSettle):
			case <-ctx.Done():
				return nil, readAt, false, ctx.Err()
			}
		}
	}
}

// any says whether a list is followed whole.
func (f *followers) any() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, w := range f.kinds {
		if w.table != nil {
			return true
		}
	}
	return false
}

// joined says whether a watch that last broke off at broken and came on again at healed is on.
func joined(broken, healed, now time.Time) bool {
	return broken.IsZero() || !healed.IsZero() && now.Sub(healed) >= followSettle
}

// peek is kind's whole table and since when it is known, asking the cluster nothing and starting nothing: the later of
// the cluster's last answer and the table's last change, and not after its watch broke off while it is off.
func (f *followers) peek(kind string) (followTable, time.Time, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	w := f.kinds[kind]
	if w == nil || w.table == nil {
		return nil, time.Time{}, false
	}
	at := f.confirmed
	if w.wholeAt.After(at) {
		at = w.wholeAt
	}
	if n := w.heard.Load(); n != 0 && time.Unix(0, n).After(at) {
		at = time.Unix(0, n)
	}
	if !joined(w.broken, w.healed, keptNow()) && w.broken.Before(at) {
		at = w.broken
	}
	return w.table, at, true
}

// eventsNow is the followed events while their watch is on and speaking, else nil. It starts no follow and is no asking
// for one: the table goes when it would have. Nil too where the tables leave no room for the index a drawer's asking
// makes, at most two fifths of what they count.
func (f *followers) eventsNow() *eventTable {
	f.mu.Lock()
	defer f.mu.Unlock()
	w := f.kinds[followEventsKind]
	now := keptNow()
	if w == nil || w.table == nil || !joined(w.broken, w.healed, now) || !w.speaking(now) ||
		w.held*7/5 > followMost || followHeld.Load()*7/5 > followMostAll {
		return nil
	}
	t, _ := w.table.(*eventTable)
	return t
}

// underWay is the first read of kind, if one is being made: closed once it ended, and how far it is.
func (f *followers) underWay(kind string) (ready <-chan struct{}, progress func() *readProgress) {
	f.mu.Lock()
	defer f.mu.Unlock()
	w := f.kinds[kind]
	if w == nil || w.table != nil {
		return nil, nil
	}
	w.asked = keptNow()
	return w.ready, w.progress.Load
}

// grown forgets that kind was one page, once a read of it took more.
func (f *followers) grown(kind string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.small[kind] {
		delete(f.not, kind)
		delete(f.small, kind)
	}
}

func (f *followers) startLocked(ctx context.Context, src followSource) *follower {
	run, cancel := context.WithCancel(apartFrom(ctx))
	w := &follower{cancel: cancel, ready: make(chan struct{}), asked: keptNow()}
	if f.kinds == nil {
		f.kinds, f.not, f.small = map[string]*follower{}, map[string]time.Time{}, map[string]bool{}
	}
	f.kinds[src.kind] = w
	followLive.Store(w, f)
	w.stopIdle = keptAfter(followCheck, func() { f.idle(src.kind, w) })
	followRuns.Add(1)
	go f.run(run, src, w)
	return w
}

// idle ends w when no one has asked for it for a while: a minute while first read, followIdle after.
func (f *followers) idle(kind string, w *follower) {
	f.mu.Lock()
	if f.kinds[kind] != w {
		f.mu.Unlock()
		return
	}
	most := followIdle
	if w.table == nil {
		most = keptIdleLimit
		if w.waiting > 0 {
			w.asked = keptNow()
		}
	}
	if left := most - keptNow().Sub(w.asked); left > 0 {
		w.stopIdle = keptAfter(min64(left, followCheck), func() { f.idle(kind, w) })
		f.mu.Unlock()
		return
	}
	f.mu.Unlock()
	f.end(kind, w, "idle", 0)
}

func min64(a, b time.Duration) time.Duration {
	if a < b {
		return a
	}
	return b
}

// end stops w and drops its table; with not, kind is not started again for that long.
func (f *followers) end(kind string, w *follower, why string, not time.Duration) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.endLocked(kind, w, why, not)
}

func (f *followers) endLocked(kind string, w *follower, why string, not time.Duration) {
	if f.kinds[kind] != w {
		return
	}
	delete(f.kinds, kind)
	if not > 0 {
		f.not[kind] = keptNow().Add(not)
		f.small[kind] = why == "small"
	}
	followLive.Delete(w)
	w.cancel()
	w.stopIdle()
	followHeld.Add(-w.held)
	w.held, w.table = 0, nil
	closeOnce(w.ready)
	closeOnce(w.back)
	followEnds.WithLabelValues(string(f.cluster), kind, why).Inc()
	slog.Info("timeline follow ended", "cluster", f.cluster, "kind", kind, "why", why)
}

// closeOnce closes c, under followers.mu, unless it is nil or closed.
func closeOnce(c chan struct{}) {
	if c == nil {
		return
	}
	select {
	case <-c:
	default:
		close(c)
	}
}

func (f *followers) close() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.closed = true
	for kind, w := range f.kinds {
		f.endLocked(kind, w, "closed", 0)
	}
}

// size keeps what w holds counted and says whether it still fits, making room among the tables of every cluster that
// no one asked for of late.
func (f *followers) size(kind string, w *follower, t followTable) bool {
	if u, ok := t.(interface{ unusable() bool }); ok && u.unusable() {
		f.end(kind, w, "failed", followTooLargeFor)
		return false
	}
	_, held := t.size()
	f.mu.Lock()
	if f.kinds[kind] != w {
		f.mu.Unlock()
		return false
	}
	both := held // with the old table still answered from
	if w.table != nil && w.table != t {
		_, old := w.table.size()
		both += old
	}
	f.holdLocked(w, both)
	most, mostAll := followMost, followMostAll // under the lock: the tests change them
	f.mu.Unlock()
	for followHeld.Load() > mostAll || both > most {
		if followHeld.Load() > mostAll && dropLeastAsked(w) {
			continue
		}
		if both == held { // nothing of its own left to give up
			return false
		}
		f.mu.Lock()
		if f.kinds[kind] != w {
			f.mu.Unlock()
			return false
		}
		f.dropOldLocked(w, held)
		f.mu.Unlock()
		both = held
	}
	return true
}

func (f *followers) holdLocked(w *follower, held int64) {
	followHeld.Add(held - w.held)
	w.held = held
}

// dropOldLocked drops the table answered from while everything is read again: askers wait for the new one.
func (f *followers) dropOldLocked(w *follower, held int64) {
	w.table, w.ready = nil, make(chan struct{})
	f.holdLocked(w, held)
}

// tooOld drops what was off past followGone: the read under way goes on, else there is none for a while.
func (f *followers) tooOld(kind string, w *follower) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.kinds[kind] != w {
		return
	}
	if w.reading {
		if w.table != nil {
			_, old := w.table.size()
			f.dropOldLocked(w, max(w.held-old, 0))
		}
		return
	}
	f.endLocked(kind, w, "failed", followRefusedFor)
}

func (f *followers) waits(w *follower, n int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	w.waiting += n
	w.asked = keptNow()
}

// dropLeastAsked ends the follower, other than keep, that was asked for longest ago and more than followKeepAsked ago;
// false with none. It takes one followers.mu at a time, so it is called with none held.
func dropLeastAsked(keep *follower) bool {
	var of *followers
	var oldest *follower
	var kind string
	var since time.Time
	followLive.Range(func(_, v any) bool {
		f := v.(*followers)
		f.mu.Lock()
		defer f.mu.Unlock()
		for k, w := range f.kinds {
			if w != keep && w.held > 0 && keptNow().Sub(w.asked) > followKeepAsked && (oldest == nil || w.asked.Before(since)) {
				of, oldest, kind, since = f, w, k, w.asked
			}
		}
		return true
	})
	if oldest == nil {
		return false
	}
	of.end(kind, oldest, "idle", 0)
	return true
}

// followTooLargeFor is how long a kind too large to hold is read as without it.
const followTooLargeFor = 10 * time.Minute

// run reads and follows src until w ends; a version too old reads everything again into a new table, which takes the
// old one's place once whole.
func (f *followers) run(ctx context.Context, src followSource, w *follower) {
	defer followRuns.Done()
	defer func() {
		if r := recover(); r != nil {
			slog.Error("timeline follow panicked", "cluster", f.cluster, "kind", src.kind, "panic", r, "stack", string(debug.Stack()))
			f.end(src.kind, w, "failed", followRefusedFor)
		}
	}()
	soon := 0
	for ctx.Err() == nil {
		if !f.generation(ctx, src, w) {
			return
		}
		f.mu.Lock()
		if w.wholeAt.IsZero() || keptNow().Sub(w.wholeAt) < followTooOldSoon {
			soon++
		} else {
			soon = 0
		}
		f.mu.Unlock()
		switch {
		case soon >= 2:
			f.end(src.kind, w, "expired", followRefusedFor) // whoever waits reads as without it
			return
		case soon == 1 && !pause(ctx, time.Second+rand.N(time.Second)):
			return
		}
	}
}

// pause waits d; false when ctx ended.
func pause(ctx context.Context, d time.Duration) bool {
	waited := make(chan struct{})
	stop := keptAfter(d, func() { close(waited) })
	select {
	case <-waited:
		return true
	case <-ctx.Done():
		stop()
		return false
	}
}

// fail ends w with err, which those waiting for its first read are answered.
func (f *followers) fail(kind string, w *follower, err error, why string, not time.Duration) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.kinds[kind] == w && w.table == nil {
		w.err = err
	}
	f.endLocked(kind, w, why, not)
}

// failed ends w by what err says.
func (f *followers) failed(kind string, w *follower, err error) {
	if cacheRefused(err) {
		f.fail(kind, w, err, "refused", followRefusedFor)
		return
	}
	f.fail(kind, w, err, "failed", followLost)
}

// generation is one read of everything and the watch from it; true to read again.
func (f *followers) generation(ctx context.Context, src followSource, w *follower) (again bool) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	progress := &readProgress{}
	w.progress.Store(progress)
	f.mu.Lock()
	w.wholeAt, w.reading = time.Time{}, true
	f.mu.Unlock()
	asked := keptNow()
	first, meta, err := src.page(ctx, metav1.ListOptions{Limit: eventPageSize})
	if err != nil {
		if ctx.Err() == nil {
			f.failed(src.kind, w, err)
		}
		return false
	}
	progress.page(len(first), meta)
	table := src.table()
	for _, o := range first {
		table.put(o)
	}
	if u, ok := table.(interface{ unusable() bool }); ok && u.unusable() {
		f.end(src.kind, w, "failed", followTooLargeFor)
		return false
	}
	f.mu.Lock()
	replacing := w.table != nil
	if !replacing {
		w.lostLocked(asked) // off until this generation's watch is open: a table is not "now" without one
	}
	f.mu.Unlock()
	if replacing && !f.size(src.kind, w, table) {
		f.end(src.kind, w, "too_large", followTooLargeFor)
		return false
	}
	if meta.Continue == "" && !replacing {
		table.whole()
		f.mu.Lock()
		w.one = table
		f.endLocked(src.kind, w, "small", followSmallFor)
		f.mu.Unlock()
		return false
	}
	if meta.RemainingItemCount != nil {
		_, held := table.size()
		if each := held / int64(max(len(first), 1)); each*(int64(len(first))+*meta.RemainingItemCount) > followMost {
			f.end(src.kind, w, "too_large", followTooLargeFor)
			return false
		}
	}
	// the watch starts from the first page, so nothing that changes while the rest is read is missed
	expired := make(chan struct{})
	watched := make(chan struct{})
	up := make(chan struct{}) // closed once the watch is open
	var upOnce sync.Once
	go func() {
		defer close(watched)
		defer func() {
			if r := recover(); r != nil {
				slog.Error("timeline follow panicked", "cluster", f.cluster, "kind", src.kind, "panic", r, "stack", string(debug.Stack()))
				f.end(src.kind, w, "failed", followRefusedFor)
			}
		}()
		if f.follow(ctx, src, w, table, meta.ResourceVersion, func() { upOnce.Do(func() { close(up) }) }) {
			close(expired)
			cancel()
		}
	}()
	err = f.rest(ctx, src, w, table, first, meta, progress)
	select {
	case <-expired:
		<-watched
		return f.replaceable(src.kind, w)
	default:
	}
	if err != nil {
		if ctx.Err() == nil {
			f.failed(src.kind, w, err)
		}
		cancel()
		<-watched
		return false
	}
	table.whole()
	if !f.size(src.kind, w, table) {
		f.end(src.kind, w, "too_large", followTooLargeFor)
		return false
	}
	select { // a watch asked a page ago is most often open by now
	case <-up:
	case <-expired:
	case <-ctx.Done():
	case <-time.After(followSettle):
	}
	f.mu.Lock()
	if f.kinds[src.kind] == w {
		w.table, w.wholeAt, w.reading = table, keptNow(), false
		closeOnce(w.ready)
		switch {
		case w.open != table:
		case replacing:
			w.healLocked()
		default: // open since the first page: nothing was missed
			w.broken, w.healed = time.Time{}, time.Time{}
			closeOnce(w.back)
		}
	}
	f.mu.Unlock()
	f.size(src.kind, w, table) // the old one is no longer held
	<-watched
	select {
	case <-expired:
		return f.replaceable(src.kind, w)
	default:
		return false
	}
}

// replaceable says w goes on to read again: what it answers meanwhile is as old as when its watch ended.
func (f *followers) replaceable(kind string, w *follower) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.kinds[kind] != w {
		return false
	}
	if w.table != nil {
		w.lostLocked(keptNow())
	}
	return true
}

func (w *follower) lostLocked(since time.Time) {
	if !w.broken.IsZero() {
		if w.healed.IsZero() {
			return
		}
		if keptNow().Sub(w.healed) < followSettle { // off again before what it missed came: still off since then
			w.healed, w.back = time.Time{}, make(chan struct{})
			return
		}
	}
	w.broken, w.healed, w.back = since, time.Time{}, make(chan struct{})
}

// followedPage is a page of src as eachPage reads one.
type followedPage struct {
	metav1.ListMeta
	items []runtime.Object
}

// rest reads the pages after the first into table, holding its place among the big reads as any read does.
func (f *followers) rest(ctx context.Context, src followSource, w *follower, table followTable, first []runtime.Object, meta metav1.ListMeta, progress *readProgress) error {
	if meta.Continue == "" {
		return nil
	}
	if src.kind == followEventsKind {
		ctx = context.WithValue(ctx, pageWeightKey{}, wholeEventPageSize/eventPageSize)
	}
	read := false
	return eachPage(ctx, metav1.ListOptions{Limit: eventPageSize}, func(o metav1.ListOptions) (*followedPage, error) {
		if !read { // the page already read
			read = true
			return &followedPage{ListMeta: meta}, nil
		}
		if src.kind == followEventsKind {
			o.Limit = wholeEventPageSize
		}
		items, m, err := src.page(ctx, o)
		if err != nil {
			return nil, err
		}
		return &followedPage{ListMeta: m, items: items}, nil
	}, func(p *followedPage) {
		if len(p.items) == 0 {
			return
		}
		progress.page(len(p.items), p.ListMeta)
		for _, o := range p.items {
			table.put(o)
		}
		if !f.size(src.kind, w, table) {
			f.end(src.kind, w, "too_large", followTooLargeFor)
		}
	})
}

// follow watches src from version into table until ctx ends; true when the version is too old to go on from.
func (f *followers) follow(ctx context.Context, src followSource, w *follower, table followTable, version string, up func()) (expired bool) {
	delay := time.Duration(0)
	lastHeard := keptNow()
	seen := 0
	var down time.Time // since when this watch is off
	for ctx.Err() == nil {
		seconds := int64(25*60) + rand.Int64N(10*60+1)
		events, err := src.watch(ctx, metav1.ListOptions{ResourceVersion: version, TimeoutSeconds: &seconds})
		switch {
		case ctx.Err() != nil:
			if err == nil {
				events.Stop()
			}
			return false
		case err != nil && (apierrors.IsResourceExpired(err) || apierrors.IsGone(err)):
			return true
		case err != nil && cacheRefused(err):
			f.fail(src.kind, w, err, "refused", followRefusedFor)
			return false
		case err == nil:
			f.opened(src.kind, w, table)
			up()
			since := keptNow()
			clean, gone := f.take(ctx, events, table, &version, &lastHeard, func() {
				w.noteHeard()
				u, ok := table.(interface{ unusable() bool })
				if seen++; (seen%1000 == 0 || ok && u.unusable()) && !f.size(src.kind, w, table) {
					f.end(src.kind, w, "too_large", followTooLargeFor)
				}
			})
			events.Stop()
			if gone {
				return true
			}
			if ctx.Err() != nil {
				return false
			}
			f.size(src.kind, w, table)
			// closed by the server: it is off from now; broken: since it was last heard of, 45 s back at most
			off := keptNow()
			if !clean {
				off = off.Add(-45 * time.Second)
				if lastHeard.After(off) {
					off = lastHeard
				}
			}
			f.lost(w, table, off)
			if keptNow().Sub(since) > followSettle { // it was on a while: from the start again
				delay, down = 0, time.Time{}
				if clean {
					continue
				}
			}
			if down.IsZero() {
				down = off
			}
		default:
			f.lost(w, table, keptNow())
			if down.IsZero() {
				down = keptNow()
			}
		}
		if !down.IsZero() && keptNow().Sub(down) > followGone {
			f.end(src.kind, w, "failed", followRefusedFor)
			return false
		}
		if delay == 0 {
			delay = 500*time.Millisecond + rand.N(time.Second)
		} else {
			delay = min64(2*delay, 30*time.Second)
		}
		waited := make(chan struct{})
		stop := keptAfter(delay, func() { close(waited) })
		select {
		case <-waited:
		case <-ctx.Done():
			stop()
			return false
		}
	}
	return false
}

// noteHeard notes a change of the watch; resumed first, so no one sees the new heard of a quiet watch without it.
func (w *follower) noteHeard() {
	now := keptNow()
	if last := w.heard.Load(); last == 0 || now.Sub(time.Unix(0, last)) >= followQuiet {
		w.resumed.Store(now.UnixNano())
	}
	w.heard.Store(now.UnixNano())
}

// speaking says the watch gave a change within followQuiet, and not first just now after that long: a watch that goes
// silent without closing is not known to be off for a while, and what it missed comes all at once.
func (w *follower) speaking(now time.Time) bool {
	heard := w.heard.Load()
	if heard == 0 {
		return false
	}
	since := now.Sub(time.Unix(0, heard))
	resumed := w.resumed.Load() // after heard, which noteHeard stores last
	return since >= 0 && since < followQuiet && (resumed == 0 || now.Sub(time.Unix(0, resumed)) >= followSettle)
}

// take puts a watch's changes into table until it closes: clean when the server closed it without an error.
func (f *followers) take(ctx context.Context, events watch.Interface, table followTable, version *string, heard *time.Time, changed func()) (clean, expired bool) {
	for {
		var e watch.Event
		var open bool
		select {
		case <-ctx.Done():
			return false, false
		case e, open = <-events.ResultChan():
		}
		if !open {
			return true, false
		}
		if e.Type == watch.Error {
			err := apierrors.FromObject(e.Object)
			return false, apierrors.IsResourceExpired(err) || apierrors.IsGone(err)
		}
		o, ok := e.Object.(metav1.Object)
		if !ok {
			continue
		}
		*version, *heard = o.GetResourceVersion(), keptNow()
		switch e.Type {
		case watch.Added, watch.Modified:
			table.put(e.Object)
		case watch.Deleted:
			table.drop(e.Object)
		}
		changed()
	}
}

// lost notes that table's watch is off; of a table being read again beside another, only that it is not open.
func (f *followers) lost(w *follower, table followTable, since time.Time) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if w.open == table {
		w.open = nil
	}
	if w.table == nil || w.table == table {
		w.lostLocked(since)
	}
}

// opened notes table's watch is open: what is answered from is on again only when that is table.
func (f *followers) opened(kind string, w *follower, table followTable) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.kinds[kind] != w {
		return
	}
	w.open = table
	if w.table == table {
		w.healLocked()
	}
}

func (w *follower) healLocked() {
	if !w.broken.IsZero() && w.healed.IsZero() {
		w.healed = keptNow()
		closeOnce(w.back)
	}
}
