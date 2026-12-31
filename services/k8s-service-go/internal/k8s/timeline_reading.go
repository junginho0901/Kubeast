package k8s

import (
	"context"
	"errors"
	"slices"
	"sync/atomic"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// A Timeline asked with progress_ok does not stay on a first kept read: the read goes on apart from the request
// (keptWindows.first) and the answer says how far it is (StillReading), for the screen to ask again.
var (
	// keptFirstWait is how long such a request waits, from when it asked, for its reads; with several namespaces of a
	// limited grant, whose one-page lists are read again at every asking, keptFirstWaitScoped
	keptFirstWait       = 5 * time.Second
	keptFirstWaitScoped = 35 * time.Second
	// a first read stops keptIdleLimit after it was last asked for, and after keptFirstLimit whoever asks
	keptIdleLimit  = time.Minute
	keptFirstLimit = 5 * time.Minute
	// a first read that could not be kept is waited for to its end for keptOldWayFor, not made again and again
	keptOldWayFor = 2 * time.Minute
)

// SetFirstWaitForTest sets how long a request that asks again waits for a first read, for the tests of other packages.
func SetFirstWaitForTest(wait time.Duration) (restore func()) {
	was := keptFirstWait
	keptFirstWait = wait
	return func() {
		keptAgains.Wait()
		keptFirstWait = was
	}
}

var errReadTooLong = apierrors.NewServiceUnavailable("The list was not read within 5 minutes.")

// StillReading is the answer of a Timeline whose reads are under way: how many events are read of how many, both left
// out when that is not known. It holds no list and no count of the window.
type StillReading struct {
	EventsRead *int64 `json:"events_read,omitempty"`
	EventsOf   *int64 `json:"events_of,omitempty"`
}

func (*StillReading) Error() string { return "the timeline is still being read" }

type progressReadsKey struct{}

// WithProgressReads says the answer's reader asks again when told a Timeline is still being read (StillReading).
func WithProgressReads(ctx context.Context) context.Context {
	return context.WithValue(ctx, progressReadsKey{}, true)
}

// readProgress is how far a read of events is, carried on its context (readProgressKey): of is zero when the cluster
// did not say.
type readProgress struct{ read, of atomic.Int64 }

type readProgressKey struct{}

// page counts one page of n events.
func (c *readProgress) page(n int, meta metav1.ListMeta) {
	if c.read.Load() == 0 {
		switch {
		case meta.Continue == "":
			c.of.Store(int64(n))
		case meta.RemainingItemCount != nil:
			c.of.Store(int64(n) + *meta.RemainingItemCount)
		}
	}
	c.read.Add(int64(n))
}

func (c *readProgress) stillReading() *StillReading {
	s := &StillReading{}
	if c == nil {
		return s
	}
	if of := c.of.Load(); of > 0 {
		read := c.read.Load()
		if read > of { // the list grew while it was read
			read = of
		}
		s.EventsRead, s.EventsOf = &read, &of
	}
	return s
}

// spent says a caller of several namespaces has waited its time: nothing more is reviewed or read for it, which could
// take it past what the screen waits.
func (a *readAge) spent() bool { return a != nil && a.progress && a.scoped && a.left() <= 0 }

// failedRead is why a first read ended, for those who ask again just after.
type failedRead struct {
	err   error
	until time.Time
}

// first is do for a caller that asks again: it starts the read of key apart from the request, or joins the one under
// way, and waits for it until the caller's time, after which the error is StillReading. handled false: read as anyone
// does, as the last read of key could not be kept.
func (k *keptWindows[T]) first(ctx context.Context, age *readAge, key string, size func(T) int64, read func(context.Context) (T, error)) (r keptRead[T], handled bool, err error) {
	k.mu.Lock()
	now := keptNow()
	if until, ok := k.oldWay[key]; ok {
		if now.Before(until) {
			k.mu.Unlock()
			return r, false, nil
		}
		delete(k.oldWay, key)
	}
	if f, ok := k.failed[key]; ok {
		if now.Before(f.until) {
			k.mu.Unlock()
			return r, true, f.err
		}
		delete(k.failed, key)
	}
	a := k.again[key]
	if a == nil {
		if h := k.held[key]; h != nil && now.Before(h.until) { // kept since the caller looked
			k.mu.Unlock()
			return h.keptRead, true, nil
		}
		if age.scoped && age.left() <= 0 { // no further namespace is started on
			k.mu.Unlock()
			return r, true, &StillReading{}
		}
		a = &readAgain[T]{started: now, done: make(chan struct{}), first: true}
		apart, cancel := context.WithCancel(apartFrom(ctx))
		a.cancel = cancel
		if k.again == nil {
			k.again = map[string]*readAgain[T]{}
		}
		k.again[key] = a
		keptAgains.Add(1)
		go k.readAgain(apart, key, a, size, read)
	}
	k.askedLocked(key, a) // before the lock goes: giveUp must not take a read its caller is about to wait for
	k.mu.Unlock()
	if err := k.waitFirst(ctx, age, key, a); err != nil {
		return r, true, err
	}
	return a.got, true, a.err
}

// waitRead waits until done is closed or left has passed: nil once it is, else StillReading with how far progress
// (nil when not counted) says the read is.
func waitRead(ctx context.Context, done <-chan struct{}, left time.Duration, progress func() *readProgress) error {
	waited := make(chan struct{})
	if left > 0 {
		defer keptAfter(left, func() { close(waited) })()
	} else {
		close(waited)
	}
	select {
	case <-done:
		return nil
	case <-waited:
	case <-ctx.Done():
		return ctx.Err()
	}
	select { // done before the wait when both are there
	case <-done:
		return nil
	default:
	}
	return progress().stillReading()
}

// waitFirst is waitRead of a, for a caller allowed its list, which keeps a asked for.
func (k *keptWindows[T]) waitFirst(ctx context.Context, age *readAge, key string, a *readAgain[T]) error {
	asked := func() {
		k.mu.Lock()
		defer k.mu.Unlock()
		k.askedLocked(key, a)
	}
	asked()
	err := waitRead(ctx, a.done, age.left(), func() *readProgress {
		k.mu.Lock()
		defer k.mu.Unlock()
		return k.counts[key]
	})
	var reading *StillReading
	if errors.As(err, &reading) {
		asked()
	}
	return err
}

// underWay is the first read of key being made, if any.
func (k *keptWindows[T]) underWay(key string) *readAgain[T] {
	k.mu.Lock()
	defer k.mu.Unlock()
	if a := k.again[key]; a != nil && a.first {
		return a
	}
	return nil
}

// askedLocked notes that a first read is asked for, so it goes on keptIdleLimit more.
func (k *keptWindows[T]) askedLocked(key string, a *readAgain[T]) {
	if !a.first || k.again[key] != a {
		return
	}
	if a.stopIdle != nil {
		a.stopIdle()
	}
	a.asked = keptNow()
	a.stopIdle = keptAfter(keptIdleLimit, func() { k.giveUp(key, a) })
}

// giveUp stops a first read no one has asked for in keptIdleLimit; the next asking starts another.
func (k *keptWindows[T]) giveUp(key string, a *readAgain[T]) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.again[key] != a || keptNow().Sub(a.asked) < keptIdleLimit {
		return
	}
	a.dropped = true
	delete(k.again, key)
	a.cancel()
}

