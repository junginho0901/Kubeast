package k8s

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// promTestBody is a Prometheus answer of series series, each with labels labels and points samples (points 0 is an
// instant vector's one value), as the API writes it.
func promTestBody(series, points, labels int) []byte {
	var b strings.Builder
	kind := "vector"
	if points > 0 {
		kind = "matrix"
	}
	fmt.Fprintf(&b, `{"status":"success","data":{"resultType":%q,"result":[`, kind)
	for s := 0; s < series; s++ {
		if s > 0 {
			b.WriteByte(',')
		}
		b.WriteString(`{"metric":{`)
		for l := 0; l < labels; l++ {
			if l > 0 {
				b.WriteByte(',')
			}
			fmt.Fprintf(&b, `"label_%02d":"value-%d-of-series-%d-in-the-namespace"`, l, l, s)
		}
		b.WriteString(`},`)
		if points == 0 {
			fmt.Fprintf(&b, `"value":[1763600000.123,"%.10f"]}`, 0.4+float64(s)/1e4)
			continue
		}
		b.WriteString(`"values":[`)
		for p := 0; p < points; p++ {
			if p > 0 {
				b.WriteByte(',')
			}
			fmt.Fprintf(&b, `[%d,"%.10f"]`, 1763600000+300*p, 0.4+float64(p)/1e4)
		}
		b.WriteString(`]}`)
	}
	b.WriteString(`]}}`)
	return []byte(b.String())
}

func promTestDecode(t testing.TB, body []byte) []map[string]interface{} {
	t.Helper()
	var resp prometheusResponse
	if err := json.Unmarshal(body, &resp); err != nil {
		t.Fatal(err)
	}
	return resp.Data.Result
}

// promTestRangeKey is the key of a 24 h range read ending at end, as promFetch makes it.
func promTestRangeKey(end int64) string {
	params := url.Values{}
	params.Set("query", `100 - avg(rate(node_cpu_seconds_total{mode="idle",instance=~"10.0.1.23:9100"}[5m])) * 100`)
	params.Set("start", strconv.FormatInt(end-86400, 10))
	params.Set("end", strconv.FormatInt(end, 10))
	params.Set("step", "300")
	return "6f1c2a9e-3b7d-4e58-9a10-2c4b8d7e6f01|/api/v1/query_range?" + params.Encode() + "|as:0123456789abcdef"
}

// promTestHeld checks the cache's own accounting and returns how many entries and bytes it keeps.
func promTestHeld(t testing.TB, c *promQueryCache) (entries, bytes int) {
	t.Helper()
	c.mu.Lock()
	defer c.mu.Unlock()
	sum := 0
	var last time.Time
	for el := c.order.Front(); el != nil; el = el.Next() {
		e := el.Value.(*promCacheEntry)
		if c.m[e.key] != el {
			t.Fatalf("the list holds %q, which the map does not lead to", e.key)
		}
		if e.expiry.Before(last) {
			t.Fatalf("%q ends before the entry set ahead of it", e.key)
		}
		last = e.expiry
		sum += e.bytes
	}
	if len(c.m) != c.order.Len() || sum != c.bytes {
		t.Fatalf("map %d, list %d entries; bytes counted %d, held %d", len(c.m), c.order.Len(), c.bytes, sum)
	}
	return c.order.Len(), c.bytes
}

