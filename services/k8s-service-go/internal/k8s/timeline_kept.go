package k8s

import (
	"context"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	corev1 "k8s.io/api/core/v1"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/flight"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// The Timeline's reads of more than one page as kubeast:cache are kept for keptWindowFor after they end and given to
// those whose own review allows the list: keptWindowPlaces of them and about keptWindowBytes in the whole process.
const (
	keptWindowPlaces = 32
	keptWindowBytes  = 32 << 20
)

// variables for the tests
var (
	keptWindowFor = 30 * time.Second
	keptNow       = time.Now
	keptRoom      = newKeptBudget(keptWindowPlaces, keptWindowBytes)
)

// keptBudget is what the kept reads may hold together, by number and by estimated size.
type keptBudget struct {
	places *limits.Slots
	bytes  atomic.Int64
	most   int64
	// when a refusal of each kind may next be logged
	nextPlacesLog, nextBytesLog atomic.Int64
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

// take is a place and size bytes, and what gives them back; false when there is no room for them.
func (b *keptBudget) take(size int64) (func(), bool) {
	give, ok := b.places.TryTake()
	if !ok {
		b.refused(&b.nextPlacesLog, "places", size)
		return nil, false
	}
	if b.bytes.Add(size) > b.most {
		b.bytes.Add(-size)
		give()
		b.refused(&b.nextBytesLog, "bytes", size)
		return nil, false
	}
	return func() {
		b.bytes.Add(-size)
		give()
	}, true
}

// keptRead is a read and, when it is kept, when it started and until when it answers.
type keptRead[T any] struct {
	v             T
	readAt, until time.Time
}

type heldRead[T any] struct {
	keptRead[T]
	release func()
	timer   *time.Timer
}

// keptWindows are a kind's kept reads of one cluster, and its reads under way (reads), apart from those that keep
// nothing: a caller of those gets no answer older than its question. Its zero value is ready.
type keptWindows[T any] struct {
	reads flight.Group[keptRead[T]]

	mu   sync.Mutex
	held map[string]*heldRead[T]
}

func (k *keptWindows[T]) get(key string) (keptRead[T], bool) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if h := k.held[key]; h != nil && keptNow().Before(h.until) {
		return h.keptRead, true
	}
	return keptRead[T]{}, false
}

// put keeps v, read since readAt, when there is room; else what it gives says nothing is kept.
func (k *keptWindows[T]) put(key string, v T, readAt time.Time, size int64) keptRead[T] {
	k.mu.Lock()
	defer k.mu.Unlock()
	if old := k.held[key]; old != nil {
		old.timer.Stop()
		delete(k.held, key)
		old.release()
	}
	release, ok := keptRoom.take(size)
	if !ok {
		return keptRead[T]{v: v}
	}
	h := &heldRead[T]{keptRead: keptRead[T]{v: v, readAt: readAt, until: keptNow().Add(keptWindowFor)}, release: release}
	h.timer = time.AfterFunc(keptWindowFor, func() { k.drop(key, h) })
	if k.held == nil {
		k.held = map[string]*heldRead[T]{}
	}
	k.held[key] = h
	return h.keptRead
}

func (k *keptWindows[T]) drop(key string, h *heldRead[T]) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.held[key] == h {
		delete(k.held, key)
		h.release()
	}
}

// do is the kept read of key, else one read for everyone waiting, kept when it took more than one page. read gets none
// of the caller's values but the record of its calls, and goes on after its caller left while others wait (judged once,
// as that caller leaves: it then ends on its own even if they leave too). The caller
// has to have been allowed what read lists before it calls.
func (k *keptWindows[T]) do(ctx context.Context, key string, size func(T) int64, read func(context.Context) (T, error)) (T, error) {
	r, ok := k.get(key)
	if !ok {
		var err error
		r, _, err = k.reads.Do(ctx, key, func(ctx context.Context) (keptRead[T], error) {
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
			start := keptNow()
			v, err := read(plain)
			if err != nil {
				return keptRead[T]{}, err
			}
			if !paged.Load() {
				return keptRead[T]{v: v}, nil
			}
			return k.put(key, v, start, size(v)), nil
		})
		if err != nil {
			var none T
			return none, err
		}
	}
	readAgeOf(ctx).note(r.readAt, r.until)
	return r.v, nil
}

type pagedKey struct{}

// markPaged notes on a kept read's context that it took more than one page (eachPage).
func markPaged(ctx context.Context) {
	if paged, ok := ctx.Value(pagedKey{}).(*atomic.Bool); ok {
		paged.Store(true)
	}
}

// readAge is how old the kept reads one answer used are: the earliest start and the earliest end of keeping, and whether
// it also used a read that is not kept (anew). A context that carries one may be answered by a kept read.
type readAge struct {
	mu            sync.Mutex
	readAt, until time.Time
	anew          bool
}

type readAgeKey struct{}

func withReadAge(ctx context.Context) (context.Context, *readAge) {
	a := &readAge{}
	return context.WithValue(ctx, readAgeKey{}, a), a
}

func readAgeOf(ctx context.Context) *readAge {
	a, _ := ctx.Value(readAgeKey{}).(*readAge)
	return a
}

func (a *readAge) note(readAt, until time.Time) {
	if a == nil {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if readAt.IsZero() {
		a.anew = true
		return
	}
	if a.readAt.IsZero() || readAt.Before(a.readAt) {
		a.readAt = readAt
	}
	if a.until.IsZero() || until.Before(a.until) {
		a.until = until
	}
}

// readAnew notes a read that is not kept: it is made again at the next asking.
func (a *readAge) readAnew() { a.note(time.Time{}, time.Time{}) }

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