// timelineReviewsHold asks the caller's reviews for the Timeline of namespace side by side, before its reads, and says
// whether what they find holds for the next asking: false when one was not answered (that is not remembered) or
// kubeast:cache was refused one of the lists. The reads are then the caller's own, which an answer that only says
// StillReading would throw away at every asking.
func (s *Service) timelineReviewsHold(ctx context.Context, namespace string) bool {
	b := s.bundleForCtx(ctx)
	if b == nil || b.cacheClient == nil {
		return true
	}
	namespaces := []string{namespace}
	if scope := scopeFromCtx(ctx); namespace == "" && len(scope) > 0 {
		namespaces = scope
	}
	var reviews []func() (bool, error)
	for _, ns := range namespaces {
		if eventsRefusedTo(b, ns) {
			return false
		}
		reviews = append(reviews, func() (bool, error) { return s.mayListAsked(ctx, b, "", "events", ns) })
		for _, resource := range []string{"deployments", "replicasets", "controllerrevisions"} {
			if rolloutsRefusedTo(b, resource, ns) {
				return false
			}
			reviews = append(reviews, func() (bool, error) { return s.mayListAsked(ctx, b, "apps", resource, ns) })
		}
	}
	var unanswered atomic.Bool
	sideBySide(len(reviews), func(i int) {
		if _, err := reviews[i](); err != nil {
			unanswered.Store(true)
		}
	})
	return !unanswered.Load()
}

