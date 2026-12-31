package k8s

import (
	"maps"
	"slices"
	"strconv"
	"strings"
	"sync"
	"unsafe"

	appsv1 "k8s.io/api/apps/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/resourceversion"
)

// rolloutTable is one apps kind of a cluster as it is followed: what the rows read of each object, put by the pages of
// a first read and by the watch in either order, and dropped by the watch.
type rolloutTable[T any] struct {
	row   func(runtime.Object) (T, bool) // false for an object that can be no rollout
	bytes func(T) int64

	mu     sync.Mutex
	spaces map[string]*rolloutSpace[T]
	// left is, until the first read is whole, the objects a page may still bring that must stay out: by the version
	// that left them out, "" for a deleted one.
	left  map[types.UID]string
	all   []T // every namespace's rows in order; nil when a change made it stale
	count int
	held  int64
	unfit bool // a version that is no number: what is newer cannot be told
}

type rolloutSpace[T any] struct {
	items   map[types.UID]rolloutEntry[T]
	ordered []T // by name; nil when stale
}

type rolloutEntry[T any] struct {
	name, version string
	value         T
}

func newRolloutTable[T any](row func(runtime.Object) (T, bool), bytes func(T) int64) *rolloutTable[T] {
	return &rolloutTable[T]{row: row, bytes: bytes, spaces: map[string]*rolloutSpace[T]{}, left: map[types.UID]string{}}
}

func newDeploymentTable() *rolloutTable[string] {
	return newRolloutTable(func(o runtime.Object) (string, bool) {
		d, ok := o.(*appsv1.Deployment)
		if !ok {
			return "", false
		}
		return d.Namespace + "/" + d.Name, true
	}, func(key string) int64 { return int64(len(key)) + 48 })
}

func newReplicaSetTable() *rolloutTable[rolloutRS] {
	return newRolloutTable(func(o runtime.Object) (rolloutRS, bool) {
		rs, ok := o.(*appsv1.ReplicaSet)
		if !ok {
			return rolloutRS{}, false
		}
		return keptReplicaSet(rs)
	}, func(rs rolloutRS) int64 { return replicaSetBytes([]rolloutRS{rs}) })
}

func newRevisionTable() *rolloutTable[rolloutCR] {
	return newRolloutTable(func(o runtime.Object) (rolloutCR, bool) {
		cr, ok := o.(*appsv1.ControllerRevision)
		if !ok {
			return rolloutCR{}, false
		}
		return keptRevision(cr)
	}, func(cr rolloutCR) int64 { return revisionBytes([]rolloutCR{cr}) })
}

// newerVersion says a is a later resourceVersion than b; false when either is no number.
func newerVersion(a, b string) bool {
	c, err := resourceversion.CompareResourceVersion(a, b)
	return err == nil && c > 0
}

// put takes in o, unless a later state of it is held or it was deleted.
func (t *rolloutTable[T]) put(o runtime.Object) {
	m, ok := o.(metav1.Object)
	if !ok {
		return
	}
	namespace, uid, version := m.GetNamespace(), m.GetUID(), m.GetResourceVersion()
	value, fits := t.row(o)
	_, err := strconv.ParseUint(version, 10, 64)
	t.mu.Lock()
	defer t.mu.Unlock()
	if err != nil {
		t.unfit = true
		return
	}
	if at, out := t.left[uid]; out && (at == "" || !newerVersion(version, at)) {
		return
	}
	if s := t.spaces[namespace]; s != nil {
		if have, ok := s.items[uid]; ok && newerVersion(have.version, version) {
			return
		}
	}
	t.remove(namespace, uid)
	if !fits {
		if t.left != nil {
			t.left[uid] = version
		}
		return
	}
	s := t.spaces[namespace]
	if s == nil {
		s = &rolloutSpace[T]{items: map[types.UID]rolloutEntry[T]{}}
		t.spaces[namespace] = s
	}
	e := rolloutEntry[T]{name: m.GetName(), version: version, value: value}
	s.items[uid] = e
	s.ordered, t.all = nil, nil
	t.count++
	t.held += t.entryBytes(uid, e)
}

// drop takes out o, which the watch says was deleted.
func (t *rolloutTable[T]) drop(o runtime.Object) {
	m, ok := o.(metav1.Object)
	if !ok {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.remove(m.GetNamespace(), m.GetUID())
	if t.left != nil {
		t.left[m.GetUID()] = ""
	}
}

// whole says the first read is complete: no page can bring back what was left out.
func (t *rolloutTable[T]) whole() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.left = nil
}

// unusable says a version could not be told: the table may miss what changed, so the list is not followed.
func (t *rolloutTable[T]) unusable() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.unfit
}

func (t *rolloutTable[T]) size() (int, int64) {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.count, t.held
}

func (t *rolloutTable[T]) entryBytes(uid types.UID, e rolloutEntry[T]) int64 {
	return t.bytes(e.value) + int64(unsafe.Sizeof(e)) + int64(len(uid)+len(e.name)+len(e.version))
}

// remove is called with t.mu held.
func (t *rolloutTable[T]) remove(namespace string, uid types.UID) {
	s := t.spaces[namespace]
	if s == nil {
		return
	}
	e, ok := s.items[uid]
	if !ok {
		return
	}
	delete(s.items, uid)
	s.ordered, t.all = nil, nil
	t.count--
	t.held -= t.entryBytes(uid, e)
	if len(s.items) == 0 {
		delete(t.spaces, namespace)
	}
}

// rows is what is held of namespace ("" for all), in the order a list gives: by namespace/name. The slice is shared,
// to read and not to change.
func (t *rolloutTable[T]) rows(namespace string) []T {
	t.mu.Lock()
	defer t.mu.Unlock()
	if namespace != "" {
		return t.spaces[namespace].rows()
	}
	if t.all == nil {
		// a list's order is that of the keys namespace/name: "a-b" comes before "a"
		names := slices.SortedFunc(maps.Keys(t.spaces), func(a, b string) int { return strings.Compare(a+"/", b+"/") })
		t.all = make([]T, 0, t.count)
		for _, ns := range names {
			t.all = append(t.all, t.spaces[ns].rows()...)
		}
	}
	return t.all
}

func (s *rolloutSpace[T]) rows() []T {
	if s == nil {
		return nil
	}
	if s.ordered == nil {
		entries := slices.SortedFunc(maps.Values(s.items), func(a, b rolloutEntry[T]) int { return strings.Compare(a.name, b.name) })
		s.ordered = make([]T, len(entries))
		for i := range entries {
			s.ordered[i] = entries[i].value
		}
	}
	return s.ordered
}

// deploymentKeys is the Deployments held of namespace ("" for all), as readRolloutDeployments gives them.
func deploymentKeys(t *rolloutTable[string], namespace string) map[string]bool {
	rows := t.rows(namespace)
	keys := make(map[string]bool, len(rows))
	for _, key := range rows {
		keys[key] = true
	}
	return keys
}
