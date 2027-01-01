package k8s

import (
	"context"
	"fmt"
	"log/slog"
	"runtime/debug"
	"slices"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/flight"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// The Timeline's reads of more than one page as kubeast:cache are kept for keptWindowFor after they end and given to
// those whose own review allows the list: keptWindowPlaces of them and about keptWindowBytes in the whole process.
// One past its time stays up to keptLateAge from its start for readers told when it was read (WithLateReads).
const (
	keptWindowPlaces = 32
	keptWindowBytes  = 32 << 20
	// a read made again that took longer is logged
	keptLongRead = 15 * time.Second
)

// variables for the tests
var (
	keptWindowFor = 30 * time.Second
	keptNow       = time.Now
	keptRoom      = newKeptBudget(keptWindowPlaces, keptWindowBytes)
	// a kept read may answer a late reader until keptLateAge after it started, and keeps one waiting keptLateWait for
	// a newer one; a read made again goes on keptAgainLimit at most while no one waits for it
	keptLateAge    = 2 * time.Minute
	keptLateWait   = 2 * time.Second
	keptAgainLimit = 3 * time.Minute
	keptAfter      = func(d time.Duration, f func()) func() bool { return time.AfterFunc(d, f).Stop }
)

// keptAgains counts the reads made again under way, for SetKeptTimesForTest.
var keptAgains sync.WaitGroup

// SetKeptTimesForTest sets how long a kept read answers everyone and how long a late reader waits, for the tests of
// other packages, which have no clock of the kept reads. What it returns waits for the reads made again to end and puts
// both back.
func SetKeptTimesForTest(window, lateWait time.Duration) (restore func()) {
	wasWindow, wasWait := keptWindowFor, keptLateWait
	keptWindowFor, keptLateWait = window, lateWait
	return func() {
		keptAgains.Wait()
		keptWindowFor, keptLateWait = wasWindow, wasWait
	}
}

// keptBudget is what the kept reads may hold together, by number and by estimated size. A read past its time keeps its
// place only until another needs it.
type keptBudget struct {
	places *limits.Slots
	bytes  atomic.Int64
	most   int64
	// when a refusal of each kind may next be logged
	nextPlacesLog, nextBytesLog atomic.Int64

	// taken after a keptWindows' mu, never before
	mu   sync.Mutex
	held []*keptPlace
}

// keptPlace is one read's part of the room: from until on it may be dropped for another (drop).
type keptPlace struct {
	until time.Time
	drop  func()
	size  int64
	give  func()
}

// keptRefusedLogEvery bounds the log line of a read that found no room, for each reason.
const keptRefusedLogEvery = time.Minute

func (b *keptBudget) refused(next *atomic.Int64, why string, size int64) {
	now := time.Now().UnixNano()
	at := next.Load()
	if now < at || !next.CompareAndSwap(at, now+int64(keptRefusedLogEvery)) {
		return
	}
	slog.Info("timeline read not kept", "why", why, "bytes", size, "places_in_use", b.places.InUse(), "bytes_in_use", b.bytes.Load(), "max_bytes", b.most)
}

func newKeptBudget(places int, most int64) *keptBudget {
	return &keptBudget{places: limits.NewSlots("kept window", places), most: most}
}

// take is a place and size bytes, dropping the reads longest past their time while there is no room; false when there
// is still none. Called with no keptWindows' mu held, as a drop takes the one of the read it drops.
func (b *keptBudget) take(size int64) (*keptPlace, bool) { return b.takeFrom(size, false) }

// takeFrom is take; with pagesOnly, only room held by lists of one page is taken from.
func (b *keptBudget) takeFrom(size int64, pagesOnly bool) (*keptPlace, bool) {
	// one that could never fit drops nothing
	if size > b.most {
		b.refused(&b.nextBytesLog, "bytes", size)
		return nil, false
	}
	for {
		p, next, why := b.try(size)
		if p != nil {
			return p, true
		}
		if !b.dropLate(pagesOnly) {
			b.refused(next, why, size)
			return nil, false
		}
	}
}

func (b *keptBudget) try(size int64) (p *keptPlace, next *atomic.Int64, why string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	give, ok := b.places.TryTake()
	if !ok {
		return nil, &b.nextPlacesLog, "places"
	}
	if b.bytes.Load()+size > b.most {
		give()
		return nil, &b.nextBytesLog, "bytes"
	}
	b.bytes.Add(size)
	return &keptPlace{size: size, give: give}, nil, ""
}

// hold lists p as one to drop for another once until has passed.
func (b *keptBudget) hold(p *keptPlace, until time.Time, drop func()) {
	b.mu.Lock()
	defer b.mu.Unlock()
	p.until, p.drop = until, drop
	b.held = append(b.held, p)
}

// free gives p back, once.
func (b *keptBudget) free(p *keptPlace) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.held = slices.DeleteFunc(b.held, func(o *keptPlace) bool { return o == p })
	b.bytes.Add(-p.size)
	p.give()
}

