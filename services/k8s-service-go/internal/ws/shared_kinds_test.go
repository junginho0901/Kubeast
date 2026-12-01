package ws

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"
)

// kindNames are the kinds of groups 2 and 3 by resource, as a watch event names them.
var kindNames = map[string]string{
	"namespaces": "Namespace", "persistentvolumes": "PersistentVolume", "storageclasses": "StorageClass",
	"volumeattachments": "VolumeAttachment", "ingressclasses": "IngressClass", "priorityclasses": "PriorityClass",
	"runtimeclasses": "RuntimeClass", "customresourcedefinitions": "CustomResourceDefinition",
	"validatingwebhookconfigurations": "ValidatingWebhookConfiguration", "mutatingwebhookconfigurations": "MutatingWebhookConfiguration",
	"clusterroles": "ClusterRole", "clusterrolebindings": "ClusterRoleBinding", "gatewayclasses": "GatewayClass",
	"deviceclasses": "DeviceClass", "resourceslices": "ResourceSlice",

	"pods": "Pod", "services": "Service", "events": "Event", "persistentvolumeclaims": "PersistentVolumeClaim",
	"configmaps": "ConfigMap", "endpoints": "Endpoints", "serviceaccounts": "ServiceAccount", "limitranges": "LimitRange",
	"resourcequotas": "ResourceQuota", "deployments": "Deployment", "statefulsets": "StatefulSet", "daemonsets": "DaemonSet",
	"replicasets": "ReplicaSet", "jobs": "Job", "cronjobs": "CronJob", "ingresses": "Ingress",
	"networkpolicies": "NetworkPolicy", "endpointslices": "EndpointSlice", "gateways": "Gateway", "httproutes": "HTTPRoute",
	"grpcroutes": "GRPCRoute", "referencegrants": "ReferenceGrant", "backendtlspolicies": "BackendTLSPolicy",
	"roles": "Role", "rolebindings": "RoleBinding", "horizontalpodautoscalers": "HorizontalPodAutoscaler",
	"verticalpodautoscalers": "VerticalPodAutoscaler", "resourceclaims": "ResourceClaim",
	"resourceclaimtemplates": "ResourceClaimTemplate", "leases": "Lease", "poddisruptionbudgets": "PodDisruptionBudget",
}

// kindPath is the path a list screen watches name (a kind of group 2, or its alias) on.
func kindPath(name string) string {
	gvr := watchKinds[name]
	if gvr.Group == "" {
		return "/api/v1/" + name
	}
	return "/apis/" + gvr.Group + "/" + gvr.Version + "/" + name
}

func kindAPIVersion(resource string) string {
	for _, gvr := range watchKinds {
		if gvr.Resource == resource {
			return gvr.GroupVersion().String()
		}
	}
	return "v1"
}

// kindObject is an object of resource as the API server's JSON has it.
func kindObject(resource, name, version string) string {
	return fmt.Sprintf(`{"apiVersion":%q,"kind":%q,"metadata":{"name":%q,"uid":"u-%s","resourceVersion":%q,"creationTimestamp":"2026-11-01T00:00:00Z","labels":{"team":"a"},"annotations":{"note":"n"}},"spec":{"a":"b"},"status":{"phase":"Active"}}`,
		kindAPIVersion(resource), kindNames[resource], name, name, version)
}

func kindEvent(typ, resource, name, version string) string {
	return fmt.Sprintf(`{"type":%q,"object":%s}`, typ, kindObject(resource, name, version))
}

func kindBookmark(resource, version string) string {
	return fmt.Sprintf(`{"type":"BOOKMARK","object":{"apiVersion":%q,"kind":%q,"metadata":{"resourceVersion":%q}}}`, kindAPIVersion(resource), kindNames[resource], version)
}

// kindAsk is one request the fake API server took.
type kindAsk struct {
	watch     bool
	resource  string
	namespace string // the namespace its path names, "" for none
	query     string
	user      string
	groups    []string
}

// openWatch is a watch the fake API server keeps open, in the namespace its path named ("" = every namespace).
type openWatch struct {
	ch chan string
	ns string
}

// kindAPI is a fake API server of the cluster's kinds: it counts each kind's lists and watches and keeps what each asked
// and as whom, answers a list with its version, sends each watch the events queued for its kind and then whatever
// send pushes to it, until the watch ends.
type kindAPI struct {
	mu      sync.Mutex
	asks    []kindAsk
	version string
	events  map[string][]string
	refused map[string]int // by resource, for the requests of refuseAs ("" = everyone's)
	refAs   string
	hold    map[string]chan struct{} // a watch of the resource waits for it before it answers
	open    map[string][]openWatch
}

func newKindAPI() *kindAPI {
	return &kindAPI{version: "500", events: map[string][]string{}, refused: map[string]int{}, hold: map[string]chan struct{}{}, open: map[string][]openWatch{}}
}

func (a *kindAPI) serve(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	resource := parts[len(parts)-1]
	ns := ""
	for i := 0; i+1 < len(parts)-1; i++ {
		if parts[i] == "namespaces" {
			ns = parts[i+1]
			break
		}
	}
	watching := r.URL.Query().Get("watch") == "true"
	ask := kindAsk{watch: watching, resource: resource, namespace: ns, query: r.URL.RawQuery, user: r.Header.Get("Impersonate-User"), groups: r.Header.Values("Impersonate-Group")}
	a.mu.Lock()
	a.asks = append(a.asks, ask)
	status := a.refused[resource]
	if a.refAs != "" && ask.user != a.refAs {
		status = 0
	}
	version, hold, events := a.version, a.hold[resource], slices.Clone(a.events[resource])
	a.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	if status != 0 {
		w.WriteHeader(status)
		fmt.Fprintf(w, `{"apiVersion":"v1","kind":"Status","status":"Failure","reason":"Forbidden","code":%d,"message":"%s is forbidden"}`, status, resource)
		return
	}
	apiVersion, kind := kindAPIVersion(resource), kindNames[resource]
	if !watching {
		fmt.Fprintf(w, `{"apiVersion":%q,"kind":"%sList","metadata":{"resourceVersion":%q},"items":[]}`, apiVersion, kind, version)
		return
	}
	if hold != nil {
		select {
		case <-hold:
		case <-r.Context().Done():
			return
		}
	}
	ch := make(chan string, 64)
	a.mu.Lock()
	a.open[resource] = append(a.open[resource], openWatch{ch: ch, ns: ns})
	a.mu.Unlock()
	defer func() {
		a.mu.Lock()
		a.open[resource] = slices.DeleteFunc(a.open[resource], func(o openWatch) bool { return o.ch == ch })
		a.mu.Unlock()
	}()
	for _, e := range events {
		fmt.Fprintln(w, e)
	}
	endInitialEvents(w, r, apiVersion, kind, version)
	w.(http.Flusher).Flush()
	for {
		select {
		case e := <-ch:
			fmt.Fprintln(w, e)
			w.(http.Flusher).Flush()
		case <-r.Context().Done():
			return
		}
	}
}

