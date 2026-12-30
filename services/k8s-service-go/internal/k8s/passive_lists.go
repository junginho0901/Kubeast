package k8s

import (
	"context"
	"errors"
	"fmt"
	"sync/atomic"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// What the reads of a screen that shows many clusters at once share (pods_passive.go, workloads_page.go): how many
// lists run at once, how long one waits and takes, and how many objects it reads before it asks for a namespace.

const (
	// passiveListsAtOnce and passiveListsPerCluster are places apart from podRowLists', with two clusters' shares
	// under the total so one cluster that does not answer leaves a place for the others. Every kind takes from these.
	passiveListsAtOnce     = 5
	passiveListsPerCluster = 2
	// PassiveBusyRetryAfter is what an answer of ErrPassiveBusy asks the caller to wait.
	PassiveBusyRetryAfter = 3 * time.Second
)

// Variables so tests can shorten them.
var (
	passivePlaceWait = 2 * time.Second
	// passiveReadWait counts from the request for an answer of the informers, from the place for a list.
	passiveReadWait = 8 * time.Second
	// passivePodCap and passiveWorkloadCap are the most objects a list as the caller reads: pods, and Deployments,
	// StatefulSets or DaemonSets. The informers hold their pod rows and are not capped.
	passivePodCap      = 10_000
	passiveWorkloadCap = 5_000

	passiveLists = newPodListPlacesOf("passive list", passiveListsAtOnce, passiveListsPerCluster)
)

var (
	ErrPassiveBusy = errors.New("too many clusters are being read at once; try again shortly")
	ErrPodsSlow    = errors.New("the cluster did not list its pods in time")
)

// TooManyPodsError is a pod list past passivePodCap. About is how many pods there are as far as the API server said, 0
// when it did not say or several lists were being added up.
type TooManyPodsError struct{ Max, About int }

func (e *TooManyPodsError) Error() string {
	return fmt.Sprintf("more than %d pods to list; choose a namespace", e.Max)
}

// takePassivePlace takes a place for one list of cluster id, waiting passivePlaceWait for it: ErrPassiveBusy after that.
func takePassivePlace(ctx context.Context, id cluster.ID) (func(), error) {
	waiting, stopWaiting := context.WithTimeoutCause(ctx, passivePlaceWait, ErrPassiveBusy)
	defer stopWaiting()
	release, err := passiveLists.take(waiting, id)
	if err != nil && errors.Is(context.Cause(waiting), ErrPassiveBusy) {
		return nil, ErrPassiveBusy
	}
	return release, err
}

// listCap counts the objects of one request's lists and ends their context, with the reason, past max.
type listCap struct {
	max    int
	single bool // one list, so its count is the whole count
	over   func(about int) error
	total  atomic.Int64
	end    context.CancelCauseFunc
}

// list counts one list: page is called with the items of each page and what the API server says is left after it.
func (c *listCap) list() (page func(items int, remaining *int64, more bool) error) {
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
		about := 0
		if c.single && (remaining != nil || !more) {
			about = expected
		}
		over := c.over(about)
		c.end(over)
		return over
	}
}

// passiveFailure is the error a passive read on ctx answers with in place of err; slow is the read's words for a
// cluster that did not answer in time.
func passiveFailure(ctx context.Context, err, slow error) error {
	cause := context.Cause(ctx)
	var pods *TooManyPodsError
	var objects *TooManyWorkloadsError
	switch {
	case errors.As(cause, &pods):
		return pods
	case errors.As(cause, &objects):
		return objects
	case errors.Is(cause, slow), errors.Is(err, ErrClusterNoAnswer):
		return slow
	}
	return err
}