// dropLate drops the read longest past its time; false when none is past it. A list of one page is held with no time,
// so it goes before any other; with pagesOnly only such a one goes.
func (b *keptBudget) dropLate(pagesOnly bool) bool {
	now := keptNow()
	b.mu.Lock()
	at := -1
	for i, p := range b.held {
		if !now.Before(p.until) && (!pagesOnly || p.until.IsZero()) && (at < 0 || p.until.Before(b.held[at].until)) {
			at = i
		}
	}
	if at < 0 {
		b.mu.Unlock()
		return false
	}
	drop := b.held[at].drop
	b.held = slices.Delete(b.held, at, at+1)
	b.mu.Unlock()
	drop()
	return true
}

// keptRead is a read and, when it is kept, when it started and until when it answers. older: it was past its time and
// a newer one was not ready.
type keptRead[T any] struct {
	v             T
	readAt, until time.Time
	older         bool
	noRoom        bool // read over more than one page and not kept
}

type heldRead[T any] struct {
	keptRead[T]
	// lateUntil is the later of until and keptLateAge after readAt: between the two only a late reader gets it
	lateUntil time.Time
	notBefore time.Time // when the next read again may start, after one that failed; under the windows' mu
	// page is a list of one page: it answers no one as new, only a late reader while the next one takes long
	page  bool
	room  *keptBudget
	place *keptPlace
	stop  func() bool
}

// readAgain is a read made again for a kept one past its time: got and err are set once done is closed.
type readAgain[T any] struct {
	started time.Time
	done    chan struct{}
	got     keptRead[T]
	err     error
	// cancel ends the read; first marks one started for callers that ask again (first), which the rest are about
	cancel   context.CancelFunc
	first    bool
	asked    time.Time // under the windows' mu, as are stopIdle and dropped
	stopIdle func() bool
	dropped  bool
}

// keptWindows are a kind's kept reads of one cluster, and its reads under way (reads), apart from those that keep
// nothing: a caller of those gets no answer older than its question. Its zero value is ready.
type keptWindows[T any] struct {
	reads flight.Group[keptRead[T]]
	// keepPage says whether to keep a list of one page for late readers (nil: none is); set as the bundle is built
	keepPage func() bool

	mu    sync.Mutex
	held  map[string]*heldRead[T]
	again map[string]*readAgain[T]
	// of the first reads: how far each read under way is, which ones could not be kept, and why one failed
	counts map[string]*readProgress
	oldWay map[string]time.Time
	failed map[string]failedRead
}

func (k *keptWindows[T]) get(key string) (keptRead[T], bool) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if h := k.held[key]; h != nil && keptNow().Before(h.until) {
		return h.keptRead, true
	}
	return keptRead[T]{}, false
}

// peek is what is held for key and when it was read, while a late reader may still be given it; nothing is read.
func (k *keptWindows[T]) peek(key string) (v T, readAt time.Time, ok bool) {
	k.mu.Lock()
	defer k.mu.Unlock()
	h := k.held[key]
	if h == nil || !keptNow().Before(h.lateUntil) {
		return v, readAt, false
	}
	return h.v, h.readAt, true
}

