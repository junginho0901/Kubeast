package k8s

import (
	"context"
	"errors"
	"fmt"
	"sync/atomic"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
)

// pods/page with passive=1 is the read of a screen that shows many clusters at once: it starts no watch and keeps none
// running, and a list as the caller is bounded, so opening it costs a cluster no more than one look. It answers from
// the informers only when they already run and have synced.

const (
	// passivePodListsAtOnce and passivePodListsPerCluster are places apart from podRowLists', with two clusters'
	// shares under the total so one cluster that does not answer leaves a place for the others.
	passivePodListsAtOnce     = 5
	passivePodListsPerCluster = 2
	// PodsBusyRetryAfter is what an answer of ErrPodsBusy asks the caller to wait.
	PodsBusyRetryAfter = 3 * time.Second
)

// Variables so tests can shorten them.
var (
	passivePodPlaceWait = 2 * time.Second
	// passivePodReadWait counts from the request for an answer of the informers, from the place for a list.
	passivePodReadWait = 8 * time.Second
	// passivePodCap is the most pods a list as the caller reads; the informers hold their rows and are not capped.
	passivePodCap = 10_000

	passivePodLists = newPodListPlacesOf("passive pod list", passivePodListsAtOnce, passivePodListsPerCluster)
)

var (
	ErrPodsBusy = errors.New("too many clusters are being read at once; try again shortly")
	ErrPodsSlow = errors.New("the cluster did not list its pods in time")
)

// TooManyPodsError is a list past passivePodCap. About is how many pods there are as far as the API server said, 0
// when it did not say or several lists were being added up.
type TooManyPodsError struct{ Max, About int }

func (e *TooManyPodsError) Error() string {
	return fmt.Sprintf("more than %d pods to list; choose a namespace", e.Max)
}

// podCap counts the pods of one request's lists and ends their context, with the reason, past max.
type podCap struct {
	max    int
	single bool // one list, so its count is the whole count
	total  atomic.Int64
	end    context.CancelCauseFunc
}

// list counts one list: page is called with the items of each page and what the API server says is left after it.
func (c *podCap) list() (page func(items int, remaining *int64, more bool) error) {
	counted, added := 0, 0
	return func(items int, remaining *int64, more bool) error {
		counted += items
		expected := counted
		if remaining != nil {
			expected += int(*remaining)
		}
		if expected > added {
			c.total.Add(int64(expected - added))
			added = expected
		}
		if c.total.Load() <= int64(c.max) {
			return nil
		}
		over := &TooManyPodsError{Max: c.max}
		if c.single && (remaining != nil || !more) {
			over.About = expected
		}
		c.end(over)
		return over
	}
}

// passivePodPageJSON is GetPodPageJSON of a passive query. A caller's revision is not looked at. Its failures are told
// apart by why the read's context ended, not by the words of the error.
func (s *Service) passivePodPageJSON(ctx context.Context, q PodPageQuery) ([]byte, error) {
	chosen := q.chosenNamespaces()
	b := s.bundleForCtx(ctx)
	if b == nil {
		return nil, errNotLoaded
	}
	if ci := b.syncedInformers(); ci != nil {
		return s.passiveInformerPage(ctx, b, ci, sortedNames(chosen), q)
	}
	return s.passiveListPage(ctx, b, sortedNames(chosen), q)
}

// passiveFailure is the error a passive read on ctx answers with in place of err.
func passiveFailure(ctx context.Context, err error) error {
	cause := context.Cause(ctx)
	var tooMany *TooManyPodsError
	switch {
	case errors.As(cause, &tooMany):
		return tooMany
	case errors.Is(cause, ErrPodsSlow), errors.Is(err, ErrClusterNoAnswer):
		return ErrPodsSlow
	}
	return err
}

func (s *Service) passiveInformerPage(ctx context.Context, b *clientBundle, ci *clusterInformers, chosen []string, q PodPageQuery) ([]byte, error) {
	ctx, cancel := context.WithTimeoutCause(ctx, passivePodReadWait, ErrPodsSlow)
	defer cancel()
	all, namespaces, err := s.podAccessOfChosen(ctx, b, chosen)
	if err != nil {
		return nil, passiveFailure(ctx, err)
	}
	set := &podRowSet{revision: ci.podRevision() + "." + accessPrint(all, namespaces), source: "index", ci: ci, all: all, namespaces: namespaces}
	if scope := scopeFromCtx(ctx); len(scope) > 0 && len(chosen) == 0 {
		set.refused = namesNotIn(scope, namespaces)
	}
	accesstrail.Cached(ctx, "pod rows (watched as "+overviewCacheUser+")")
	// everything the build says comes from key, which is all the callers it answers have in common
	key := podPageShareKey(set, q)
	raw, err := s.sharedPodAnswer(ctx, &ci.answers.page, key, ci.peekPodRows, func(rows []*podRow, rev string, now time.Time) any {
		page := podPageFrom(rows, rev, "index", q, now)
		page.Passive = true
		if len(q.chosenNamespaces()) == 0 && !key.All {
			page.NamespacesRead, page.NamespacesRefused = len(key.Namespaces), key.Refused
		}
		return page
	})
	if err != nil {
		return nil, passiveFailure(ctx, err)
	}
	return raw, nil
}

func (s *Service) passiveListPage(ctx context.Context, b *clientBundle, chosen []string, q PodPageQuery) ([]byte, error) {
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return nil, errNotLoaded
	}
	namespaces, err := callerListNamespaces(ctx, chosen)
	if err != nil {
		return nil, err
	}
	waiting, stopWaiting := context.WithTimeoutCause(ctx, passivePodPlaceWait, ErrPodsBusy)
	release, err := passivePodLists.take(waiting, b.id)
	busy := errors.Is(context.Cause(waiting), ErrPodsBusy)
	stopWaiting()
	if err != nil {
		if busy {
			return nil, ErrPodsBusy
		}
		return nil, err
	}
	set := &podRowSet{source: "list", release: release}
	defer set.done()

	ctx, end := context.WithCancelCause(ctx)
	defer end(nil)
	ctx, cancel := context.WithTimeoutCause(ctx, passivePodReadWait, ErrPodsSlow)
	defer cancel()
	capped := &podCap{max: passivePodCap, single: len(namespaces) <= 1, end: end}
	var refused []string
	set.rows, err = listPodRowsCapped(ctx, cs.CoreV1(), namespaces, capped, func(namespace string, _ error) { refused = append(refused, namespace) })
	if err == nil && len(chosen) > 1 {
		err = chosenRefusal(refused)
	}
	if err != nil {
		return nil, passiveFailure(ctx, err)
	}
	page := podPageOf(set, q, s.podNow())
	page.Passive = true
	if len(chosen) == 0 && len(scopeFromCtx(ctx)) > 0 {
		page.NamespacesRead, page.NamespacesRefused = len(namespaces)-len(refused), refused
	}
	return ownPodAnswer(set, func() any { return page }), nil
}
