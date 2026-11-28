package ws

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/watch"
)

const sharedNodeJSON = `{"apiVersion":"v1","kind":"Node","metadata":{"name":"n1","resourceVersion":"%s","creationTimestamp":"2026-11-01T00:00:00Z","labels":{"node-role.kubernetes.io/control-plane":"","zone":"a"}},"spec":{"taints":[{"key":"k","effect":"NoSchedule"}]},"status":{"conditions":[{"type":"Ready","status":"True","reason":"KubeletReady","message":"kubelet is posting ready status","lastHeartbeatTime":"2026-11-27T00:00:00Z"}],"addresses":[{"type":"InternalIP","address":"10.0.0.1"}],"capacity":{"cpu":"4","memory":"16Gi"},"allocatable":{"cpu":"3900m","memory":"15Gi"},"nodeInfo":{"kubeletVersion":"v1.37.2","osImage":"x","kernelVersion":"6.1","containerRuntimeVersion":"containerd://2.1"},"images":[{"names":["a"],"sizeBytes":1}]}}`

func sharedNode(t *testing.T, version string) *unstructured.Unstructured {
	t.Helper()
	u := &unstructured.Unstructured{}
	if err := json.Unmarshal([]byte(fmt.Sprintf(sharedNodeJSON, version)), &u.Object); err != nil {
		t.Fatal(err)
	}
	return u
}

// nodeAPI is a fake API server's node watches: it counts them, keeps each one's query, and sends each the events
// queued for it before holding it open.
type nodeAPI struct {
	mu      sync.Mutex
	queries []string
	watches atomic.Int32
	open    atomic.Int32 // watches the API server is serving now
	events  []string
	status  int
}

func (a *nodeAPI) serve(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/api/v1/nodes" || r.URL.Query().Get("watch") != "true" {
		http.NotFound(w, r)
		return
	}
	a.watches.Add(1)
	a.open.Add(1)
	defer a.open.Add(-1)
	a.mu.Lock()
	a.queries = append(a.queries, r.URL.RawQuery)
	events, status := a.events, a.status
	a.mu.Unlock()
	if status != 0 {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		fmt.Fprintf(w, `{"apiVersion":"v1","kind":"Status","status":"Failure","reason":"Forbidden","code":%d,"message":"nodes is forbidden"}`, status)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	for _, e := range events {
		fmt.Fprintln(w, e)
	}
	endInitialEvents(w, r, "v1", "Node", "100")
	w.(http.Flusher).Flush()
	<-r.Context().Done()
}

func (a *nodeAPI) refuse(status int) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.status = status
}

func (a *nodeAPI) query(i int) string {
	a.mu.Lock()
	defer a.mu.Unlock()
	if i >= len(a.queries) {
		return ""
	}
	return a.queries[i]
}

// fakeFeeds is a node feed the test drives.
type fakeFeeds struct {
	mu      sync.Mutex
	h       sharedwatch.Handler
	asks    atomic.Int32
	follows atomic.Int32
	touched atomic.Int32
	stopped atomic.Int32
	none    atomic.Bool
}

func (f *fakeFeeds) FollowNodes(ctx context.Context, h sharedwatch.Handler) (sharedwatch.Following, bool) {
	f.asks.Add(1)
	if f.none.Load() {
		return nil, false
	}
	f.follows.Add(1)
	f.mu.Lock()
	f.h = h
	f.mu.Unlock()
	return fakeFollowing{f}, true
}

func (f *fakeFeeds) send(e sharedwatch.Event) {
	f.mu.Lock()
	h := f.h
	f.mu.Unlock()
	h.Event(e)
}

type fakeFollowing struct{ f *fakeFeeds }

func (x fakeFollowing) Stop()  { x.f.stopped.Add(1) }
func (x fakeFollowing) Touch() { x.f.touched.Add(1) }

// fakeChecks answers every person alike.
type fakeChecks struct {
	mu      sync.Mutex
	allowed bool
	err     error
	until   time.Time
	asked   atomic.Int32
	fresh   atomic.Int32
	// hold, when set, keeps every check asked again (fresh) waiting until it is closed or the check's time is up.
	hold chan struct{}
}

func (c *fakeChecks) SharedReadAnswer(ctx context.Context, group, resource, namespace string, fresh bool) (bool, time.Time, error) {
	c.asked.Add(1)
	if fresh {
		c.fresh.Add(1)
		c.mu.Lock()
		hold := c.hold
		c.mu.Unlock()
		if hold != nil {
			select {
			case <-hold:
			case <-ctx.Done():
				return false, time.Time{}, ctx.Err()
			}
		}
	}
	if group != "" || resource != "nodes" || namespace != "" {
		return false, time.Time{}, fmt.Errorf("asked %s/%s in %q", group, resource, namespace)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.allowed, c.until, c.err
}

func (c *fakeChecks) set(allowed bool, until time.Time, err error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.allowed, c.until, c.err = allowed, until, err
}

// offSource is an off list the test changes.
type offSource struct {
	mu      sync.Mutex
	version int64
	off     sharedwatch.Off
}

func (o *offSource) ReadOff(context.Context) (int64, sharedwatch.Off, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.version, o.off, nil
}

func (o *offSource) set(version int64, off sharedwatch.Off) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.version, o.off = version, off
}

type sharedRig struct {
	m      *Multiplexer
	api    *nodeAPI
	feeds  *fakeFeeds
	checks *fakeChecks
	off    *offSource
	sync   *sharedwatch.Sync
	clock  atomic.Int64
}