// put keeps v, read since readAt, when there is room; else what it gives says nothing is kept. What was kept before
// goes first, whether v gets a place or not.
func (k *keptWindows[T]) put(key string, v T, readAt time.Time, size int64) keptRead[T] {
	return k.putAs(key, v, readAt, size, false)
}

// putAs is put; a page is past its time as it is put, and takes no room from a list of more.
func (k *keptWindows[T]) putAs(key string, v T, readAt time.Time, size int64, page bool) keptRead[T] {
	k.forget(key)
	room := keptRoom
	place, ok := room.takeFrom(size, page) // with no windows' mu held
	if !ok {
		return keptRead[T]{v: v}
	}
	k.mu.Lock()
	defer k.mu.Unlock()
	k.forgetLocked(key)
	now := keptNow()
	until, held := now.Add(keptWindowFor), now.Add(keptWindowFor)
	if page {
		until, held = now, time.Time{}
	}
	h := &heldRead[T]{keptRead: keptRead[T]{v: v, readAt: readAt, until: until}, room: room, place: place, page: page}
	h.lateUntil = h.until
	if late := readAt.Add(keptLateAge); late.After(h.lateUntil) {
		h.lateUntil = late
	}
	h.stop = keptAfter(h.lateUntil.Sub(now), func() { k.drop(key, h) })
	if k.held == nil {
		k.held = map[string]*heldRead[T]{}
	}
	k.held[key] = h
	room.hold(place, held, func() { k.drop(key, h) })
	return h.keptRead
}

func (k *keptWindows[T]) forget(key string) {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.forgetLocked(key)
}

func (k *keptWindows[T]) forgetLocked(key string) {
	if h := k.held[key]; h != nil {
		h.stop()
		delete(k.held, key)
		h.room.free(h.place)
	}
}

// drop forgets h unless another read has taken its key.
func (k *keptWindows[T]) drop(key string, h *heldRead[T]) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.held[key] == h {
		k.forgetLocked(key)
	}
}

// do is the kept read of key, else one read for everyone waiting, kept when it took more than one page. A late reader
// may get the one kept before (late). read gets none of the caller's values but the record of its calls, and goes on
// after its caller left while others wait (judged once, as that caller leaves: it then ends on its own even if they
// leave too). The caller has to have been allowed what read lists before it calls.
func (k *keptWindows[T]) do(ctx context.Context, key string, size func(T) int64, read func(context.Context) (T, error)) (T, error) {
	r, ok := k.get(key)
	var err error
	if !ok {
		r, ok, err = k.late(ctx, key, size, read)
	}
	if age := readAgeOf(ctx); !ok && err == nil && age != nil && age.progress {
		if r, ok, err = k.first(ctx, age, key, size, read); ok {
			age.fresh(r.readAt, err)
		}
	}
	if !ok && err == nil {
		r, _, err = k.reads.Do(ctx, key, k.reader(key, false, size, read))
		readAgeOf(ctx).fresh(r.readAt, err)
	}
	if err != nil {
		var none T
		return none, err
	}
	readAgeOf(ctx).note(r.readAt, r.until, r.older)
	return r.v, nil
}

// reader is one read of key, kept when it took more than one page. One page, or a refusal of kubeast:cache, ends what
// was kept before. A read made again of the whole cluster takes turns for its place (yielding).
func (k *keptWindows[T]) reader(key string, again bool, size func(T) int64, read func(context.Context) (T, error)) func(context.Context) (keptRead[T], error) {
	return func(ctx context.Context) (keptRead[T], error) {
		// the read before this one may have kept what these callers ask
		if r, ok := k.get(key); ok {
			return r, nil
		}
		paged := new(atomic.Bool)
		plain, cancel := context.WithCancel(context.WithValue(carryClusterCalls(context.Background(), ctx), pagedKey{}, paged))
		defer context.AfterFunc(ctx, func() {
			if k.reads.Waiting(key) == 0 {
				cancel()
			}
		})()
		defer cancel()
		if again && ofEverything(key) {
			plain = yielding(plain)
		}
		count := new(readProgress)
		k.mu.Lock()
		if k.counts == nil {
			k.counts = map[string]*readProgress{}
		}
		k.counts[key] = count
		k.mu.Unlock()
		defer func() {
			k.mu.Lock()
			delete(k.counts, key)
			k.mu.Unlock()
		}()
		start := keptNow()
		v, err := read(context.WithValue(plain, readProgressKey{}, count))
		if err != nil {
			if cacheRefused(err) {
				k.forget(key)
			}
			return keptRead[T]{}, err
		}
		if !paged.Load() {
			if k.keepPage != nil && k.keepPage() {
				k.putAs(key, v, start, size(v), true)
			} else {
				k.forget(key)
			}
			return keptRead[T]{v: v}, nil
		}
		r := k.put(key, v, start, size(v))
		r.noRoom = r.readAt.IsZero()
		return r, nil
	}
}