// awaitReading waits for the first reads of the Timeline of namespace under way, so asking again reads nothing else
// until they have ended (a list of one page is read at the first asking and the last). The caller is reviewed first,
// as for the reads themselves, the reviews side by side; one that is refused reads as it would with none under way.
func (s *Service) awaitReading(ctx context.Context, age *readAge, namespace string) error {
	b := s.bundleForCtx(ctx)
	if b == nil || b.cacheClient == nil || eventsRefusedTo(b, namespace) {
		return nil
	}
	events := eventWindowKey(namespace, metav1.ListOptions{}, eventPageSize, "")
	var reads []underRead
	if a := b.keptEvents.underWay(events); a != nil {
		reads = append(reads, underRead{wait: func() error { return b.keptEvents.waitFirst(ctx, age, events, a) }})
	}
	reads = addRollout(ctx, age, reads, &b.keptDeployments, "deployments", namespace)
	reads = addRollout(ctx, age, reads, &b.keptReplicaSets, "replicasets", namespace)
	reads = addRollout(ctx, age, reads, &b.keptRevisions, "controllerrevisions", namespace)
	// the cluster's followed read, and its counts, only for who asks of the whole cluster
	if ready, progress := b.follows.underWay(followEventsKind); ready != nil && namespace == "" {
		reads = append(reads, underRead{wait: func() error { return waitRead(ctx, ready, age.left(), progress) }})
	}
	if len(reads) == 0 {
		return nil
	}
	// the events' review with them: every answer here says something of the Timeline
	reviews := []func() (bool, error){func() (bool, error) { return s.mayList(ctx, b, "events", namespace) }}
	for _, r := range reads {
		if resource := r.resource; resource != "" {
			if rolloutsRefusedTo(b, resource, namespace) {
				return nil
			}
			reviews = append(reviews, func() (bool, error) { return s.mayListGroup(ctx, b, "apps", resource, namespace) })
		}
	}
	allowed := make([]bool, len(reviews))
	sideBySide(len(reviews), func(i int) {
		may, err := reviews[i]()
		allowed[i] = err == nil && may
	})
	if slices.Contains(allowed, false) {
		return nil
	}
	for _, r := range reads {
		if err := r.wait(); err != nil {
			return err
		}
	}
	return nil
}

// underRead is a first read under way: how to wait for it, and for one of the rollouts' the resource it lists.
type underRead struct {
	resource string
	wait     func() error
}

// addRollout adds resource's first read of namespace, when one is under way.
func addRollout[T any](ctx context.Context, age *readAge, reads []underRead, kept *keptWindows[T], resource, namespace string) []underRead {
	a := kept.underWay(namespace)
	if a == nil {
		return reads
	}
	return append(reads, underRead{resource, func() error { return kept.waitFirst(ctx, age, namespace, a) }})
}