// A range read's key holds its start and end, so each read is a new key: with the cache's own bounds, 2 000 of a
// Node drawer's 24 h answers (71 MiB as counted) and 10 000 distinct instant answers leave it at most the bounds, and
// every key added last is still there.
func TestPromQueryCacheManyRangesStayUnderTheBounds(t *testing.T) {
	c := newPromQueryCache(time.Hour)
	day := promTestDecode(t, promTestBody(1, 289, 4))
	for i := int64(0); i < 2000; i++ {
		key := promTestRangeKey(1763600000 + i)
		c.set(key, day)
		entries, bytes := promTestHeld(t, c)
		if entries > promQueryCacheMaxEntries || bytes > promQueryCacheMaxBytes {
			t.Fatalf("after %d ranges: %d entries, %d bytes, past %d and %d", i+1, entries, bytes, promQueryCacheMaxEntries, promQueryCacheMaxBytes)
		}
		if _, ok := c.get(key); !ok {
			t.Fatalf("range %d is not kept right after its set", i)
		}
	}
	entries, bytes := promTestHeld(t, c)
	t.Logf("2 000 ranges of %d bytes each: %d kept, %d bytes", promCacheEntryBytes(promTestRangeKey(0), day), entries, bytes)
	if bytes < promQueryCacheMaxBytes-promCacheEntryBytes(promTestRangeKey(0), day) {
		t.Errorf("only %d bytes kept of %d: the oldest went before the bound was reached", bytes, promQueryCacheMaxBytes)
	}

	one := promTestDecode(t, promTestBody(1, 0, 0))
	for i := 0; i < 10000; i++ {
		c.set(fmt.Sprintf("c1|/api/v1/query?query=sum%%28up%%7Bjob%%3D%%22n-%d%%22%%7D%%29|as:0123456789abcdef", i), one)
	}
	entries, bytes = promTestHeld(t, c)
	t.Logf("then 10 000 instant answers: %d kept, %d bytes", entries, bytes)
	if entries != promQueryCacheMaxEntries || bytes > promQueryCacheMaxBytes {
		t.Errorf("%d entries and %d bytes kept, want %d entries under %d bytes", entries, bytes, promQueryCacheMaxEntries, promQueryCacheMaxBytes)
	}
	if _, ok := c.get(promTestRangeKey(1763600000 + 1999)); ok {
		t.Error("the last range is still kept behind 10 000 newer answers")
	}
}

// What a hit serves does not change: the answer set for the key, the very same, until the moment its TTL ends, also
// while the bounds drop other answers around it.
func TestPromQueryCacheServesAFreshAnswerAsBefore(t *testing.T) {
	at := time.Unix(1763600000, 0)
	c := newPromQueryCache(30 * time.Second)
	c.now = func() time.Time { return at }
	c.maxEntries = 3
	day := promTestDecode(t, promTestBody(1, 289, 4))
	asked := promTestDecode(t, promTestBody(1, 0, 2))
	c.set("asked", asked)
	for i := 0; i < 2; i++ {
		c.set(fmt.Sprintf("range-%d", i), day)
	}
	at = at.Add(30 * time.Second) // the answer's last moment: get served it before and still does
	got, ok := c.get("asked")
	if !ok || &got[0] != &asked[0] {
		t.Fatalf("a fresh answer at its last moment: served %v, the same %v", ok, ok && &got[0] == &asked[0])
	}
	var fetched int32
	got, err := c.do("asked", func() ([]map[string]interface{}, error) {
		atomic.AddInt32(&fetched, 1)
		return nil, nil
	})
	if err != nil || fetched != 0 || &got[0] != &asked[0] {
		t.Fatalf("do on a fresh answer fetched %d times (err %v)", fetched, err)
	}
	c.set("range-2", day) // the bound of 3 drops the oldest, which is "asked"
	if _, ok := c.get("asked"); ok {
		t.Fatal("the oldest answer stayed past the entries bound")
	}
	if _, ok := c.get("range-2"); !ok {
		t.Fatal("the newest answer is not kept")
	}
	at = at.Add(time.Nanosecond)
	if _, ok := c.get("range-0"); ok {
		t.Fatal("an answer is served past its TTL")
	}
}