// set changes the fake under its lock.
func (a *kindAPI) set(change func(a *kindAPI)) {
	a.mu.Lock()
	defer a.mu.Unlock()
	change(a)
}

// send pushes e to every open watch of resource.
func (a *kindAPI) send(resource, e string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, o := range a.open[resource] {
		o.ch <- e
	}
}

// sendIn pushes e, an event of an object of namespace ns, to the open watches of resource the API server would send it
// to: those of ns and those of every namespace.
func (a *kindAPI) sendIn(resource, ns, e string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, o := range a.open[resource] {
		if o.ns == "" || o.ns == ns {
			o.ch <- e
		}
	}
}

// sendTo pushes e to the open watches of resource in namespace ns alone, whatever its object's namespace.
func (a *kindAPI) sendTo(resource, ns, e string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, o := range a.open[resource] {
		if o.ns == ns {
			o.ch <- e
		}
	}
}

func (a *kindAPI) opened(resource string) int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return len(a.open[resource])
}

// openedIn counts the open watches of resource in namespace ns ("" = of every namespace).
func (a *kindAPI) openedIn(resource, ns string) int {
	a.mu.Lock()
	defer a.mu.Unlock()
	n := 0
	for _, o := range a.open[resource] {
		if o.ns == ns {
			n++
		}
	}
	return n
}

// counted is how many lists and watches of resource came, and as whom (by Impersonate-User).
func (a *kindAPI) counted(resource string) (lists, watches int, as map[string]int) {
	a.mu.Lock()
	defer a.mu.Unlock()
	as = map[string]int{}
	for _, k := range a.asks {
		if k.resource != resource {
			continue
		}
		if k.watch {
			watches++
		} else {
			lists++
		}
		as[k.user]++
	}
	return lists, watches, as
}

func (a *kindAPI) asked(resource string) []kindAsk {
	a.mu.Lock()
	defer a.mu.Unlock()
	var out []kindAsk
	for _, k := range a.asks {
		if k.resource == resource {
			out = append(out, k)
		}
	}
	return out
}

// kindChecks answers every person alike and keeps what was asked.
type kindChecks struct {
	mu      sync.Mutex
	allowed bool
	until   time.Time
	asked   []string
}

func (c *kindChecks) SharedReadAnswer(ctx context.Context, group, resource, namespace string, fresh bool) (bool, time.Time, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.asked = append(c.asked, group+"/"+resource+":"+namespace)
	if namespace != "" {
		return false, time.Time{}, fmt.Errorf("asked in namespace %q", namespace)
	}
	return c.allowed, c.until, nil
}

func (c *kindChecks) askedNow() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return slices.Clone(c.asked)
}

// kindUpstream is the Service's kubeast:cache config: cfg, or err.
type kindUpstream struct {
	cfg   *rest.Config
	err   error
	asked atomic.Int32
}

func (u *kindUpstream) SharedWatchConfig(context.Context) (*rest.Config, error) {
	u.asked.Add(1)
	return u.cfg, u.err
}

// nsFeeds is fakeFeeds as a feed of the namespaces.
type nsFeeds struct{ *fakeFeeds }

func (n nsFeeds) FollowNamespaces(ctx context.Context, h sharedwatch.Handler) (sharedwatch.Following, bool) {
	return n.FollowNodes(ctx, h)
}

var cacheGroups = []string{auth.GroupAuthenticated, auth.GroupViewer}

type kindRig struct {
	m      *Multiplexer
	api    *kindAPI
	up     *kindUpstream
	checks *kindChecks
	off    *offSource
	sync   *sharedwatch.Sync
	clock  atomic.Int64
}

var clusterKindsOn = sharedwatch.Limits{Enabled: true, Nodes: true, ClusterScoped: true}

// newKindRig is a multiplexer on a fake API server whose lists of the cluster's kinds share a hub each, watching as
// kubeast:cache (limits nil: no sharing, as the default install).
func newKindRig(t *testing.T, limits *sharedwatch.Limits) *kindRig {
	t.Helper()
	r := &kindRig{api: newKindAPI(), off: &offSource{}}
	server := httptest.NewServer(http.HandlerFunc(r.api.serve))
	t.Cleanup(server.Close)
	person := &rest.Config{Host: server.URL, QPS: -1}
	d, err := dynamic.NewForConfig(person)
	if err != nil {
		t.Fatal(err)
	}
	r.m = NewMultiplexer(configClients{fakeClients{d}, person})
	r.m.sharedCount = newSharedMetrics()
	r.clock.Store(time.Date(2026, 11, 27, 21, 0, 0, 0, time.UTC).UnixNano())
	r.m.sharedNow = r.now
	r.checks = &kindChecks{allowed: true, until: r.now().Add(time.Minute)}
	r.up = &kindUpstream{cfg: &rest.Config{Host: server.URL, QPS: -1, Impersonate: rest.ImpersonationConfig{UserName: "kubeast:cache", Groups: cacheGroups}}}
	if limits != nil {
		r.sync = sharedwatch.NewSync(r.off, *limits, nil)
		r.sync.Read(context.Background())
		noNodes := &fakeFeeds{}
		noNodes.none.Store(true)
		r.m.Shared = &Shared{Feeds: noNodes, Upstream: r.up, Checks: r.checks, Switch: r.sync}
	}
	// Before the server closes, which waits for the watches it serves: a hub outlives the sockets of its lists.
	t.Cleanup(func() {
		r.m.hubMu.Lock()
		hubs := slices.Collect(maps.Values(r.m.hubs))
		r.m.hubMu.Unlock()
		for _, h := range hubs {
			h.end(handoverSwitchOff)
		}
	})
	return r
}