// ofEverything says whether key is a read of the whole cluster: a key starts with its namespace (the rollouts' is the
// namespace, the events' is eventWindowKey).
func ofEverything(key string) bool { return key == "" || key[0] == 0 }

func cacheRefused(err error) bool { return apierrors.IsForbidden(err) || apierrors.IsUnauthorized(err) }

// late answers a late reader while key's kept read is past its time and not past lateUntil: it has the read made again,
// waits for it until keptLateWait after that read or this answer began, whichever was first, and else gives the one
// kept. After a read that failed the next starts keptWindowFor later at the soonest. ok false: read as anyone does.
func (k *keptWindows[T]) late(ctx context.Context, key string, size func(T) int64, read func(context.Context) (T, error)) (r keptRead[T], ok bool, err error) {
	age := readAgeOf(ctx)
	if age == nil || !age.takesLate {
		return r, false, nil
	}
	k.mu.Lock()
	h, now := k.held[key], keptNow()
	if h == nil || !now.Before(h.lateUntil) {
		k.mu.Unlock()
		return r, false, nil
	}
	if now.Before(h.until) { // kept since the caller looked
		k.mu.Unlock()
		return h.keptRead, true, nil
	}
	a := k.again[key]
	if a == nil && !now.Before(h.notBefore) {
		a = &readAgain[T]{started: now, done: make(chan struct{})}
		apart, cancel := context.WithCancel(apartFrom(ctx))
		a.cancel = cancel
		if k.again == nil {
			k.again = map[string]*readAgain[T]{}
		}
		k.again[key] = a
		keptAgains.Add(1)
		go k.readAgain(apart, key, a, size, read)
	}
	k.mu.Unlock()
	if a != nil {
		from := age.asked
		if a.started.Before(from) {
			from = a.started
		}
		wait := keptLateWait
		if h.page && age.progress { // the screen would be told the list is being read
			wait = keptFirstWait
		}
		waited := make(chan struct{})
		if d := from.Add(wait).Sub(now); d > 0 {
			defer keptAfter(d, func() { close(waited) })()
		} else {
			close(waited)
		}
		select {
		case <-a.done:
		case <-waited:
		case <-ctx.Done():
			return r, false, ctx.Err()
		}
		select { // the new one before the old when both are there
		case <-a.done:
			age.fresh(a.got.readAt, a.err)
			if a.err == nil {
				return a.got, true, nil
			}
			if cacheRefused(a.err) {
				return r, false, a.err
			}
		default:
		}
	}
	if r, ok := k.get(key); ok {
		return r, true, nil
	}
	if !keptNow().Before(h.lateUntil) { // grew too old while waiting: wait for the read
		return r, false, nil
	}
	r = h.keptRead
	r.until, r.older = h.lateUntil, true
	return r, true, nil
}