// newSharedRig is a multiplexer on a fake API server whose node lists share a fake feed (shared=false: no sharing,
// as the default install).
func newSharedRig(t *testing.T, shared bool) *sharedRig {
	t.Helper()
	r := &sharedRig{api: &nodeAPI{}, feeds: &fakeFeeds{}, off: &offSource{}}
	r.clock.Store(time.Date(2026, 11, 27, 16, 0, 0, 0, time.UTC).UnixNano())
	r.checks = &fakeChecks{allowed: true, until: r.now().Add(time.Minute)}
	r.m = muxOn(t, r.api.serve)
	r.m.sharedNow = r.now
	if shared {
		r.sync = sharedwatch.NewSync(r.off, sharedwatch.Limits{Enabled: true, Nodes: true}, nil)
		r.sync.Read(context.Background())
		r.m.Shared = &Shared{Feeds: r.feeds, Checks: r.checks, Switch: r.sync}
	}
	return r
}

func (r *sharedRig) now() time.Time { return time.Unix(0, r.clock.Load()) }

func (r *sharedRig) advance(d time.Duration) { r.clock.Add(int64(d)) }

func (r *sharedRig) hub(t *testing.T) *sharedHub {
	t.Helper()
	r.m.hubMu.Lock()
	defer r.m.hubMu.Unlock()
	h := r.m.hubs[hubKey{cluster: "c1", gvr: nodesKind.gvr}]
	if h == nil {
		t.Fatal("no hub")
	}
	return h
}

// sweep is one sweep of h as the replica's (sweepHubs) makes it, with each check it sends answered before it returns.
func (h *sharedHub) sweep() {
	for _, s := range h.sweepOnce() {
		h.askOne(s)
	}
}

func waitShared(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(2 * time.Millisecond)
	}
}

func nodeList(t *testing.T, r *sharedRig) *websocket.Conn {
	t.Helper()
	conn := socketTo(t, r.m, everyCluster)
	request(t, conn, "REQUEST", "c1", "/api/v1/nodes", "watch=1")
	return conn
}