func (r *kindRig) now() time.Time { return time.Unix(0, r.clock.Load()) }

func (r *kindRig) advance(d time.Duration) { r.clock.Add(int64(d)) }

func (r *kindRig) hub(t *testing.T, resource string) *sharedHub {
	t.Helper()
	r.m.hubMu.Lock()
	defer r.m.hubMu.Unlock()
	for k, h := range r.m.hubs {
		if k.gvr.Resource == resource {
			return h
		}
	}
	t.Fatalf("no hub of %s", resource)
	return nil
}

func (r *kindRig) onHubs(resource string) int { return r.m.sharedCountsByKind()[resource][1] }

// kindList opens a tab's socket with a live list of name.
func kindList(t *testing.T, m *Multiplexer, name string) *websocket.Conn {
	t.Helper()
	conn := socketTo(t, m, everyCluster)
	request(t, conn, "REQUEST", "c1", kindPath(name), "watch=1")
	return conn
}

// TestSharedClusterKindListsOpenOneWatchPerKind measures what the sharing is for, kind by kind: ten people each with a
// live list of every kind of group 2 (the alias pvs too) are a watch at the API server per list with the sharing off,
// and one watch per kind with it on (a list of one item to learn the version it starts from); with the overview's feed
// of the namespaces, the namespaces take none.
func TestSharedClusterKindListsOpenOneWatchPerKind(t *testing.T) {
	const people = 10
	names := watchKindGroups[watchGroupClusterScoped]
	type measure struct{ lists, watches, hubs, onHubs int }
	modes := []string{"off", "on", "on, namespaces feed"}
	got := map[string]map[string]measure{}
	listsOf := map[string]int{}
	for _, name := range names {
		listsOf[watchKinds[name].Resource] += people
	}
	for _, mode := range modes {
		var r *kindRig
		if mode == "off" {
			r = newKindRig(t, nil)
		} else {
			on := clusterKindsOn
			r = newKindRig(t, &on)
		}
		var feeds *fakeFeeds
		if mode == "on, namespaces feed" {
			feeds = &fakeFeeds{}
			r.m.Shared.Namespaces = nsFeeds{feeds}
		}
		for range people {
			conn := socketTo(t, r.m, everyCluster)
			for _, name := range names {
				request(t, conn, "REQUEST", "c1", kindPath(name), "watch=1")
			}
		}
		waitForSubscriptions(t, r.m, people*len(names))
		for resource, lists := range listsOf {
			want := func() bool { _, w, _ := r.api.counted(resource); return w == lists }
			switch {
			case mode == "off":
			case resource == "namespaces" && feeds != nil:
				want = func() bool { return r.onHubs(resource) == lists }
			default:
				want = func() bool { return r.onHubs(resource) == lists && r.api.opened(resource) == 1 }
			}
			waitShared(t, mode+" "+resource, want)
		}
		time.Sleep(50 * time.Millisecond) // a late watch would show up here
		got[mode] = map[string]measure{}
		counts := r.m.sharedCountsByKind()
		for resource := range listsOf {
			l, w, _ := r.api.counted(resource)
			got[mode][resource] = measure{lists: l, watches: w, hubs: counts[resource][0], onHubs: counts[resource][1]}
		}
		if feeds != nil && feeds.follows.Load() != 1 {
			t.Fatalf("namespace feeds followed %d times, want once", feeds.follows.Load())
		}
	}
	resources := slices.Sorted(maps.Keys(listsOf))
	var out strings.Builder
	out.WriteString("group\tresource\tlists\toff_api_watches\ton_api_watches\ton_api_lists_of_one\ton_hubs\ton_lists_on_hubs\ton_ns_feed_api_watches\n")
	total := map[string]int{}
	for _, resource := range resources {
		off, on, feed := got["off"][resource], got["on"][resource], got["on, namespaces feed"][resource]
		fmt.Fprintf(&out, "clusterScoped\t%s\t%d\t%d\t%d\t%d\t%d\t%d\t%d\n", resource, listsOf[resource], off.watches, on.watches, on.lists, on.hubs, on.onHubs, feed.watches)
		total["lists"] += listsOf[resource]
		total["off"] += off.watches
		total["on"] += on.watches
		total["feed"] += feed.watches
		wantFeed := 1
		if resource == "namespaces" {
			wantFeed = 0
		}
		if off.watches != listsOf[resource] || on.watches != 1 || on.lists != 1 || on.hubs != 1 || on.onHubs != listsOf[resource] || feed.watches != wantFeed {
			t.Errorf("%s: off %+v on %+v namespaces feed %+v (lists %d)", resource, off, on, feed, listsOf[resource])
		}
	}
	fmt.Fprintf(&out, "clusterScoped\tall %d kinds\t%d\t%d\t%d\t-\t-\t-\t%d\n", len(resources), total["lists"], total["off"], total["on"], total["feed"])
	t.Logf("API server watches of the cluster's kinds, %d people with a list of each:\n%s", people, out.String())
	if path := os.Getenv("SHARED_KINDS_COUNT_OUT"); path != "" {
		if err := os.WriteFile(path, []byte(out.String()), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// TestAClusterKindHubWatchesAsKubeastCacheOnly: every request of a hub goes out as kubeast:cache, the config the
// Service gives; a config with no identity of its own, none at all, or an error opens no hub and each list watches as
// its person.
func TestAClusterKindHubWatchesAsKubeastCacheOnly(t *testing.T) {
	r := newKindRig(t, &clusterKindsOn)
	for range 3 {
		kindList(t, r.m, "storageclasses")
	}
	waitShared(t, "three lists on the hub", func() bool { return r.onHubs("storageclasses") == 3 && r.api.opened("storageclasses") == 1 })
	asks := r.api.asked("storageclasses")
	if len(asks) != 2 || asks[0].watch || !asks[1].watch {
		t.Fatalf("hub's requests %+v, want a list then a watch", asks)
	}
	for _, a := range asks {
		if a.user != "kubeast:cache" || !slices.Equal(a.groups, cacheGroups) {
			t.Fatalf("a hub request went as %q %v, want kubeast:cache %v", a.user, a.groups, cacheGroups)
		}
	}
	if got := r.checks.askedNow(); len(got) != 3 || got[0] != "storage.k8s.io/storageclasses:" {
		t.Fatalf("asked %v, want each person once for storage.k8s.io/storageclasses across the cluster", got)
	}

	for name, setup := range map[string]func(r *kindRig){
		"a config with no identity": func(r *kindRig) { r.up.cfg = &rest.Config{Host: r.up.cfg.Host, QPS: -1} },
		"no config":                 func(r *kindRig) { r.up.cfg = nil },
		"an error":                  func(r *kindRig) { r.up.err = errors.New("requests do not go out as the person") },
		"no upstream":               func(r *kindRig) { r.m.Shared.Upstream = nil },
	} {
		t.Run(name, func(t *testing.T) {
			r := newKindRig(t, &clusterKindsOn)
			setup(r)
			for range 2 {
				kindList(t, r.m, "clusterroles")
			}
			waitShared(t, "a watch per list", func() bool { _, w, _ := r.api.counted("clusterroles"); return w == 2 })
			time.Sleep(20 * time.Millisecond)
			if _, _, as := r.api.counted("clusterroles"); as["kubeast:cache"] != 0 {
				t.Fatalf("requests as kubeast:cache: %d", as["kubeast:cache"])
			}
			if hubs, _ := r.m.sharedCounts(); hubs != 0 {
				t.Fatalf("hubs = %d", hubs)
			}
		})
	}
}

// TestAClusterKindHubStartsFromTheClustersVersionAndSendsTheJoinsResyncOnceOn: the hub's watch goes on from the
// version a list of one item gives, with bookmarks and no objects to open with; a list joining before the API server
// answered the watch gets its RESYNC once it did, one joining after at once, and each event reaches every list once.
func TestAClusterKindHubStartsFromTheClustersVersionAndSendsTheJoinsResyncOnceOn(t *testing.T) {
	r := newKindRig(t, &clusterKindsOn)
	hold := make(chan struct{})
	r.api.set(func(a *kindAPI) { a.hold["clusterroles"] = hold })
	a := kindList(t, r.m, "clusterroles")
	waitShared(t, "the hub's watch waiting", func() bool { _, w, _ := r.api.counted("clusterroles"); return w == 1 })
	waitShared(t, "the list on the hub", func() bool { return r.onHubs("clusterroles") == 1 })
	time.Sleep(30 * time.Millisecond)
	if n := valueOf(t, r.m.sharedCount, "kubeast_ws_shared_resyncs_total", "reason", resyncJoin); n != 0 {
		t.Fatalf("RESYNCs sent before the watch was on: %v", n)
	}
	close(hold)
	if f := nextFrame(t, a); f.Type != "RESYNC" {
		t.Fatalf("first frame %s, want the join's RESYNC once the watch is on", f.Type)
	}
	asks := r.api.asked("clusterroles")
	if !strings.Contains(asks[0].query, "limit=1") {
		t.Fatalf("list asked %q, want one item", asks[0].query)
	}
	q := asks[1].query
	if !strings.Contains(q, "resourceVersion=500") || !strings.Contains(q, "allowWatchBookmarks=true") || strings.Contains(q, "sendInitialEvents") {
		t.Fatalf("watch asked %q, want from 500 with bookmarks and no objects to open with", q)
	}
	b := kindList(t, r.m, "clusterroles")
	if f := nextFrame(t, b); f.Type != "RESYNC" {
		t.Fatalf("a list joining a watch on: first frame %s", f.Type)
	}
	r.api.send("clusterroles", kindEvent("MODIFIED", "clusterroles", "view", "501"))
	for i, c := range []*websocket.Conn{a, b} {
		if f := nextFrame(t, c); f.Type != "DATA" || f.Data.Type != "MODIFIED" || f.Data.Object["name"] != "view" || f.Path != kindPath("clusterroles") {
			t.Fatalf("list %d: frame %+v", i, f)
		}
	}
	if _, w, _ := r.api.counted("clusterroles"); w != 1 {
		t.Fatalf("watches = %d, want the hub's one", w)
	}
	if n := valueOf(t, r.m.sharedCount, "kubeast_ws_shared_upstream_events_total", "resource", "clusterroles"); n != 1 {
		t.Fatalf("upstream events = %v, want 1 however many lists read it", n)
	}
	if n := valueOf(t, r.m.sharedCount, "kubeast_ws_shared_sent_total", "resource", "clusterroles"); n != 2 {
		t.Fatalf("sent = %v, want 2", n)
	}
}

// TestAnExpiredHubWatchOpensAgainFromNowAndSpreadsEveryResync: a 410 opens the hub's watch again from the cluster's
// version at that moment, and every list on it reads its list again once — spread, not all at once.
func TestAnExpiredHubWatchOpensAgainFromNowAndSpreadsEveryResync(t *testing.T) {
	r := newKindRig(t, &clusterKindsOn)
	r.m.sharedSpread = 400 * time.Millisecond
	const lists = 8
	conns := make([]*websocket.Conn, lists)
	for i := range conns {
		conns[i] = kindList(t, r.m, "storageclasses")
		if f := nextFrame(t, conns[i]); f.Type != "RESYNC" {
			t.Fatalf("list %d: first frame %s", i, f.Type)
		}
	}
	r.api.send("storageclasses", kindEvent("MODIFIED", "storageclasses", "gp3", "501"))
	for i, c := range conns {
		if f := nextFrame(t, c); f.Type != "DATA" {
			t.Fatalf("list %d: frame %s", i, f.Type)
		}
	}
	r.api.set(func(a *kindAPI) { a.version = "600" })
	r.api.send("storageclasses", expiredEvent)
	at := make([]time.Time, lists)
	var wg sync.WaitGroup
	for i, c := range conns {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var f frame
			if err := c.ReadJSON(&f); err != nil || f.Type != "RESYNC" {
				t.Errorf("list %d after the 410: %s %v, want a RESYNC", i, f.Type, err)
				return
			}
			at[i] = time.Now()
		}()
	}
	wg.Wait()
	if t.Failed() {
		return
	}
	slices.SortFunc(at, func(a, b time.Time) int { return a.Compare(b) })
	if spread := at[lists-1].Sub(at[0]); spread < 100*time.Millisecond {
		t.Fatalf("the RESYNCs came within %v of each other, want them spread", spread)
	}
	lists2, watches, _ := r.api.counted("storageclasses")
	if lists2 != 2 || watches != 2 || !strings.Contains(r.api.asked("storageclasses")[3].query, "resourceVersion=600") {
		t.Fatalf("lists %d watches %d, last %+v: want the watch opened again from 600", lists2, watches, r.api.asked("storageclasses"))
	}
	if n := valueOf(t, r.m.sharedCount, "kubeast_ws_shared_resyncs_total", "reason", resyncExpired); n != lists {
		t.Fatalf("expired RESYNCs = %v, want %d", n, lists)
	}
	r.api.send("storageclasses", kindEvent("MODIFIED", "storageclasses", "gp3", "601"))
	for i, c := range conns {
		if f := nextFrame(t, c); f.Type != "DATA" || f.Data.Object["name"] != "gp3" {
			t.Fatalf("list %d after the new watch: %+v", i, f)
		}
	}
}

// hubGoroutines counts the goroutines of hubs running now: their own watches, any other goroutine of a hub's own (none
// but a spread of RESYNCs), and the replicas' sweeps of their hubs (a multiplexer whose hub sits on a fake feed of
// another test keeps one until the test process ends).
func hubGoroutines() (watches, ofAHub, sweeps int) {
	buf := make([]byte, 1<<22)
	stacks := string(buf[:runtime.Stack(buf, true)])
	watches = strings.Count(stacks, "(*sharedHub).follow(")
	ofAHub = strings.Count(stacks, "created by github.com/junginho0901/kubeast/services/k8s-service-go/internal/ws.(*sharedHub)") - watches
	return watches, ofAHub, strings.Count(stacks, "(*Multiplexer).sweepHubs(")
}

func (r *kindRig) sweeping() bool {
	r.m.hubMu.Lock()
	defer r.m.hubMu.Unlock()
	return r.m.sweeping
}

// TestTheLastListLeavingStopsTheHubsWatchAndNoGoroutineStays: hubs hold no goroutine of their own but their watches,
// and the replica sweeps them all with one; a hub left with nobody stops after its linger, ends its watch at the API
// server, and the sweep ends with the replica's last hub.
func TestTheLastListLeavingStopsTheHubsWatchAndNoGoroutineStays(t *testing.T) {
	// the hubs of the tests before have ended with them
	waitShared(t, "no hub's own watch running", func() bool { w, _, _ := hubGoroutines(); return w == 0 })
	_, _, sweeps := hubGoroutines()
	r := newKindRig(t, &clusterKindsOn)
	kinds := []string{"priorityclasses", "runtimeclasses", "storageclasses", "clusterroles", "ingressclasses"}
	conns := map[string]*websocket.Conn{}
	for _, name := range kinds {
		conns[name] = kindList(t, r.m, name)
		if f := nextFrame(t, conns[name]); f.Type != "RESYNC" {
			t.Fatalf("%s: first frame %s", name, f.Type)
		}
	}
	w, own, s := hubGoroutines()
	if w != len(kinds) || own != 0 || s > sweeps+1 || !r.sweeping() {
		t.Fatalf("hub goroutines: watches %d, others of a hub %d, sweeps %d (before %d): want a watch per hub, nothing else of a hub, and one sweep for the replica", w, own, s, sweeps)
	}
	for _, name := range kinds {
		request(t, conns[name], "CLOSE", "c1", kindPath(name), "watch=1")
	}
	waitShared(t, "the lists off the hubs", func() bool { _, n := r.m.sharedCounts(); return n == 0 })
	h := r.hub(t, "priorityclasses")
	h.sweep()
	if hubs, _ := r.m.sharedCounts(); hubs != len(kinds) || r.api.opened("priorityclasses") != 1 {
		t.Fatal("the hub stopped before its linger")
	}
	r.advance(sharedLinger)
	for _, name := range kinds {
		r.hub(t, name).sweep()
	}
	waitShared(t, "the hubs' watches ended at the API server", func() bool { return r.api.opened("priorityclasses")+r.api.opened("clusterroles") == 0 })
	waitShared(t, "no watch of a hub", func() bool { w, _, _ := hubGoroutines(); return w == 0 })
	r.m.KickSharedHubs()
	waitShared(t, "the replica's sweep ended", func() bool { return !r.sweeping() })
	if hubs, _ := r.m.sharedCounts(); hubs != 0 {
		t.Fatalf("hubs = %d", hubs)
	}
	if _, w, _ := r.api.counted("priorityclasses"); w != 1 {
		t.Fatalf("watches = %d, want the one the hub kept", w)
	}
}

// TestAKindKubeastCacheMayNotWatchIsLeftToEachPersonForAWhile: a kind the cluster refuses kubeast:cache sends its lists
// to watches of their own, and no hub of it is tried again for sharedRefusedFor; the other kinds' hubs go on.
func TestAKindKubeastCacheMayNotWatchIsLeftToEachPersonForAWhile(t *testing.T) {
	r := newKindRig(t, &clusterKindsOn)
	r.checks.mu.Lock()
	r.checks.until = r.now().Add(time.Hour) // the persons' answers outlast the wait
	r.checks.mu.Unlock()
	r.api.set(func(a *kindAPI) { a.refused["storageclasses"], a.refAs = http.StatusForbidden, "kubeast:cache" })
	kindList(t, r.m, "storageclasses")
	waitShared(t, "the list's own watch", func() bool { _, w, _ := r.api.counted("storageclasses"); return w == 1 })
	if l, _, as := r.api.counted("storageclasses"); l != 1 || as["kubeast:cache"] != 1 || as[""] != 1 {
		t.Fatalf("lists %d, by identity %v: want the hub's refused list and the person's own watch", l, as)
	}
	waitShared(t, "the handover counted", func() bool {
		return valueOf(t, r.m.sharedCount, "kubeast_ws_shared_handovers_total", "reason", handoverUpstream, "from", "no_version") == 1
	})
	kindList(t, r.m, "clusterroles")
	waitShared(t, "the cluster roles' hub", func() bool { return r.onHubs("clusterroles") == 1 && r.api.opened("clusterroles") == 1 })

	r.advance(sharedRefusedFor - time.Second)
	kindList(t, r.m, "storageclasses")
	waitShared(t, "the second list's own watch", func() bool { _, w, _ := r.api.counted("storageclasses"); return w == 2 })
	if l, _, _ := r.api.counted("storageclasses"); l != 1 {
		t.Fatalf("lists = %d, want no hub tried within the wait", l)
	}
	r.advance(time.Second)
	kindList(t, r.m, "storageclasses")
	waitShared(t, "a hub tried again", func() bool { l, _, _ := r.api.counted("storageclasses"); return l == 2 })
	waitShared(t, "the third list's own watch", func() bool { _, w, _ := r.api.counted("storageclasses"); return w == 3 })
}

// TestAClusterKindEventIsTheBytesOfTheListsOwnWatch: for every kind of group 2 and the alias pvs, the DATA a hub sends
// is the DATA the list's own watch sends for the same object, envelope and row.
func TestAClusterKindEventIsTheBytesOfTheListsOwnWatch(t *testing.T) {
	own := newKindRig(t, nil)
	shared := newKindRig(t, &clusterKindsOn)
	for _, name := range watchKindGroups[watchGroupClusterScoped] {
		resource := watchKinds[name].Resource
		own.api.set(func(a *kindAPI) { a.events[resource] = []string{kindEvent("ADDED", resource, "o-"+resource, "101")} })
	}
	for _, name := range watchKindGroups[watchGroupClusterScoped] {
		resource := watchKinds[name].Resource
		ownConn := kindList(t, own.m, name)
		var ownRaw json.RawMessage
		if err := ownConn.ReadJSON(&ownRaw); err != nil {
			t.Fatal(err)
		}
		conn := kindList(t, shared.m, name)
		if f := nextFrame(t, conn); f.Type != "RESYNC" {
			t.Fatalf("%s: first frame %s", name, f.Type)
		}
		waitShared(t, name+"'s hub on", func() bool { return shared.api.opened(resource) == 1 })
		shared.api.send(resource, kindEvent("ADDED", resource, "o-"+resource, "101"))
		var sharedRaw json.RawMessage
		if err := conn.ReadJSON(&sharedRaw); err != nil {
			t.Fatal(err)
		}
		if string(sharedRaw) != string(ownRaw) {
			t.Errorf("%s: shared frame\n%s\nown watch's frame\n%s", name, sharedRaw, ownRaw)
		}
		_ = conn.Close()
		_ = ownConn.Close()
		// the next name's list of the same kind (pvs after persistentvolumes) reads the frame of its own event alone
		waitShared(t, name+" off the hub", func() bool { return shared.onHubs(resource) == 0 })
	}
}

func TestOnlyAClusterKindsOwnPathWithWatchAloneIsShared(t *testing.T) {
	cases := map[[2]string]bool{
		{"/apis/storage.k8s.io/v1/storageclasses", "watch=1"}:                       true,
		{"/apis/storage.k8s.io/v1beta1/storageclasses", "watch=1"}:                  true,
		{"/api/v1/persistentvolumes", "watch=1"}:                                    true,
		{"/api/v1/pvs", "watch=1"}:                                                  true,
		{"/api/v1/namespaces", "watch=1"}:                                           true,
		{"/apis/apiextensions.k8s.io/v1/customresourcedefinitions", "watch=1"}:      true,
		{"/apis/rbac.authorization.k8s.io/v1/clusterrolebindings", "watch=1"}:       true,
		{"/apis/storage.k8s.io/v1/storageclasses", "watch=1&labelSelector=a%3Db"}:   false,
		{"/apis/storage.k8s.io/v1/storageclasses", "watch=1&fieldSelector=x%3Dy"}:   false,
		{"/apis/storage.k8s.io/v1/storageclasses", "watch=1&notify=1"}:              false,
		{"/apis/storage.k8s.io/v1/storageclasses", "watch=true"}:                    false,
		{"/apis/storage.k8s.io/v1/storageclasses", ""}:                              false,
		{"/apis/storage.k8s.io/v1/storageclasses/", "watch=1"}:                      false,
		{"/api/v1/storageclasses", "watch=1"}:                                       true,
		{"/api/v1/volumeattachments", "watch=1"}:                                    true,
		{"/api/v1/ingressclasses", "watch=1"}:                                       true,
		{"/api/v1/gatewayclasses", "watch=1"}:                                       true,
		{"/api/v1/resourceslices", "watch=1"}:                                       true,
		{"/api/v1/deviceclasses", "watch=1"}:                                        true,
		{"/apis/storage.k8s.io/v1/clusterroles", "watch=1"}:                         false,
		{"/apis/apps/v1/storageclasses", "watch=1"}:                                 false,
		{"/apis/storage.k8s.io/v1/namespaces/a/storageclasses", "watch=1"}:          false,
		{"/api/v1/namespaces/a/pods", "watch=1"}:                                    false,
		{"/api/v1/pods", "watch=1"}:                                                 false,
		{"/api/v1/secrets", "watch=1"}:                                              false,
		{"/api/v1/nodes", "watch=1"}:                                                false,
		{"/apis/example.com/v1/widgets", "watch=1"}:                                 false,
		{"/apis/example.com/v1/storageclasses", "watch=1"}:                          false,
		{"/apis/rbac.authorization.k8s.io/v1/namespaces/a/rolebindings", "watch=1"}: false,
		{"/apis/rbac.authorization.k8s.io/v1/roles", "watch=1"}:                     false,
		{"/apis//v1/storageclasses", "watch=1"}:                                     false,
		{"//api/v1/pvs", "watch=1"}:                                                 false,
	}
	// a long path of the group too
	if _, ok := sharesClusterKind(RequestMessage{Path: "/apis/admissionregistration.k8s.io/v1/validatingwebhookconfigurations", Query: "watch=1"}); !ok {
		t.Error("the validating webhook configurations' path is not shared")
	}
	for k, want := range cases {
		gvr, got := sharesClusterKind(RequestMessage{Path: k[0], Query: k[1]})
		if got != want {
			t.Errorf("%s?%s shared = %v, want %v", k[0], k[1], got, want)
		}
		if got && sharedwatch.Kinds[gvr.Resource] != sharedwatch.GroupClusterScoped {
			t.Errorf("%s: %v is no kind of the cluster group", k[0], gvr)
		}
	}
	if gvr, _ := sharesClusterKind(RequestMessage{Path: "/api/v1/pvs", Query: "watch=1"}); gvr.Resource != "persistentvolumes" {
		t.Errorf("pvs reads %v, want the PersistentVolumes it names", gvr)
	}
	// the core path names the kind of its last part with that kind's own group, as a list's own watch reads it
	if gvr, _ := sharesClusterKind(RequestMessage{Path: "/api/v1/storageclasses", Query: "watch=1"}); gvr != watchKinds["storageclasses"] {
		t.Errorf("/api/v1/storageclasses reads %v, want %v", gvr, watchKinds["storageclasses"])
	}
}

// TestTheClusterGroupFollowsItsSwitchKindByKind: a kind the chart excludes keeps a watch per list; a kind turned off
// while the server runs hands its lists over from their cursors and leaves the other kinds shared; the group turned off
// hands over every kind of it.
func TestTheClusterGroupFollowsItsSwitchKindByKind(t *testing.T) {
	limits := clusterKindsOn
	limits.ExcludeKinds = []string{"storageclasses"}
	r := newKindRig(t, &limits)
	kindList(t, r.m, "storageclasses")
	waitShared(t, "the excluded kind's own watch", func() bool { _, w, _ := r.api.counted("storageclasses"); return w == 1 })
	cr := kindList(t, r.m, "clusterroles")
	pc := kindList(t, r.m, "priorityclasses")
	for _, c := range []*websocket.Conn{cr, pc} {
		if f := nextFrame(t, c); f.Type != "RESYNC" {
			t.Fatalf("first frame %s", f.Type)
		}
	}
	waitShared(t, "both hubs on", func() bool { return r.api.opened("clusterroles") == 1 && r.api.opened("priorityclasses") == 1 })
	r.api.send("clusterroles", kindEvent("MODIFIED", "clusterroles", "view", "510"))
	if f := nextFrame(t, cr); f.Type != "DATA" {
		t.Fatalf("frame %s", f.Type)
	}
	r.api.set(func(a *kindAPI) {
		a.events["clusterroles"] = []string{kindEvent("MODIFIED", "clusterroles", "view", "511")}
	})
	r.off.set(2, sharedwatch.Off{Kinds: []string{"clusterroles"}})
	r.sync.Read(context.Background())
	r.hub(t, "clusterroles").sweep()
	r.hub(t, "priorityclasses").sweep()
	waitShared(t, "the cluster roles' list on its own watch", func() bool { _, w, _ := r.api.counted("clusterroles"); return w == 2 })
	if q := r.api.asked("clusterroles")[2].query; !strings.Contains(q, "resourceVersion=510") || strings.Contains(q, "sendInitialEvents") {
		t.Fatalf("own watch asked %q, want from 510 with no watch list", q)
	}
	if f := nextFrame(t, cr); f.Type != "DATA" || f.Data.Type != "MODIFIED" {
		t.Fatalf("after the handover: %s %s, want its own watch's next event and no RESYNC", f.Type, f.Data.Type)
	}
	if r.onHubs("priorityclasses") != 1 {
		t.Fatal("turning one kind off handed another over")
	}
	r.off.set(3, sharedwatch.Off{Groups: []string{sharedwatch.GroupClusterScoped}})
	r.sync.Read(context.Background())
	r.hub(t, "priorityclasses").sweep()
	waitShared(t, "the priority classes' list on its own watch", func() bool { _, w, _ := r.api.counted("priorityclasses"); return w == 2 })
}

// TestNamespaceListsFollowTheOverviewsFeedWhenThereIsOne: the namespace lists read the overview's namespaces with no
// watch of their own, from the version the feed last told.
func TestNamespaceListsFollowTheOverviewsFeedWhenThereIsOne(t *testing.T) {
	r := newKindRig(t, &clusterKindsOn)
	feeds := &fakeFeeds{}
	r.m.Shared.Namespaces = nsFeeds{feeds}
	conns := []*websocket.Conn{kindList(t, r.m, "namespaces"), kindList(t, r.m, "namespaces"), kindList(t, r.m, "namespaces")}
	for _, c := range conns {
		if f := nextFrame(t, c); f.Type != "RESYNC" {
			t.Fatalf("first frame %s", f.Type)
		}
	}
	ns := &unstructured.Unstructured{}
	if err := json.Unmarshal([]byte(kindObject("namespaces", "team-a", "301")), &ns.Object); err != nil {
		t.Fatal(err)
	}
	feeds.send(sharedwatch.Event{Type: watch.Added, Object: ns})
	for i, c := range conns {
		if f := nextFrame(t, c); f.Type != "DATA" || f.Data.Object["name"] != "team-a" || f.Data.Object["status"] != "Active" {
			t.Fatalf("list %d: %+v", i, f)
		}
	}
	if l, w, _ := r.api.counted("namespaces"); l != 0 || w != 0 || feeds.follows.Load() != 1 {
		t.Fatalf("lists %d watches %d follows %d, want the feed alone", l, w, feeds.follows.Load())
	}
	r.off.set(4, sharedwatch.Off{Kinds: []string{"namespaces"}})
	r.sync.Read(context.Background())
	r.hub(t, "namespaces").sweep()
	waitShared(t, "a watch per list", func() bool { _, w, _ := r.api.counted("namespaces"); return w == 3 })
	for _, a := range r.api.asked("namespaces") {
		if !strings.Contains(a.query, "resourceVersion=301") || a.user != "" {
			t.Fatalf("own watch asked %q as %q, want from 301 as the person", a.query, a.user)
		}
	}
}

// TestABookmarkMovesTheCursorOfAListThatHasEveryEvent: a quiet kind's lists go on from the hub's last bookmark.
func TestABookmarkMovesTheCursorOfAListThatHasEveryEvent(t *testing.T) {
	r := newKindRig(t, &clusterKindsOn)
	conn := kindList(t, r.m, "runtimeclasses")
	if f := nextFrame(t, conn); f.Type != "RESYNC" {
		t.Fatalf("first frame %s", f.Type)
	}
	waitShared(t, "the hub on", func() bool { return r.api.opened("runtimeclasses") == 1 })
	r.api.send("runtimeclasses", kindBookmark("runtimeclasses", "700"))
	h := r.hub(t, "runtimeclasses")
	waitShared(t, "the bookmark taken", func() bool { h.mu.Lock(); defer h.mu.Unlock(); return h.last == "700" })
	r.off.set(5, sharedwatch.Off{All: true})
	r.sync.Read(context.Background())
	h.sweep()
	waitShared(t, "the list's own watch", func() bool { _, w, _ := r.api.counted("runtimeclasses"); return w == 2 })
	if q := r.api.asked("runtimeclasses")[2].query; !strings.Contains(q, "resourceVersion=700") {
		t.Fatalf("own watch asked %q, want from the bookmark's 700", q)
	}
}

// TestTheSwitchKindsAreTheSharedGroupsOfTheKindTable ties sharedwatch.Kinds, which the off list and the chart's
// excludeKinds are checked by, to groups 2 and 3 of watchKindGroups, each kind with its group.
func TestTheSwitchKindsAreTheSharedGroupsOfTheKindTable(t *testing.T) {
	want := map[string]string{}
	for group, switchGroup := range map[watchKindGroup]string{watchGroupClusterScoped: sharedwatch.GroupClusterScoped, watchGroupNamespaced: sharedwatch.GroupNamespaced} {
		for _, name := range watchKindGroups[group] {
			want[watchKinds[name].Resource] = switchGroup
		}
	}
	if !maps.Equal(sharedwatch.Kinds, want) {
		t.Fatalf("sharedwatch.Kinds\n%v\ngroups 2 and 3 of watchKindGroups\n%v", sharedwatch.Kinds, want)
	}
}

// TestTheChartsKindListIsTheSwitchKinds ties the kinds checks/shared-watch.yaml takes in excludeKinds to sharedwatch.Kinds.
func TestTheChartsKindListIsTheSwitchKinds(t *testing.T) {
	raw, err := os.ReadFile("../../../../helm/kubeast/templates/checks/shared-watch.yaml")
	if err != nil {
		t.Fatal(err)
	}
	line := regexp.MustCompile(`\$kinds := list ([^}]*)}}`).FindSubmatch(raw)
	if line == nil {
		t.Fatal("no $kinds := list in the chart's check")
	}
	var chart []string
	for _, m := range regexp.MustCompile(`"([^"]+)"`).FindAllSubmatch(line[1], -1) {
		chart = append(chart, string(m[1]))
	}
	sort.Strings(chart)
	if want := slices.Sorted(maps.Keys(sharedwatch.Kinds)); !slices.Equal(chart, want) {
		t.Fatalf("the chart takes\n%v\nthe switch knows\n%v", chart, want)
	}
}

// TestAClusterKindListsRowsNameItsKind: the rows of a list of the cluster's kinds name that kind, on the alias's path
// too, and a hub's row queue holds nothing while no row waits.
func TestAClusterKindListsRowsNameItsKind(t *testing.T) {
	r := newKindRig(t, &clusterKindsOn)
	rows := &rowRecorder{}
	r.m.Shared.Audit = rows
	conn := kindList(t, r.m, "pvs")
	if f := nextFrame(t, conn); f.Type != "RESYNC" {
		t.Fatalf("first frame %s", f.Type)
	}
	h := r.hub(t, "persistentvolumes")
	h.rows.mu.Lock()
	held := cap(h.rows.rows)
	h.rows.mu.Unlock()
	if n, running := h.rows.waiting(); held != 0 || n != 0 || running {
		t.Fatalf("an idle replica's queue holds room for %d rows, %d waiting, writer on %v", held, n, running)
	}
	r.off.set(6, sharedwatch.Off{Kinds: []string{"persistentvolumes"}})
	r.sync.Read(context.Background())
	h.sweep()
	waitShared(t, "the handover's row", func() bool { return len(rows.actions()) == 2 })
	for i, want := range []string{actionShareJoin, actionShareHandover} {
		rec := rows.row(i)
		a := after(t, rec)
		if rec.Action != want || rec.TargetID != "persistentvolumes" || a["kind"] != "persistentvolumes" || a["path"] != "/api/v1/pvs" {
			t.Fatalf("row %d: %s %s after %v", i, rec.Action, rec.TargetID, a)
		}
	}
	waitShared(t, "the queue empty and its writer ended", func() bool { n, running := h.rows.waiting(); return n == 0 && !running })
	if other := kindList(t, r.m, "storageclasses"); nextFrame(t, other).Type != "RESYNC" || r.hub(t, "storageclasses").rows != h.rows {
		t.Fatal("two hubs of one replica have queues of their own")
	}
}