// readAgain reads key for those given the kept read, apart from any request: it goes on for keptAgainLimit with no one
// waiting for it. A first read goes on while it is asked for (askedLocked), keptFirstLimit at most.
func (k *keptWindows[T]) readAgain(ctx context.Context, key string, a *readAgain[T], size func(T) int64, read func(context.Context) (T, error)) {
	defer keptAgains.Done() // after the defer below
	id := clusterOf(ctx)
	ctx, cancel := context.WithCancel(ctx)
	limit := keptAgainLimit
	if a.first {
		limit = keptFirstLimit
	}
	var over atomic.Bool
	stop := keptAfter(limit, func() { over.Store(true); cancel() })
	defer func() {
		// nothing above this goroutine recovers, and a read of one's own (flight) does not
		if p := recover(); p != nil {
			slog.Error("timeline read again panicked", "cluster", id, "panic", p, "stack", string(debug.Stack()))
			a.err = fmt.Errorf("%w: %v", flight.ErrPanicked, p)
		}
		stop()
		cancel()
		a.cancel()
		took := keptNow().Sub(a.started)
		long := took > keptLongRead
		k.mu.Lock()
		if a.first && a.err != nil && over.Load() {
			a.err = errReadTooLong
		}
		if k.again[key] == a {
			delete(k.again, key)
		}
		if a.stopIdle != nil {
			a.stopIdle()
		}
		dropped := a.dropped
		if h := k.held[key]; a.err != nil && !dropped && h != nil {
			again := keptWindowFor
			if h.page {
				again = keptFirstWait
			}
			h.notBefore = keptNow().Add(again)
		}
		if a.first && !dropped {
			k.endFirstLocked(key, a, took)
		}
		k.mu.Unlock()
		switch {
		case dropped:
			slog.Info("timeline read given up, no one asked", "cluster", id, "took", took)
		case a.err != nil:
			slog.Warn("timeline read again failed", "cluster", id, "took", took, "error", a.err)
		case long:
			slog.Info("timeline read again took long", "cluster", id, "took", took)
		}
		close(a.done)
	}()
	// a first read keeps its place to its end, as one a request waits for
	a.got, _, a.err = k.reads.Do(ctx, key, k.reader(key, !a.first, size, read))
}

// endFirstLocked notes what the next to ask of key is told: the failure for keptFirstWait, or to wait for the read
// when this one could not be kept.
func (k *keptWindows[T]) endFirstLocked(key string, a *readAgain[T], took time.Duration) {
	switch {
	case a.err != nil && !cacheRefused(a.err):
		if k.failed == nil {
			k.failed = map[string]failedRead{}
		}
		k.failed[key] = failedRead{a.err, keptNow().Add(keptFirstWait)}
	case a.err == nil && (a.got.noRoom || (a.got.readAt.IsZero() && took >= keptFirstWait)):
		if k.oldWay == nil {
			k.oldWay = map[string]time.Time{}
		}
		k.oldWay[key] = keptNow().Add(keptOldWayFor)
	}
}

// apartFrom is a context of none of ctx's values and not its end, with a record of its own of the calls to the cluster
// ctx's request is of: what a read made again gets no answer to stays off the request.
func apartFrom(ctx context.Context) context.Context {
	plain := context.Background()
	if calls, ok := ctx.Value(clusterCallsKey{}).(*ClusterCalls); ok {
		plain, _ = WithClusterCalls(plain, calls.id, calls.answered)
	}
	return plain
}

type pagedKey struct{}

// markPaged notes on a kept read's context that it took more than one page (eachPage).
func markPaged(ctx context.Context) {
	if paged, ok := ctx.Value(pagedKey{}).(*atomic.Bool); ok {
		paged.Store(true)
	}
}

// readAge is how old the kept reads one answer used are: the earliest start and the earliest end of keeping, whether
// it also used a read that is not kept (anew) and whether one past its time (older). A context that carries one may be
// answered by a kept read.
type readAge struct {
	// takesLate and asked, when the answer began, are set before the reads
	takesLate bool
	asked     time.Time
	// progress: the caller asks again, and waits wait from asked for first reads; scoped: over several namespaces
	progress, scoped bool
	wait             time.Duration

	mu            sync.Mutex
	readAt, until time.Time
	anew, older   bool
	live          bool // it holds a followed list, made anew at every asking
	reached       bool // the cluster answered one of its reads while it waited
}