// TestSharedNodeListsOpenNoWatchOfTheirOwn measures what the sharing is for: with it off every open node list is a
// watch at the API server; with it on they are none, the hub following the informer's one watch that is there anyway.
func TestSharedNodeListsOpenNoWatchOfTheirOwn(t *testing.T) {
	const lists = 20
	counts := map[bool][3]int{}
	for _, shared := range []bool{false, true} {
		r := newSharedRig(t, shared)
		r.api.events = []string{fmt.Sprintf(`{"type":"ADDED","object":%s}`, fmt.Sprintf(sharedNodeJSON, "101"))}
		conns := make([]*websocket.Conn, lists)
		for i := range conns {
			conns[i] = nodeList(t, r)
		}
		waitForSubscriptions(t, r.m, lists)
		if shared {
			waitShared(t, "every list on the hub", func() bool { _, n := r.m.sharedCounts(); return n == lists })
		} else {
			waitShared(t, "a watch per list", func() bool { return int(r.api.watches.Load()) == lists })
		}
		time.Sleep(50 * time.Millisecond) // a late watch would show up here
		hubs, onHubs := r.m.sharedCounts()
		counts[shared] = [3]int{int(r.api.watches.Load()), hubs, onHubs}
		if shared {
			if r.feeds.follows.Load() != 1 {
				t.Fatalf("feeds followed = %d, want 1 for the cluster", r.feeds.follows.Load())
			}
			// the join's RESYNC, then the event once per list as its own watch sends it
			r.feeds.send(sharedwatch.Event{Type: watch.Added, Object: sharedNode(t, "101")})
			for i, c := range conns {
				if f := nextFrame(t, c); f.Type != "RESYNC" {
					t.Fatalf("list %d: first frame %s, want the join's RESYNC", i, f.Type)
				}
				if f := nextFrame(t, c); f.Type != "DATA" || f.Data.Type != "ADDED" || f.Data.Object["name"] != "n1" || f.ClusterID != "c1" || f.Path != "/api/v1/nodes" || f.Query != "watch=1" {
					t.Fatalf("list %d: frame %+v", i, f)
				}
			}
		}
	}
	off, on := counts[false], counts[true]
	t.Logf("node lists %d: API server node watches off=%d on=%d (hubs on=%d, lists on hubs=%d); the informer's one node watch per cluster is there in both", lists, off[0], on[0], on[1], on[2])
	if off[0] != lists || on[0] != 0 || on[1] != 1 || on[2] != lists {
		t.Fatalf("watches off %v on %v", off, on)
	}
	if path := os.Getenv("SHARED_WATCH_COUNT_OUT"); path != "" {
		line := fmt.Sprintf("lists=%d off_api_node_watches=%d on_api_node_watches=%d on_hubs=%d on_lists_on_hubs=%d informer_node_watches_per_cluster=1\n", lists, off[0], on[0], on[1], on[2])
		if err := os.WriteFile(path, []byte(line), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// TestASharedEventIsTheBytesOfTheListsOwnWatch: the DATA a hub sends is the DATA the list's own watch sends for the
// same event, envelope and row.
func TestASharedEventIsTheBytesOfTheListsOwnWatch(t *testing.T) {
	own := newSharedRig(t, false)
	own.api.events = []string{fmt.Sprintf(`{"type":"MODIFIED","object":%s}`, fmt.Sprintf(sharedNodeJSON, "101"))}
	ownConn := nodeList(t, own)
	var ownRaw json.RawMessage
	if err := ownConn.ReadJSON(&ownRaw); err != nil {
		t.Fatal(err)
	}

	r := newSharedRig(t, true)
	conn := nodeList(t, r)
	if f := nextFrame(t, conn); f.Type != "RESYNC" {
		t.Fatalf("first frame %s", f.Type)
	}
	r.feeds.send(sharedwatch.Event{Type: watch.Modified, Object: sharedNode(t, "101")})
	var sharedRaw json.RawMessage
	if err := conn.ReadJSON(&sharedRaw); err != nil {
		t.Fatal(err)
	}
	if string(sharedRaw) != string(ownRaw) {
		t.Fatalf("shared frame\n%s\nown watch's frame\n%s", sharedRaw, ownRaw)
	}
}

func TestOnlyTheNodeListsOwnPathAndQueryAreShared(t *testing.T) {
	cases := map[[2]string]bool{
		{"/api/v1/nodes", "watch=1"}:                                  true,
		{"/api/v1/nodes", "watch=1&labelSelector=a%3Db"}:              false,
		{"/api/v1/nodes", "watch=1&fieldSelector=metadata.name%3Dn1"}: false,
		{"/api/v1/nodes", "watch=1&notify=1"}:                         false,
		{"/api/v1/nodes", "watch=true"}:                               false,
		{"/api/v1/nodes", "watch=1&watch=1"}:                          false,
		{"/api/v1/nodes", ""}:                                         false,
		{"/api/v1/nodes/", "watch=1"}:                                 false,
		{"/api/v1/pods", "watch=1"}:                                   false,
		{"/api/v1/namespaces/a/nodes", "watch=1"}:                     false,
		{"/api/v1/pvs", "watch=1"}:                                    false,
		{"/api/v1/secrets", "watch=1"}:                                false,
	}
	for k, want := range cases {
		if got := sharesNodes(RequestMessage{Path: k[0], Query: k[1]}); got != want {
			t.Errorf("%s?%s shared = %v, want %v", k[0], k[1], got, want)
		}
	}
}

// TestAListThePersonMayNotSurelyReadKeepsItsOwnWatch: a refusal, a failed check, an answer already over, no feed or
// the switch off — each leaves the list to its own watch, which the API server authorizes.
func TestAListThePersonMayNotSurelyReadKeepsItsOwnWatch(t *testing.T) {
	cases := map[string]func(r *sharedRig){
		"refused":      func(r *sharedRig) { r.checks.set(false, r.now().Add(time.Minute), nil) },
		"check failed": func(r *sharedRig) { r.checks.set(true, r.now().Add(time.Minute), errors.New("429")) },
		"answer over":  func(r *sharedRig) { r.checks.set(true, r.now(), nil) },
		"no feed":      func(r *sharedRig) { r.feeds.none.Store(true) },
		"switch off":   func(r *sharedRig) { r.off.set(1, sharedwatch.Off{All: true}); r.sync.Read(context.Background()) },
		"cluster off": func(r *sharedRig) {
			r.off.set(1, sharedwatch.Off{Clusters: []string{"c1"}})
			r.sync.Read(context.Background())
		},
		"hub panicked": func(r *sharedRig) { r.m.sharedOff.Store(true) },
		"never read": func(r *sharedRig) {
			r.m.Shared.Switch = sharedwatch.NewSync(r.off, sharedwatch.Limits{Enabled: true, Nodes: true}, nil)
		},
		"chart has off": func(r *sharedRig) {
			r.m.Shared.Switch = sharedwatch.NewSync(r.off, sharedwatch.Limits{Enabled: true}, nil)
		},
	}
	for name, setup := range cases {
		t.Run(name, func(t *testing.T) {
			r := newSharedRig(t, true)
			setup(r)
			if name == "chart has off" {
				r.m.Shared.Switch.Read(context.Background())
			}
			nodeList(t, r)
			waitShared(t, "the list's own watch", func() bool { return r.api.watches.Load() == 1 })
			if _, n := r.m.sharedCounts(); n != 0 {
				t.Fatalf("%d lists on a hub", n)
			}
		})
	}
}

// TestAClusterWithNoFeedIsAskedForOneOnceAWhile: lists arriving while the informers are not in step wait for them
// once, not once each; after sharedNoFeedFor a feed is asked for again.
func TestAClusterWithNoFeedIsAskedForOneOnceAWhile(t *testing.T) {
	r := newSharedRig(t, true)
	r.feeds.none.Store(true)
	for range 3 {
		nodeList(t, r)
	}
	waitShared(t, "three watches of their own", func() bool { return r.api.watches.Load() == 3 })
	if n := r.feeds.asks.Load(); n != 1 {
		t.Fatalf("feeds asked %d times, want once", n)
	}
	r.advance(sharedNoFeedFor)
	nodeList(t, r)
	waitShared(t, "the fourth watch", func() bool { return r.api.watches.Load() == 4 })
	if n := r.feeds.asks.Load(); n != 2 {
		t.Fatalf("feeds asked %d times, want again after the wait", n)
	}
}

// movingRig is a rig whose node lists open while the cluster has no feed and look for the hub again every few
// milliseconds; its counters are its own.
func movingRig(t *testing.T) *sharedRig {
	t.Helper()
	r := newSharedRig(t, true)
	r.m.sharedCount = newSharedMetrics()
	r.m.sharedMoveWait = func() time.Duration { return 5 * time.Millisecond }
	r.feeds.none.Store(true)
	r.api.events = []string{fmt.Sprintf(`{"type":"MODIFIED","object":%s}`, fmt.Sprintf(sharedNodeJSON, "101"))}
	return r
}

// TestAListOpenedBeforeTheFeedMovesOntoTheHubOnceThereIsOne: a list that opened while the cluster's informers were not in
// step (a restart, a cluster just registered) follows its own watch, and once there is a feed it moves onto the hub: its
// watch has ended before the join's RESYNC, and every frame after it is the hub's.
func TestAListOpenedBeforeTheFeedMovesOntoTheHubOnceThereIsOne(t *testing.T) {
	r := movingRig(t)
	c := nodeList(t, r)
	if f := nextFrame(t, c); f.Type != "DATA" || f.Data.Type != "MODIFIED" {
		t.Fatalf("first frame %s %s, want its own watch's event", f.Type, f.Data.Type)
	}
	if _, n := r.m.sharedCounts(); n != 0 {
		t.Fatalf("%d lists on a hub before there is a feed", n)
	}
	r.feeds.none.Store(false)
	r.advance(sharedNoFeedFor)
	waitShared(t, "the list on the hub", func() bool { _, n := r.m.sharedCounts(); return n == 1 })
	waitShared(t, "its own watch ended", func() bool { return r.api.open.Load() == 0 })
	if f := nextFrame(t, c); f.Type != "RESYNC" {
		t.Fatalf("after the move: %s %s, want the join's RESYNC", f.Type, f.Data.Type)
	}
	r.feeds.send(sharedwatch.Event{Type: watch.Modified, Object: sharedNode(t, "102")})
	if f := nextFrame(t, c); f.Type != "DATA" || f.Data.Type != "MODIFIED" || f.Data.Object["name"] != "n1" {
		t.Fatalf("after the RESYNC: %+v, want the hub's DATA", f)
	}
	if n := r.api.watches.Load(); n != 1 {
		t.Fatalf("watches at the API server = %d, want the one before the move", n)
	}
	if got := valueOf(t, r.m.sharedCount, "kubeast_ws_shared_moves_total", "result", moveJoined); got != 1 {
		t.Fatalf("moves joined = %v, want 1", got)
	}
	if got := valueOf(t, r.m.sharedCount, "kubeast_ws_shared_resyncs_total", "reason", resyncJoin); got != 1 {
		t.Fatalf("join RESYNCs = %v, want 1", got)
	}
}

// TestAListTheHubDoesNotTakeGoesOnFromItsWatch is the reverse: when the feed comes but the person's answer no longer
// allows the list, it is not moved — its watch goes on from the version it had, with no RESYNC and nothing read again.
func TestAListTheHubDoesNotTakeGoesOnFromItsWatch(t *testing.T) {
	r := movingRig(t)
	c := nodeList(t, r)
	if f := nextFrame(t, c); f.Type != "DATA" {
		t.Fatalf("first frame %s", f.Type)
	}
	r.checks.set(false, r.now().Add(time.Minute), nil)
	r.feeds.none.Store(false)
	r.advance(sharedNoFeedFor)
	waitShared(t, "the move given up", func() bool {
		return valueOf(t, r.m.sharedCount, "kubeast_ws_shared_moves_total", "result", moveKept) == 1
	})
	waitShared(t, "its watch going on", func() bool { return r.api.watches.Load() == 2 })
	// the last version its watch had: the bookmark that ended the watch list's objects
	if q := r.api.query(1); !strings.Contains(q, "resourceVersion=100") || strings.Contains(q, "sendInitialEvents") {
		t.Fatalf("the watch after asked %q, want from 100 with no watch list", q)
	}
	if f := nextFrame(t, c); f.Type != "DATA" {
		t.Fatalf("after: %s, want its own watch's DATA and no RESYNC", f.Type)
	}
	if _, n := r.m.sharedCounts(); n != 0 {
		t.Fatalf("%d lists on a hub", n)
	}
	if got := valueOf(t, r.m.sharedCount, "kubeast_ws_shared_moves_total", "result", moveJoined); got != 0 {
		t.Fatalf("moves joined = %v", got)
	}
}

// TestAListWaitingForItsFeedStaysPutWhileTheSharingIsOff, the other reverse: with the cluster's node lists turned off,
// a waiting list keeps the one watch it has — no hub, no second watch, no frame, nothing counted.
func TestAListWaitingForItsFeedStaysPutWhileTheSharingIsOff(t *testing.T) {
	r := movingRig(t)
	c := nodeList(t, r)
	if f := nextFrame(t, c); f.Type != "DATA" {
		t.Fatalf("first frame %s", f.Type)
	}
	r.off.set(3, sharedwatch.Off{Clusters: []string{"c1"}})
	r.sync.Read(context.Background())
	r.feeds.none.Store(false)
	r.advance(sharedNoFeedFor)
	asks := r.feeds.asks.Load()
	time.Sleep(100 * time.Millisecond) // twenty looks
	if r.api.watches.Load() != 1 || r.api.open.Load() != 1 {
		t.Fatalf("watches %d (open %d), want the one it had", r.api.watches.Load(), r.api.open.Load())
	}
	if r.feeds.asks.Load() != asks {
		t.Fatalf("feeds asked again while the sharing is off for the cluster")
	}
	_ = c.SetReadDeadline(time.Now().Add(50 * time.Millisecond))
	if err := c.ReadJSON(&frame{}); err == nil {
		t.Fatal("a frame came while nothing changed")
	}
	for _, res := range []string{moveJoined, moveKept} {
		if got := valueOf(t, r.m.sharedCount, "kubeast_ws_shared_moves_total", "result", res); got != 0 {
			t.Fatalf("moves %s = %v", res, got)
		}
	}
}

// TestAListWaitingForItsFeedEndsWithItsSocket: closing the page ends the watch and the wait, and the subscription goes.
func TestAListWaitingForItsFeedEndsWithItsSocket(t *testing.T) {
	r := movingRig(t)
	c := nodeList(t, r)
	if f := nextFrame(t, c); f.Type != "DATA" {
		t.Fatalf("first frame %s", f.Type)
	}
	_ = c.Close()
	waitShared(t, "the watch ended", func() bool { return r.api.open.Load() == 0 })
	waitShared(t, "the subscription gone", func() bool { return r.m.SubscriptionCount() == 0 })
}

// TestTurnedOffEveryListGoesOnFromItsCursor: a reading of the switch that turns the node lists off hands each list to a
// watch of its own from the version the hub last told it — no opening place, no list read again, no RESYNC.
func TestTurnedOffEveryListGoesOnFromItsCursor(t *testing.T) {
	r := newSharedRig(t, true)
	r.api.events = []string{fmt.Sprintf(`{"type":"MODIFIED","object":%s}`, fmt.Sprintf(sharedNodeJSON, "102"))}
	conns := []*websocket.Conn{nodeList(t, r), nodeList(t, r), nodeList(t, r)}
	waitShared(t, "three lists on the hub", func() bool { _, n := r.m.sharedCounts(); return n == 3 })
	for _, c := range conns {
		if f := nextFrame(t, c); f.Type != "RESYNC" {
			t.Fatalf("first frame %s", f.Type)
		}
	}
	r.feeds.send(sharedwatch.Event{Type: watch.Modified, Object: sharedNode(t, "101")})
	for _, c := range conns {
		if f := nextFrame(t, c); f.Type != "DATA" {
			t.Fatalf("frame %s, want the shared DATA", f.Type)
		}
	}
	r.off.set(7, sharedwatch.Off{Groups: []string{sharedwatch.GroupNodes}})
	r.sync.Read(context.Background())
	r.hub(t).sweep()
	waitShared(t, "a watch per list", func() bool { return r.api.watches.Load() == 3 })
	for i := range 3 {
		q := r.api.query(i)
		if !strings.Contains(q, "resourceVersion=101") || strings.Contains(q, "sendInitialEvents") {
			t.Fatalf("watch %d asked %q, want from 101 with no watch list", i, q)
		}
	}
	for i, c := range conns {
		f := nextFrame(t, c)
		if f.Type != "DATA" || f.Data.Type != "MODIFIED" {
			t.Fatalf("list %d after the handover: %s %s, want its own watch's next event and no RESYNC", i, f.Type, f.Data.Type)
		}
	}
	if q := r.m.openings; q != nil && q.InUse() != 0 {
		t.Fatalf("opening places in use: %d", q.InUse())
	}
	if hubs, n := r.m.sharedCounts(); n != 0 || hubs != 1 {
		t.Fatalf("hubs %d, lists on them %d", hubs, n)
	}
	// turned on again, a list already on its own watch stays there; a new one shares
	r.off.set(8, sharedwatch.Off{})
	r.sync.Read(context.Background())
	r.hub(t).sweep()
	nodeList(t, r)
	waitShared(t, "the new list on the hub", func() bool { _, n := r.m.sharedCounts(); return n == 1 })
	if r.api.watches.Load() != 3 {
		t.Fatalf("watches = %d, want the three handed over", r.api.watches.Load())
	}
}

// TestAListedEventLeavesNoPlaceToGoOnFrom: after an event from a read of the whole list, or a tombstone, the list goes
// back to a watch from no version, which sends a RESYNC once it is on, as a new list's watch does.
func TestAListedEventLeavesNoPlaceToGoOnFrom(t *testing.T) {
	r := newSharedRig(t, true)
	conn := nodeList(t, r)
	if f := nextFrame(t, conn); f.Type != "RESYNC" {
		t.Fatalf("first frame %s", f.Type)
	}
	r.feeds.send(sharedwatch.Event{Type: watch.Modified, Object: sharedNode(t, "101")})
	r.feeds.send(sharedwatch.Event{Type: watch.Modified, Object: sharedNode(t, "150"), Listed: true})
	for range 2 {
		if f := nextFrame(t, conn); f.Type != "DATA" {
			t.Fatalf("frame %s", f.Type)
		}
	}
	r.off.set(2, sharedwatch.Off{All: true})
	r.sync.Read(context.Background())
	r.hub(t).sweep()
	waitShared(t, "the list's own watch", func() bool { return r.api.watches.Load() == 1 })
	if q := r.api.query(0); strings.Contains(q, "resourceVersion=1") {
		t.Fatalf("watch asked %q, want one from no version", q)
	}
	if f := nextFrame(t, conn); f.Type != "RESYNC" {
		t.Fatalf("frame %s, want the RESYNC of a watch from no version", f.Type)
	}
}

// TestAnAnswerThatEndsHoldsTheEventsBackUntilANewAllow: past its answer's end a list gets nothing and keeps nothing; a
// new allow sends a RESYNC, a refusal hands the list over from the version it last had (its own watch is the API
// server's to authorize), and two failed checks in a row hand it over too.
func TestAnAnswerThatEndsHoldsTheEventsBackUntilANewAllow(t *testing.T) {
	r := newSharedRig(t, true)
	conn := nodeList(t, r)
	if f := nextFrame(t, conn); f.Type != "RESYNC" {
		t.Fatalf("first frame %s", f.Type)
	}
	r.feeds.send(sharedwatch.Event{Type: watch.Modified, Object: sharedNode(t, "101")})
	if f := nextFrame(t, conn); f.Type != "DATA" {
		t.Fatalf("frame %s", f.Type)
	}
	h := r.hub(t)
	r.advance(61 * time.Second)
	r.feeds.send(sharedwatch.Event{Type: watch.Modified, Object: sharedNode(t, "102")})
	r.checks.set(true, r.now().Add(time.Minute), nil)
	h.sweep()
	if r.checks.fresh.Load() != 1 {
		t.Fatalf("fresh checks = %d, want 1", r.checks.fresh.Load())
	}
	if f := nextFrame(t, conn); f.Type != "RESYNC" {
		t.Fatalf("after the new allow: %s, want a RESYNC and not the event held back", f.Type)
	}
	r.feeds.send(sharedwatch.Event{Type: watch.Modified, Object: sharedNode(t, "103")})
	if f := nextFrame(t, conn); f.Type != "DATA" {
		t.Fatalf("frame %s", f.Type)
	}

	r.advance(45 * time.Second) // within sharedAskAhead of its end
	r.checks.set(false, r.now().Add(time.Minute), nil)
	r.api.refuse(http.StatusForbidden)
	h.sweep()
	waitShared(t, "the refused list's own watch", func() bool { return r.api.watches.Load() == 1 })
	if q := r.api.query(0); !strings.Contains(q, "resourceVersion=103") {
		t.Fatalf("watch asked %q, want from 103", q)
	}
	if f := nextFrame(t, conn); f.Type != "ERROR" || f.Error.Reason != reasonForbidden {
		t.Fatalf("frame %+v, want the cluster's refusal as today", f)
	}

	r2 := newSharedRig(t, true)
	nodeList(t, r2)
	waitShared(t, "the list on the hub", func() bool { _, n := r2.m.sharedCounts(); return n == 1 })
	r2.advance(45 * time.Second)
	r2.checks.set(true, time.Time{}, errors.New("429"))
	h2 := r2.hub(t)
	h2.sweep()
	if _, n := r2.m.sharedCounts(); n != 1 {
		t.Fatal("one failed check handed the list over")
	}
	h2.sweep()
	waitShared(t, "the list's own watch after two failures", func() bool { return r2.api.watches.Load() == 1 })
}

// TestASocketWithNoRoomHoldsUpNoOneAndGoesOnItsOwnWatchTheThirdTime
func TestASocketWithNoRoomHoldsUpNoOneAndGoesOnItsOwnWatchTheThirdTime(t *testing.T) {
	r := newSharedRig(t, true)
	h := &sharedHub{m: r.m, key: hubKey{cluster: "c1", gvr: nodesKind.gvr}, group: nodesKind.group, on: true, subs: map[*sharedSub]struct{}{}, done: make(chan struct{})}
	slow := make(chan *ResponseMessage, 1)
	fast := make(chan *ResponseMessage, 64)
	var handed []watchProgress
	var mu sync.Mutex
	add := func(ch chan *ResponseMessage) *sharedSub {
		s := &sharedSub{ctx: context.Background(), req: RequestMessage{ClusterID: "c1", Path: "/api/v1/nodes", Query: "watch=1"}, sendCh: ch, until: r.now().Add(time.Minute),
			handover: func(p watchProgress) { mu.Lock(); handed = append(handed, p); mu.Unlock() }}
		h.subs[s] = struct{}{}
		return s
	}
	add(slow)
	add(fast)
	drain := func() { <-slow }
	start := time.Now()
	h.event(sharedwatch.Event{Type: watch.Modified, Object: sharedNode(t, "1")}) // fills the slow socket
	h.event(sharedwatch.Event{Type: watch.Modified, Object: sharedNode(t, "2")}) // no room: once
	drain()
	h.event(sharedwatch.Event{Type: watch.Modified, Object: sharedNode(t, "3")}) // RESYNC takes the room, DATA none: twice
	drain()
	h.event(sharedwatch.Event{Type: watch.Modified, Object: sharedNode(t, "4")}) // the third time
	if d := time.Since(start); d > time.Second {
		t.Fatalf("the hub waited %v on a full socket", d)
	}
	mu.Lock()
	defer mu.Unlock()
	// the RESYNC sent at the fourth event went on from the third, which the list's read after it holds
	if len(handed) != 1 || handed[0].version != "3" || !handed[0].resync || !handed[0].on {
		t.Fatalf("handed over %+v, want once from version 3 with a RESYNC owed", handed)
	}
	if len(fast) != 4 || len(h.subs) != 1 {
		t.Fatalf("the other list got %d frames, %d lists left", len(fast), len(h.subs))
	}
}

// TestAListJoiningAsTheSwitchTurnsOffIsNotTaken: the hub reads the switch again under its lock.
func TestAListJoiningAsTheSwitchTurnsOffIsNotTaken(t *testing.T) {
	r := newSharedRig(t, true)
	nodeList(t, r)
	waitShared(t, "the list on the hub", func() bool { _, n := r.m.sharedCounts(); return n == 1 })
	h := r.hub(t)
	r.off.set(3, sharedwatch.Off{All: true})
	r.sync.Read(context.Background())
	ch := make(chan *ResponseMessage, 4)
	if h.join(context.Background(), RequestMessage{Path: "/api/v1/nodes", Query: "watch=1"}, ch, r.now().Add(time.Minute), audit.Record{}, func(watchProgress) {}) {
		t.Fatal("a list joined after the switch turned off")
	}
	if len(ch) != 0 {
		t.Fatal("a refused join was sent a frame")
	}
}

// TestAHubThatPanicsHandsEveryListOverAndNothingIsSharedAfter
func TestAHubThatPanicsHandsEveryListOverAndNothingIsSharedAfter(t *testing.T) {
	r := newSharedRig(t, true)
	nodeList(t, r)
	nodeList(t, r)
	waitShared(t, "two lists on the hub", func() bool { _, n := r.m.sharedCounts(); return n == 2 })
	r.feeds.send(sharedwatch.Event{Type: watch.Modified, Object: nil})
	waitShared(t, "a watch per list", func() bool { return r.api.watches.Load() == 2 })
	if !r.m.sharedOff.Load() || r.feeds.stopped.Load() != 1 {
		t.Fatalf("sharing off %v, feeds stopped %d", r.m.sharedOff.Load(), r.feeds.stopped.Load())
	}
	nodeList(t, r)
	waitShared(t, "the new list's own watch", func() bool { return r.api.watches.Load() == 3 })
	if hubs, _ := r.m.sharedCounts(); hubs != 0 {
		t.Fatalf("hubs = %d", hubs)
	}
}

// TestAFeedThatEndsHandsEveryListOver: the informer behind it stopped or was refused.
func TestAFeedThatEndsHandsEveryListOver(t *testing.T) {
	r := newSharedRig(t, true)
	nodeList(t, r)
	waitShared(t, "the list on the hub", func() bool { _, n := r.m.sharedCounts(); return n == 1 })
	r.feeds.mu.Lock()
	ended := r.feeds.h.Ended
	r.feeds.mu.Unlock()
	ended()
	waitShared(t, "the list's own watch", func() bool { return r.api.watches.Load() == 1 })
	if hubs, _ := r.m.sharedCounts(); hubs != 0 {
		t.Fatalf("hubs = %d", hubs)
	}
	// the next list makes a new hub on a new feed
	nodeList(t, r)
	waitShared(t, "a new hub", func() bool { _, n := r.m.sharedCounts(); return n == 1 })
	if r.feeds.follows.Load() != 2 {
		t.Fatalf("follows = %d", r.feeds.follows.Load())
	}
}

// TestAHubLeftEmptyStopsAfterItsLinger and is touched while it holds lists.
func TestAHubLeftEmptyStopsAfterItsLinger(t *testing.T) {
	r := newSharedRig(t, true)
	conn := nodeList(t, r)
	waitShared(t, "the list on the hub", func() bool { _, n := r.m.sharedCounts(); return n == 1 })
	h := r.hub(t)
	h.sweep()
	if r.feeds.touched.Load() == 0 {
		t.Fatal("a hub holding a list did not keep the informer in use")
	}
	_ = conn.Close()
	waitShared(t, "the list off the hub", func() bool { _, n := r.m.sharedCounts(); return n == 0 })
	h.sweep()
	if hubs, _ := r.m.sharedCounts(); hubs != 1 {
		t.Fatal("the hub stopped before its linger")
	}
	r.advance(sharedLinger)
	h.sweep()
	if hubs, _ := r.m.sharedCounts(); hubs != 0 || r.feeds.stopped.Load() != 1 {
		t.Fatalf("hubs %d, feeds stopped %d", hubs, r.feeds.stopped.Load())
	}
	select {
	case <-h.done:
	case <-time.After(time.Second):
		t.Fatal("the hub did not end")
	}
	// the replica's sweep ends with its last hub
	r.m.KickSharedHubs()
	waitShared(t, "the replica's sweep ended", func() bool { r.m.hubMu.Lock(); defer r.m.hubMu.Unlock(); return !r.m.sweeping })
}

// TestTheReplicasSweepWaitsForNoCheck: the replica's one sweep sends a list's check on a goroutine of its own and goes
// on, asks a list once while its check is out, and hands every list over when the switch turns off while checks hang.
func TestTheReplicasSweepWaitsForNoCheck(t *testing.T) {
	r := newSharedRig(t, true)
	hold := make(chan struct{})
	r.checks.mu.Lock()
	r.checks.hold = hold
	r.checks.mu.Unlock()
	defer close(hold)
	for range 2 {
		conn := nodeList(t, r)
		if f := nextFrame(t, conn); f.Type != "RESYNC" {
			t.Fatalf("first frame %s", f.Type)
		}
	}
	r.advance(45 * time.Second) // both answers end within sharedAskAhead
	r.m.KickSharedHubs()
	waitShared(t, "both checks out", func() bool { return r.checks.fresh.Load() == 2 })
	r.m.KickSharedHubs()
	time.Sleep(50 * time.Millisecond)
	if n := r.checks.fresh.Load(); n != 2 {
		t.Fatalf("checks asked again %d times, want each list once while its check is out", n)
	}
	r.off.set(9, sharedwatch.Off{All: true})
	r.sync.Read(context.Background())
	r.m.KickSharedHubs()
	waitShared(t, "both lists on watches of their own", func() bool { return r.api.watches.Load() == 2 })
	if _, n := r.m.sharedCounts(); n != 0 {
		t.Fatalf("%d lists on the hub", n)
	}
}

// queuedChecks allows every list until a minute from the rig's clock, after delay or once hold is closed, and counts
// the checks out at once.
type queuedChecks struct {
	until func() time.Time
	delay time.Duration
	hold  chan struct{}
	fresh atomic.Int32
	out   atomic.Int32
	most  atomic.Int32
}

func (c *queuedChecks) SharedReadAnswer(ctx context.Context, group, resource, namespace string, fresh bool) (bool, time.Time, error) {
	if fresh {
		c.fresh.Add(1)
	}
	n := c.out.Add(1)
	defer c.out.Add(-1)
	for {
		most := c.most.Load()
		if n <= most || c.most.CompareAndSwap(most, n) {
			break
		}
	}
	if c.hold != nil {
		select {
		case <-c.hold:
		case <-ctx.Done():
			return false, time.Time{}, ctx.Err()
		}
	}
	time.Sleep(c.delay)
	return true, c.until(), nil
}

// crowdHub is a hub of the rig's node lists with lists on it whose answers end in 15 s, each with a socket of its own.
func crowdHub(t *testing.T, r *sharedRig, lists int) (*sharedHub, []chan *ResponseMessage) {
	t.Helper()
	h := &sharedHub{m: r.m, key: hubKey{cluster: "c1", gvr: nodesKind.gvr}, group: nodesKind.group, on: true, subs: map[*sharedSub]struct{}{}, done: make(chan struct{})}
	sockets := make([]chan *ResponseMessage, lists)
	for i := range sockets {
		sockets[i] = make(chan *ResponseMessage, 4)
		s := &sharedSub{ctx: context.Background(), req: RequestMessage{ClusterID: "c1", Path: "/api/v1/nodes", Query: "watch=1"}, sendCh: sockets[i],
			until: r.now().Add(15 * time.Second), handover: func(watchProgress) { t.Error("a list was handed over") }}
		h.subs[s] = struct{}{}
	}
	return h, sockets
}

// noneAsking says no list of h has a check out or waiting.
func noneAsking(h *sharedHub) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	for s := range h.subs {
		if s.asking {
			return false
		}
	}
	return true
}

// TestEveryDueListIsAskedBeforeItsAnswerEndsHoweverMany: a sweep that finds 700 lists due asks every one of them again
// before their answers end, not 32 of them a sweep, so through three lifetimes of the answers no event is held back
// and no list is sent a RESYNC for a gap in its answer.
func TestEveryDueListIsAskedBeforeItsAnswerEndsHoweverMany(t *testing.T) {
	const lists = 700
	r := newSharedRig(t, true)
	checks := &queuedChecks{until: func() time.Time { return r.now().Add(time.Minute) }, delay: 10 * time.Millisecond}
	r.m.Shared.Checks = checks
	h, sockets := crowdHub(t, r, lists)
	for round := 1; round <= 3; round++ {
		r.m.sweepHub(h) // what the replica's sweep does with each hub, once
		waitShared(t, fmt.Sprintf("round %d: every list asked again", round), func() bool {
			return checks.fresh.Load() == int32(round*lists) && noneAsking(h)
		})
		r.advance(20 * time.Second) // past the end of the answers asked again
		h.event(sharedwatch.Event{Type: watch.Modified, Object: sharedNode(t, fmt.Sprint(100+round))})
		for i, socket := range sockets {
			select {
			case f := <-socket:
				if f.Type != "DATA" {
					t.Fatalf("round %d: list %d got %s, want the event", round, i, f.Type)
				}
			default:
				t.Fatalf("round %d: list %d got nothing: its answer ended before it was asked again", round, i)
			}
			if len(socket) != 0 {
				t.Fatalf("round %d: list %d got more than the event", round, i)
			}
		}
		r.advance(25 * time.Second) // the answers end within sharedAskAhead again
	}
	if n := checks.most.Load(); n > sharedAsksAtOnce {
		t.Fatalf("%d checks out at once, more than %d", n, sharedAsksAtOnce)
	}
}

// TestTheReplicaAsksNoMoreThanItsPlacesAtOnce: with every check hanging, 32 are out and the rest wait in the queue; a
// sweep meanwhile queues none twice; once the checks answer, every list is asked and the goroutines asking end. A list
// whose socket went while it waited is passed without a check.
func TestTheReplicaAsksNoMoreThanItsPlacesAtOnce(t *testing.T) {
	const lists = 700
	r := newSharedRig(t, true)
	hold := make(chan struct{})
	checks := &queuedChecks{until: func() time.Time { return r.now().Add(time.Minute) }, hold: hold}
	r.m.Shared.Checks = checks
	h, _ := crowdHub(t, r, lists)
	r.m.sweepHub(h)
	waitShared(t, "every place taken", func() bool { return checks.out.Load() == sharedAsksAtOnce })
	r.m.sweepHub(h)
	time.Sleep(50 * time.Millisecond)
	r.m.hubMu.Lock()
	queued := len(r.m.askQueue)
	r.m.hubMu.Unlock()
	if n := checks.most.Load(); n != sharedAsksAtOnce || queued != lists-sharedAsksAtOnce {
		t.Fatalf("%d checks out at once and %d waiting, want %d and %d", n, queued, sharedAsksAtOnce, lists-sharedAsksAtOnce)
	}
	close(hold)
	waitShared(t, "every list asked", func() bool { return checks.fresh.Load() == lists && noneAsking(h) })
	waitShared(t, "the goroutines asking ended", func() bool {
		r.m.hubMu.Lock()
		defer r.m.hubMu.Unlock()
		return r.m.askers == 0 && len(r.m.askQueue) == 0
	})
	if n := checks.most.Load(); n != sharedAsksAtOnce {
		t.Fatalf("%d checks out at once, want %d", n, sharedAsksAtOnce)
	}

	gone, cancel := context.WithCancel(context.Background())
	cancel()
	s := &sharedSub{ctx: gone, asking: true}
	h.mu.Lock()
	h.subs[s] = struct{}{}
	h.mu.Unlock()
	r.m.askLater(h, s)
	waitShared(t, "the list that went passed", func() bool { return noneAsking(h) })
	if n := checks.fresh.Load(); n != lists {
		t.Fatalf("a list whose socket went was asked: %d checks, want %d", n, lists)
	}
}

// TestSharedFramesGoIntoQueuesOnlyThroughTell holds the one door: a shared event's bytes are read in tell alone, which
// checks the list's answer before it puts them into the list's queue.
func TestSharedFramesGoIntoQueuesOnlyThroughTell(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	fset := token.NewFileSet()
	readers := map[string]int{}
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(f, func(n ast.Node) bool {
			if fn, ok := n.(*ast.FuncDecl); ok {
				ast.Inspect(fn, func(n ast.Node) bool {
					if sel, ok := n.(*ast.SelectorExpr); ok && sel.Sel.Name == "rowBytes" {
						readers[name+":"+fn.Name.Name]++
					}
					return true
				})
				return false
			}
			if sel, ok := n.(*ast.SelectorExpr); ok && sel.Sel.Name == "rowBytes" {
				readers[name+": outside a function"]++
			}
			return true
		})
	}
	if len(readers) != 1 || readers["shared_nodes.go:tell"] != 1 {
		t.Fatalf("a shared frame's bytes are read in %v, want in tell alone", readers)
	}
}
