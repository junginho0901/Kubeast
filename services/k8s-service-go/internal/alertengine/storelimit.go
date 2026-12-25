package alertengine

import (
	"context"
	"errors"
	"slices"
	"sync"
	"time"
)

const (
	breakerFails = 5
	breakerOpen  = 30 * time.Second
)

// queriesAtOnce bounds the answers the engine holds at once, whatever the number of stores.
const queriesAtOnce = 16

const (
	// slowQuery is past which, or out of time, a store's last rule query makes it a slow store.
	slowQuery = 5 * time.Second
	// quickPlaces is how many of the queriesAtOnce places slow stores never take.
	quickPlaces = 2
)

// slowAnswer says a store's rule query makes it a slow store.
func slowAnswer(took time.Duration, err error) bool {
	return took > slowQuery || errors.Is(err, context.DeadlineExceeded)
}

// storeLimit runs at most max jobs at once against one store, taking the clusters that wait in turn, and leaves one of
// those places to the others once more than one cluster uses the store. Of all stores together at most all run, the
// stores that wait taken in turn, and of those the slow stores together at most all but quickPlaces.
type storeLimit struct {
	max, all int

	mu      sync.Mutex
	running int
	slow    int           // the running jobs that were started as those of a slow store
	turns   []*storeQueue // in the order of their next turn
	stores  map[string]*storeQueue
}

type storeQueue struct {
	running  int
	slow     bool
	clusters []string // in the order of their next turn
	byName   map[string]*clusterQueue
}

type clusterQueue struct {
	running int
	waiting []func()
}

func newStoreLimit(places int) *storeLimit {
	return &storeLimit{max: places, all: queriesAtOnce, stores: map[string]*storeQueue{}}
}

// Submit runs job in a goroutine once the store has a place for cluster.
func (l *storeLimit) Submit(store, cluster string, job func()) {
	l.mu.Lock()
	defer l.mu.Unlock()
	q := l.stores[store]
	if q == nil {
		q = &storeQueue{byName: map[string]*clusterQueue{}}
		l.stores[store] = q
		l.turns = append(l.turns, q)
	}
	c := q.byName[cluster]
	if c == nil {
		c = &clusterQueue{}
		q.byName[cluster] = c
		q.clusters = append(q.clusters, cluster)
	}
	c.waiting = append(c.waiting, job)
	l.start()
}

// Slow records what a store's last rule query said of it.
func (l *storeLimit) Slow(store string, slow bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if q := l.stores[store]; q != nil {
		q.slow = slow
		l.start()
	}
}

// next is the place in q's turns of the cluster that may start a job now, or -1.
func (l *storeLimit) next(q *storeQueue) int {
	if q.running >= l.max {
		return -1
	}
	most := l.max
	if len(q.clusters) > 1 {
		most = max(1, l.max-1)
	}
	return slices.IndexFunc(q.clusters, func(name string) bool {
		c := q.byName[name]
		return len(c.waiting) > 0 && c.running < most
	})
}

// start gives the free places away; the caller holds mu.
func (l *storeLimit) start() {
	for l.running < l.all {
		s := slices.IndexFunc(l.turns, func(q *storeQueue) bool {
			return (!q.slow || l.slow < l.all-quickPlaces) && l.next(q) >= 0
		})
		if s < 0 {
			return
		}
		q := l.turns[s]
		l.turns = append(slices.Delete(l.turns, s, s+1), q)
		i := l.next(q)
		name := q.clusters[i]
		q.clusters = append(slices.Delete(q.clusters, i, i+1), name)
		c := q.byName[name]
		job := c.waiting[0]
		c.waiting = c.waiting[1:]
		c.running++
		q.running++
		l.running++
		// the job keeps how it was counted: the store may be slow or quick again by the time it ends
		counted := q.slow
		if counted {
			l.slow++
		}
		go func() {
			defer func() {
				l.mu.Lock()
				defer l.mu.Unlock()
				c.running--
				q.running--
				l.running--
				if counted {
					l.slow--
				}
				l.start()
			}()
			job()
		}()
	}
}

// breakers keeps one breaker a store: after breakerFails failures in a row the store is asked a query no rule wrote,
// and only when that fails too are the rules' queries held back.
type breakers struct {
	mu     sync.Mutex
	stores map[string]*breaker
}

type breaker struct {
	fails     int
	open      bool
	probeFrom time.Time
	probing   bool
}

type gate int

const (
	gateClosed gate = iota // ask the rule's query
	gateProbe              // open long enough: ask the check query first
	gateOpen               // ask nothing
)

func newBreakers() *breakers { return &breakers{stores: map[string]*breaker{}} }

func (b *breakers) get(key string) *breaker {
	s := b.stores[key]
	if s == nil {
		s = &breaker{}
		b.stores[key] = s
	}
	return s
}

// Before says what a query of the store may do at now; a gateProbe is one caller's until it calls Probed.
func (b *breakers) Before(key string, now time.Time) gate {
	b.mu.Lock()
	defer b.mu.Unlock()
	s := b.get(key)
	switch {
	case !s.open:
		return gateClosed
	case s.probing || now.Before(s.probeFrom):
		return gateOpen
	}
	s.probing = true
	return gateProbe
}

// Failed counts a failed query; true hands the caller the check, which it answers with Probed.
func (b *breakers) Failed(key string) (check bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	s := b.get(key)
	s.fails++
	if s.open || s.probing || s.fails < breakerFails {
		return false
	}
	s.probing = true
	return true
}

// Probed records what the check query gave.
func (b *breakers) Probed(key string, ok bool, now time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	s := b.get(key)
	s.probing = false
	s.open = !ok
	s.probeFrom = now.Add(breakerOpen)
	s.fails = 0
}

func (b *breakers) Succeeded(key string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.get(key).fails = 0
}

func (b *breakers) Open(key string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.get(key).open
}
