package registercode

import (
	"sync"
	"time"
)

// Limiter counts the requests of a source in a minute that the routes known by a code take, and refuses past Max. The
// count is per pod (docs/high-availability.md): the code is 256 bits, so this is a cap on the load an address can put
// on the database, not what keeps a code safe.
type Limiter struct {
	Max int

	mu      sync.Mutex
	started time.Time
	counts  map[string]int
}

// DefaultMax is the requests a minute of one source.
const DefaultMax = 30

// maxSources bounds the sources one minute remembers; past it every further source shares one count.
const maxSources = 10000

// Allow counts a request of source at now and says whether it is within the limit.
func (l *Limiter) Allow(source string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.counts == nil || now.Sub(l.started) >= time.Minute || now.Before(l.started) {
		l.counts, l.started = map[string]int{}, now
	}
	if _, known := l.counts[source]; !known && len(l.counts) >= maxSources {
		source = ""
	}
	l.counts[source]++
	max := l.Max
	if max <= 0 {
		max = DefaultMax
	}
	return l.counts[source] <= max
}
