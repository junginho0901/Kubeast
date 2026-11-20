package k8s

import (
	"container/list"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"
)

// promQueryCache coalesces concurrent identical Prometheus queries (singleflight)
// and caches each result for a short TTL (step 15) — so many users or a fast
// auto-refresh don't fan out into a flood of identical proxy calls. Keys embed
// the cluster id so results never cross clusters. ttl<=0 disables caching but
// keeps the singleflight coalescing.
//
// It keeps at most maxEntries answers and maxBytes of them (promCacheEntryBytes), the oldest going first, and an answer
// leaves at the next get or set once get would no longer serve it: a range query's key holds its start and end, so
// each read makes a key no later get asks for.
type promQueryCache struct {
	ttl        time.Duration
	maxEntries int
	maxBytes   int
	now        func() time.Time
	sf         singleflight.Group
	mu         sync.Mutex
	m          map[string]*list.Element // its Value is a *promCacheEntry
	// order holds the entries oldest set first. Every entry lives ttl, so the first is also the first to end.
	order list.List
	bytes int // the kept entries' promCacheEntryBytes
}

type promCacheEntry struct {
	key    string
	data   []map[string]interface{}
	expiry time.Time
	bytes  int
}

// The bounds of one k8s-service's answers. Within a TTL a tab asks at most 15 keys: the dashboard's 5 instant queries
// and the Node drawer's 8 and its two 24 h ranges; 500 people at that are 7 500 keys, under the entries cap. Counted
// here an instant answer of one series is about 1.3 KiB with its key, so 500 people's 13 take some 8 MiB, and the
// bytes cap keeps them with room for about 200 ranges of 37 KiB: 3.5 % of the Go memory limit at the chart's 512 Mi.
// A range is not asked again under its key, so past that a crowd's ranges push out the oldest answers instead of
// growing the heap. An answer alone larger than maxBytes is answered and not kept.
const (
	promQueryCacheMaxEntries = 8192
	promQueryCacheMaxBytes   = 16 << 20
)

func newPromQueryCache(ttl time.Duration) *promQueryCache {
	return &promQueryCache{
		ttl:        ttl,
		maxEntries: promQueryCacheMaxEntries,
		maxBytes:   promQueryCacheMaxBytes,
		now:        time.Now,
		m:          map[string]*list.Element{},
	}
}

func (c *promQueryCache) get(key string) ([]map[string]interface{}, bool) {
	if c == nil || c.ttl <= 0 {
		return nil, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	c.dropEnded(now)
	el, ok := c.m[key]
	if !ok {
		return nil, false
	}
	e := el.Value.(*promCacheEntry)
	if now.After(e.expiry) {
		c.remove(el)
		return nil, false
	}
	return e.data, true
}

func (c *promQueryCache) set(key string, data []map[string]interface{}) {
	if c == nil || c.ttl <= 0 {
		return
	}
	size := promCacheEntryBytes(key, data)
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	if el, ok := c.m[key]; ok {
		c.remove(el)
	}
	c.dropEnded(now)
	if size > c.maxBytes {
		return
	}
	c.m[key] = c.order.PushBack(&promCacheEntry{key: key, data: data, expiry: now.Add(c.ttl), bytes: size})
	c.bytes += size
	for c.order.Len() > 1 && (c.order.Len() > c.maxEntries || c.bytes > c.maxBytes) {
		c.remove(c.order.Front())
	}
}

// dropEnded drops, oldest first, the entries get would no longer serve.
func (c *promQueryCache) dropEnded(now time.Time) {
	for el := c.order.Front(); el != nil && now.After(el.Value.(*promCacheEntry).expiry); el = c.order.Front() {
		c.remove(el)
	}
}

func (c *promQueryCache) remove(el *list.Element) {
	e := c.order.Remove(el).(*promCacheEntry)
	delete(c.m, e.key)
	c.bytes -= e.bytes
}

// clear drops all cached results (called when a cluster's caches are invalidated,
// e.g. a kubeconfig rotation).
func (c *promQueryCache) clear() {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.m = map[string]*list.Element{}
	c.order.Init()
	c.bytes = 0
	c.mu.Unlock()
}

// do returns the query result for key, coalescing concurrent callers and serving
// a fresh cached value when available.
func (c *promQueryCache) do(key string, fetch func() ([]map[string]interface{}, error)) ([]map[string]interface{}, error) {
	if c == nil {
		return fetch()
	}
	if d, ok := c.get(key); ok {
		return d, nil
	}
	v, err, _ := c.sf.Do(key, func() (interface{}, error) {
		if d, ok := c.get(key); ok { // another caller filled it while we waited
			return d, nil
		}
		d, err := fetch()
		if err != nil {
			return nil, err
		}
		c.set(key, d)
		return d, nil
	})
	if err != nil {
		return nil, err
	}
	return v.([]map[string]interface{}), nil
}

// promCacheEntryOverhead is an entry's own part: its struct, its list element and its place in the map.
const promCacheEntryOverhead = 256

// promCacheEntryBytes is what keeping data under key takes, rounded up: the entry, the key and the answer as
// encoding/json made it (TestPromQueryCacheBytesAreNotLessThanTheHeapTheyHold).
func promCacheEntryBytes(key string, data []map[string]interface{}) int {
	n := promCacheEntryOverhead + allocBytes(len(key)) + allocBytes(8*cap(data))
	for _, m := range data {
		n += jsonMapBytes(m)
	}
	return n
}

// jsonValueBytes is the heap a value encoding/json decoded into an interface{} holds beyond that interface: a string's
// header and bytes, a number's box (8 bytes, a whole 16 where the tiny allocator is off, as under -race), a list's
// header and elements, an object's map. true, false and null hold none.
func jsonValueBytes(v interface{}) int {
	switch x := v.(type) {
	case string:
		return 16 + allocBytes(len(x))
	case float64:
		return 16
	case []interface{}:
		n := 24 + allocBytes(16*cap(x))
		for _, e := range x {
			n += jsonValueBytes(e)
		}
		return n
	case map[string]interface{}:
		return jsonMapBytes(x)
	}
	return 0
}

// jsonMapBytes is a decoded object's map and what it holds. A map of up to 8 keys is its header and one group of 8
// slots (a slot is a 16-byte key and a 16-byte value); past 8 the map's table doubles as it fills, which takes at most
// about 88 bytes a key just after it has.
func jsonMapBytes(m map[string]interface{}) int {
	n := 336
	if len(m) > 8 {
		n = 128 + 88*len(m)
	}
	for k, v := range m {
		n += allocBytes(len(k)) + jsonValueBytes(v)
	}
	return n
}

// allocBytes is n rounded up as the allocator rounds it: to its size class, which is at most a fifth more past 128
// bytes, and past 32 KiB to whole 8 KiB pages.
func allocBytes(n int) int {
	switch {
	case n == 0:
		return 0
	case n <= 128:
		return (n + 15) &^ 15
	case n <= 32<<10:
		return n + n/5
	}
	return (n + 8<<10 - 1) &^ (8<<10 - 1)
}