// An answer leaves once get would no longer serve it, at the next get or set of any key — the key of a range read is
// never asked again, so waiting for its own get kept it until the cluster's caches were cleared.
func TestPromQueryCacheDropsAnswersOnceTheyCannotBeServed(t *testing.T) {
	at := time.Unix(1763600000, 0)
	c := newPromQueryCache(30 * time.Second)
	c.now = func() time.Time { return at }
	day := promTestDecode(t, promTestBody(1, 289, 4))
	for i := int64(0); i < 3; i++ {
		c.set(promTestRangeKey(1763600000+10*i), day)
		at = at.Add(10 * time.Second)
	}
	// at = first set + 30 s: every answer is still one get serves
	if entries, _ := promTestHeld(t, c); entries != 3 {
		t.Fatalf("%d entries before any TTL ended, want 3", entries)
	}
	_, _ = c.get("another key")
	if entries, _ := promTestHeld(t, c); entries != 3 {
		t.Fatalf("an answer at its last moment was dropped (%d entries left)", entries)
	}
	at = at.Add(time.Nanosecond)
	_, _ = c.get("another key")
	if entries, _ := promTestHeld(t, c); entries != 2 {
		t.Fatalf("%d entries after the first answer's TTL, want 2", entries)
	}
	at = at.Add(20 * time.Second)
	c.set("instant", promTestDecode(t, promTestBody(1, 0, 0)))
	entries, bytes := promTestHeld(t, c)
	if entries != 1 || bytes != promCacheEntryBytes("instant", promTestDecode(t, promTestBody(1, 0, 0))) {
		t.Fatalf("after every range's TTL: %d entries, %d bytes, want the one set now", entries, bytes)
	}
	c.clear()
	if entries, bytes := promTestHeld(t, c); entries != 0 || bytes != 0 {
		t.Fatalf("clear left %d entries, %d bytes", entries, bytes)
	}
}

// An answer larger than the bytes bound alone is answered and not kept, and drops nothing kept.
func TestPromQueryCacheAnswersAndDoesNotKeepAnAnswerPastTheBound(t *testing.T) {
	c := newPromQueryCache(time.Minute)
	c.maxBytes = 64 << 10
	small := promTestDecode(t, promTestBody(1, 0, 0))
	c.set("small", small)
	big := promTestDecode(t, promTestBody(4, 289, 4))
	got, err := c.do("big", func() ([]map[string]interface{}, error) { return big, nil })
	if err != nil || len(got) != 4 {
		t.Fatalf("the large answer: %d series, err %v", len(got), err)
	}
	if _, ok := c.get("big"); ok {
		t.Fatal("an answer larger than the bound is kept")
	}
	if _, ok := c.get("small"); !ok {
		t.Fatal("keeping nothing of a large answer dropped another")
	}
}

// Many callers at once — the same keys and new ones, gets, sets and clears — keep the bounds and the accounting, and
// each gets the answer of its own key.
func TestPromQueryCacheConcurrentUseKeepsItsBounds(t *testing.T) {
	var now atomic.Int64
	now.Store(time.Unix(1763600000, 0).UnixNano())
	c := newPromQueryCache(30 * time.Second)
	c.now = func() time.Time { return time.Unix(0, now.Load()) }
	c.maxEntries, c.maxBytes = 64, 256<<10
	answers := map[string][]map[string]interface{}{}
	for _, k := range []string{"instant", "range"} {
		body := promTestBody(2, 0, 3)
		if k == "range" {
			body = promTestBody(1, 289, 4)
		}
		answers[k] = promTestDecode(t, body)
	}
	var wg sync.WaitGroup
	var fetches atomic.Int64
	for g := 0; g < 16; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < 400; i++ {
				kind := "instant"
				key := fmt.Sprintf("c1|instant-%d", i%10)
				if (g+i)%3 == 0 {
					kind, key = "range", fmt.Sprintf("c1|range-%d-%d", g, i)
				}
				got, err := c.do(key, func() ([]map[string]interface{}, error) {
					fetches.Add(1)
					return answers[kind], nil
				})
				if err != nil || len(got) != len(answers[kind]) || &got[0] != &answers[kind][0] {
					t.Errorf("%s: got %d series, err %v", key, len(got), err)
					return
				}
				switch {
				case i%50 == 0:
					now.Add(int64(10 * time.Second))
				case g == 0 && i%97 == 0:
					c.clear()
				}
			}
		}(g)
	}
	wg.Wait()
	entries, bytes := promTestHeld(t, c)
	t.Logf("%d fetches for 6 400 reads; %d entries, %d bytes kept", fetches.Load(), entries, bytes)
	if entries > c.maxEntries || bytes > c.maxBytes {
		t.Fatalf("%d entries, %d bytes after the crowd, past %d and %d", entries, bytes, c.maxEntries, c.maxBytes)
	}
}