// answered notes a list the cluster gave while this asking waited for it. An error says nothing: one from in front of
// the API server looks like its own (checkTarget tells them apart).
func (a *readAge) answered(err error) {
	if a == nil || err != nil {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.reached = true
}

// fresh is answered for what a shared read gave: one kept from before this asking says nothing of the cluster now.
func (a *readAge) fresh(readAt time.Time, err error) {
	if a != nil && (readAt.IsZero() || !readAt.Before(a.asked)) {
		a.answered(err)
	}
}

func (a *readAge) wasReached() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.reached
}

// followed notes a followed list: as of now with a zero readAt, else as of when its watch broke off.
func (a *readAge) followed(readAt time.Time) {
	a.mu.Lock()
	a.live = true
	a.mu.Unlock()
	if !readAt.IsZero() {
		a.note(readAt, readAt, true)
	}
}

func (a *readAge) isLive() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.live
}

type readAgeKey struct{}

type lateReadsKey struct{}

// WithLateReads says the answer's reader is told when the list was read, so a Timeline read past its time may answer
// it while the next one takes long.
func WithLateReads(ctx context.Context) context.Context {
	return context.WithValue(ctx, lateReadsKey{}, true)
}

func withReadAge(ctx context.Context) (context.Context, *readAge) {
	a := &readAge{asked: keptNow()}
	a.takesLate = ctx.Value(lateReadsKey{}) != nil
	if ctx.Value(progressReadsKey{}) != nil {
		a.progress, a.wait = true, keptFirstWait
	}
	return context.WithValue(ctx, readAgeKey{}, a), a
}

func readAgeOf(ctx context.Context) *readAge {
	a, _ := ctx.Value(readAgeKey{}).(*readAge)
	return a
}

// left is what remains of the caller's wait for first reads.
func (a *readAge) left() time.Duration { return a.asked.Add(a.wait).Sub(keptNow()) }

func (a *readAge) note(readAt, until time.Time, older bool) {
	if a == nil {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if readAt.IsZero() {
		a.anew = true
		return
	}
	a.older = a.older || older
	if a.readAt.IsZero() || readAt.Before(a.readAt) {
		a.readAt = readAt
	}
	if a.until.IsZero() || until.Before(a.until) {
		a.until = until
	}
}

// readAnew notes a read that is not kept: it is made again at the next asking.
func (a *readAge) readAnew() { a.note(time.Time{}, time.Time{}, false) }

func (a *readAge) usedOlder() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.older
}

func (a *readAge) when() (readAt, until time.Time, anew bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.readAt, a.until, a.anew
}

// timelineRowBytes is about what one row of the Timeline holds beside its event's own strings.
const timelineRowBytes = 1024

func eventWindowBytes(w *eventWindow) int64 {
	n := int64(8*(len(w.seen)+len(w.warnings))) + newestBytes(w.newest)
	for _, typed := range w.ofType {
		n += newestBytes(typed.newest)
	}
	return n
}

func newestBytes(newest []corev1.Event) int64 {
	var n int64
	for i := range newest {
		n += int64(unsafe.Sizeof(corev1.Event{})) + int64(newest[i].Size()) + timelineRowBytes
	}
	return n
}

func deploymentKeysBytes(keys map[string]bool) int64 {
	var n int64
	for k := range keys {
		n += int64(len(k)) + 48
	}
	return n
}

func stringsBytes(all []string) int64 {
	var n int64
	for _, s := range all {
		n += int64(unsafe.Sizeof(s)) + int64(len(s))
	}
	return n
}

func replicaSetBytes(sets []rolloutRS) int64 {
	n := int64(len(sets)) * int64(unsafe.Sizeof(rolloutRS{}))
	for i := range sets {
		rs := &sets[i]
		n += int64(len(rs.namespace)+len(rs.changeCause)) + stringsBytes(rs.deployments) + stringsBytes(rs.images)
	}
	return n
}

func revisionBytes(revisions []rolloutCR) int64 {
	n := int64(len(revisions)) * int64(unsafe.Sizeof(rolloutCR{}))
	for i := range revisions {
		cr := &revisions[i]
		n += int64(len(cr.namespace)+len(cr.controller.name)) + stringsBytes(cr.images)
		for _, o := range cr.owners {
			n += int64(unsafe.Sizeof(o)) + int64(len(o.name))
		}
	}
	return n
}
