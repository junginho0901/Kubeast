package k8s

import (
	"context"
	"errors"
	"fmt"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// A followed list is as of now only while the cluster answers: a server gone silent leaves every watch open. So an
// answer of followed lists that no read of its own reached the cluster for has one small read made to check, one for
// everyone at a time, and else says since when the lists are known.

// targetCheckWait is how long an asking that may be told since when waits for the check, and how long its answer holds.
const targetCheckWait = 2 * time.Second

// checkEnd ends a check when reads have no wait of their own (clusterReadWait 0): one that never ends would be every
// later request's check.
const checkEnd = 20 * time.Second

// ErrClusterUnreached is a Timeline whose lists are too old to answer while the cluster does not answer.
var ErrClusterUnreached = errors.New("is currently unreachable")

type clusterCheck struct {
	started time.Time
	done    chan struct{}
	ok      bool // set before done closes
}

// keepPagesWhileFollowing has the Timeline's one-page lists kept for late readers where following is on: they answer
// for a cluster that stops answering, one with no list long enough to follow too.
func (b *clientBundle) keepPagesWhileFollowing() {
	on := func() bool { return b.follows.on }
	b.keptEvents.keepPage, b.keptDeployments.keepPage = on, on
	b.keptReplicaSets.keepPage, b.keptRevisions.keepPage = on, on
}

// confirm notes the cluster answered at at.
func (f *followers) confirm(at time.Time) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if at.After(f.confirmed) {
		f.confirmed = at
	}
}

// knownAt is when the followed events were last known to be the cluster's: the later of the last answer of the cluster,
// the last change their watch gave and when their table was read whole; zero with none of them.
func (f *followers) knownAt() time.Time {
	f.mu.Lock()
	defer f.mu.Unlock()
	at := f.confirmed
	if w := f.kinds[followEventsKind]; w != nil && w.table != nil {
		if w.wholeAt.After(at) {
			at = w.wholeAt
		}
		if n := w.heard.Load(); n != 0 && time.Unix(0, n).After(at) {
			at = time.Unix(0, n)
		}
	}
	return at
}

// heardLately says whether a followed list gave a change within targetCheckWait, which is the cluster answering.
func (f *followers) heardLately() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, w := range f.kinds {
		if n := w.heard.Load(); n != 0 && w.table != nil && keptNow().Sub(time.Unix(0, n)) < targetCheckWait {
			if at := time.Unix(0, n); at.After(f.confirmed) {
				f.confirmed = at
			}
			return true
		}
	}
	return false
}

// checked says whether the cluster answered check, asking it unless one is under way or was within targetCheckWait. It
// waits targetCheckWait from the check's start, or for its end with toEnd.
func (f *followers) checked(ctx context.Context, toEnd bool, check func(context.Context) error) bool {
	f.mu.Lock()
	c := f.check
	if c != nil {
		select {
		case <-c.done:
			if keptNow().Sub(c.started) >= targetCheckWait {
				c = nil
			}
		default:
		}
	}
	if c == nil {
		c = &clusterCheck{started: keptNow(), done: make(chan struct{})}
		f.check = c
		// a record of its own: whether the API server itself answered is read from it
		plain := apartFrom(ctx)
		calls, ok := plain.Value(clusterCallsKey{}).(*ClusterCalls)
		if !ok {
			plain, calls = WithClusterCalls(plain, clusterOf(ctx), func() {})
		}
		apart, cancel := context.WithCancel(plain)
		limit := clusterReadWait
		if limit <= 0 {
			limit = checkEnd
		}
		stop := keptAfter(limit, cancel)
		go func() {
			defer close(c.done)
			defer cancel()
			defer stop()
			err := check(apart)
			c.ok = err == nil || calls.gotAnswer.Load()
			if c.ok {
				f.confirm(c.started)
			}
		}()
	}
	f.mu.Unlock()
	var waited chan struct{}
	if !toEnd {
		waited = make(chan struct{})
		if d := c.started.Add(targetCheckWait).Sub(keptNow()); d > 0 {
			defer keptAfter(d, func() { close(waited) })()
		} else {
			close(waited)
		}
	}
	select {
	case <-c.done:
		return c.ok
	case <-waited:
		return false
	case <-ctx.Done():
		return false
	}
}

// checkTarget is one list of one item, as kubeast:cache.
func (b *clientBundle) checkTarget(ctx context.Context) error {
	_, err := b.cacheClient.AppsV1().ControllerRevisions("").List(ctx, metav1.ListOptions{Limit: 1})
	return err
}

// asOf is the earlier of when age's asking began and when the cluster was last known to answer.
func (s *Service) asOf(ctx context.Context, age *readAge) time.Time {
	at := age.asked
	if b := s.bundleForCtx(ctx); b != nil {
		b.follows.mu.Lock()
		defer b.follows.mu.Unlock()
		if c := b.follows.confirmed; !c.IsZero() && c.Before(at) {
			at = c
		}
	}
	return at
}

// sayWhen notes on an answer of followed lists since when they are known when the cluster does not answer now; an
// ErrClusterUnreached when that is too long ago to answer.
func (s *Service) sayWhen(ctx context.Context, age *readAge) error {
	b := s.bundleForCtx(ctx)
	if b == nil || !age.isLive() {
		return nil
	}
	if age.wasReached() {
		b.follows.confirm(age.asked)
		return nil
	}
	if age.usedOlder() || b.follows.heardLately() {
		return nil
	}
	// a request whose reads already waited out the cluster waits no longer than targetCheckWait for the check. Else one
	// that cannot be told since when (no late reads) waits for its end, as a slow server is not a silent one.
	calls, _ := ctx.Value(clusterCallsKey{}).(*ClusterCalls)
	toEnd := !age.takesLate && (calls == nil || !calls.WaitedOut())
	if b.follows.checked(ctx, toEnd, b.checkTarget) {
		return nil
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	at := b.follows.knownAt()
	old := followStale
	if age.takesLate {
		old = followGone
	}
	if readAt, _, _ := age.when(); at.IsZero() && !readAt.IsZero() {
		return nil
	}
	if at.IsZero() || keptNow().Sub(at) > old {
		return fmt.Errorf("cluster %s %w", clusterOf(ctx), ErrClusterUnreached)
	}
	age.followed(at)
	return nil
}