// inOwnProcess is true in a process that runs t alone; anywhere else it runs t in one and reports its failure. A heap
// difference taken beside the other tests also counts what they left behind and free meanwhile (a 33 MiB answer of a
// stopped test server, freed late, read as -31 MiB held).
func inOwnProcess(t *testing.T) bool {
	t.Helper()
	const env = "KUBEAST_TEST_ALONE"
	if os.Getenv(env) == t.Name() {
		return true
	}
	cmd := exec.Command(os.Args[0], "-test.run=^"+t.Name()+"$", "-test.v")
	cmd.Env = append(os.Environ(), env+"="+t.Name())
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "--- PASS: "+t.Name()) {
		t.Errorf("in its own process: %v\n%s", err, out)
	} else {
		t.Logf("%s", out)
	}
	return false
}

// The bytes the cache counts are not less than the heap its answers hold, as encoding/json makes them, for the shapes
// the screens and the AI read, and not more than twice it, so the bound is the memory it says.
func TestPromQueryCacheBytesAreNotLessThanTheHeapTheyHold(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates some 4 MiB per shape")
	}
	if !inOwnProcess(t) {
		return
	}
	shapes := []struct {
		name                   string
		series, points, labels int
	}{
		{"a sum, one value", 1, 0, 0},
		{"a node's value", 1, 0, 3},
		{"a value per pod of a Deployment", 50, 0, 1},
		{"targets of a cluster, 15 labels", 300, 0, 15},
		{"a Node drawer's 24 h range", 1, 289, 4},
		{"an HPA's 24 h range, 9 labels", 1, 289, 9},
		{"an AI range of 10 series, 120 points", 10, 120, 12},
	}
	for _, s := range shapes {
		body := promTestBody(s.series, s.points, s.labels)
		one := promCacheEntryBytes(promTestRangeKey(0), promTestDecode(t, body))
		n := (4<<20)/one + 1
		c := newPromQueryCache(time.Hour)
		before := heapInUse()
		for i := 0; i < n; i++ {
			c.set(promTestRangeKey(int64(i)), promTestDecode(t, body))
		}
		after := heapInUse()
		entries, counted := promTestHeld(t, c)
		runtime.KeepAlive(c)
		held := int(after) - int(before)
		t.Logf("%s: %d bytes of JSON, %d entries, %d bytes counted, %d held on the heap (%.2f)", s.name, len(body), entries, counted, held, float64(counted)/float64(held))
		if entries != n {
			t.Fatalf("%s: %d entries kept of %d", s.name, entries, n)
		}
		if counted < held || counted > 2*held {
			t.Errorf("%s: %d bytes counted for %d held", s.name, counted, held)
		}
	}
}

// Filled far past its bytes bound with answers of every shape, the cache holds no more heap than the bound.
func TestPromQueryCacheHeldBytesStayUnderTheBound(t *testing.T) {
	if testing.Short() {
		t.Skip("decodes some 40 MiB of answers")
	}
	if !inOwnProcess(t) {
		return
	}
	bodies := [][]byte{promTestBody(1, 0, 0), promTestBody(50, 0, 1), promTestBody(1, 289, 4), promTestBody(10, 120, 12), promTestBody(300, 0, 15)}
	c := newPromQueryCache(time.Hour)
	c.maxBytes = 4 << 20
	before := heapInUse()
	added := 0
	for i := 0; added < 40<<20; i++ {
		data := promTestDecode(t, bodies[i%len(bodies)])
		key := promTestRangeKey(int64(i))
		added += promCacheEntryBytes(key, data)
		c.set(key, data)
	}
	after := heapInUse()
	entries, counted := promTestHeld(t, c)
	runtime.KeepAlive(c)
	held := int(after) - int(before)
	t.Logf("%d bytes added, %d entries and %d bytes counted, %d held on the heap", added, entries, counted, held)
	if counted > c.maxBytes || held > c.maxBytes {
		t.Errorf("%d bytes counted and %d held, past the bound of %d", counted, held, c.maxBytes)
	}
}
