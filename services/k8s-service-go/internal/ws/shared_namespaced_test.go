package ws

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/protectedns"
	"github.com/prometheus/client_golang/prometheus"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/watch"
)

var namespacedOn = sharedwatch.Limits{Enabled: true, Nodes: true, ClusterScoped: true, Namespaced: true}

// nsPath is the path a list screen watches name on in namespace ns ("" = every namespace).
func nsPath(name, ns string) string {
	gvr := watchKinds[name]
	base := "/api/v1"
	if gvr.Group != "" {
		base = "/apis/" + gvr.Group + "/" + gvr.Version
	}
	if ns == "" {
		return base + "/" + name
	}
	return base + "/namespaces/" + ns + "/" + name
}

// nsObject is an object of resource in namespace ns as the API server's JSON has it, with what some rows read: a pod's
// containers and status, a deployment's replicas and template, a ConfigMap's values, a Service's ports.
func nsObject(resource, ns, name, version string) string {
	meta := fmt.Sprintf(`"metadata":{"name":%q,"namespace":%q,"uid":"u-%s-%s","resourceVersion":%q,"creationTimestamp":"2026-11-01T00:00:00Z","labels":{"team":"a"},"annotations":{"note":"n"}}`,
		name, ns, ns, name, version)
	body := `"spec":{"a":"b"},"status":{"phase":"Active"}`
	switch resource {
	case "pods":
		body = `"spec":{"nodeName":"kwok-node-1","containers":[{"name":"app","image":"nginx:1.27","command":["nginx"],"env":[{"name":"LEVEL","value":"not read by the row"}]}]},"status":{"phase":"Running","podIP":"10.0.0.7","containerStatuses":[{"name":"app","ready":true,"restartCount":2}]}`
	case "deployments":
		body = `"spec":{"replicas":3,"selector":{"matchLabels":{"app":"web"}},"template":{"spec":{"containers":[{"name":"web","image":"web:2"}]}}},"status":{"replicas":3,"readyReplicas":2,"availableReplicas":2,"updatedReplicas":3}`
	case "configmaps":
		body = `"data":{"app.yaml":"level: debug\nreplicas: 3","empty":""},"binaryData":{"blob":"AAEC"}`
	case "services":
		body = `"spec":{"type":"ClusterIP","clusterIP":"10.96.0.10","ports":[{"port":80,"targetPort":8080,"protocol":"TCP"}]}`
	}
	return fmt.Sprintf(`{"apiVersion":%q,"kind":%q,%s,%s}`, kindAPIVersion(resource), kindNames[resource], meta, body)
}

func nsEvent(typ, resource, ns, name, version string) string {
	return fmt.Sprintf(`{"type":%q,"object":%s}`, typ, nsObject(resource, ns, name, version))
}

// nsChecks answers by namespace and keeps what was asked: refused or failing in the namespaces named ("" = every
// namespace), allowed until until elsewhere.
type nsChecks struct {
	mu     sync.Mutex
	refuse map[string]bool
	fail   map[string]bool
	until  time.Time
	asked  []string
}

func (c *nsChecks) SharedReadAnswer(ctx context.Context, group, resource, namespace string, fresh bool) (bool, time.Time, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	ask := group + "/" + resource + ":" + namespace
	if fresh {
		ask += " fresh"
	}
	c.asked = append(c.asked, ask)
	switch {
	case c.fail[namespace]:
		return false, time.Time{}, fmt.Errorf("no answer in %q", namespace)
	case c.refuse[namespace]:
		return false, time.Time{}, nil
	}
	return true, c.until, nil
}

func (c *nsChecks) askedNow() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return slices.Clone(c.asked)
}

type nsRig struct {
	*kindRig
	nsc *nsChecks
}

// newNSRig is newKindRig whose persons are answered by namespace (limits nil: no sharing).
func newNSRig(t *testing.T, limits *sharedwatch.Limits) *nsRig {
	t.Helper()
	r := &nsRig{kindRig: newKindRig(t, limits), nsc: &nsChecks{refuse: map[string]bool{}, fail: map[string]bool{}}}
	r.nsc.until = r.now().Add(time.Minute)
	if limits != nil {
		r.m.Shared.Checks = r.nsc
	}
	return r
}

func (r *nsRig) hubIn(t *testing.T, resource, ns string) *sharedHub {
	t.Helper()
	r.m.hubMu.Lock()
	defer r.m.hubMu.Unlock()
	for k, h := range r.m.hubs {
		if k.gvr.Resource == resource && k.namespace == ns {
			return h
		}
	}
	t.Fatalf("no hub of %s in %q", resource, ns)
	return nil
}

// onHubIn is how many lists are on the hub of resource in ns.
func (r *nsRig) onHubIn(resource, ns string) int {
	r.m.hubMu.Lock()
	var h *sharedHub
	for k, hub := range r.m.hubs {
		if k.gvr.Resource == resource && k.namespace == ns {
			h = hub
		}
	}
	r.m.hubMu.Unlock()
	if h == nil {
		return 0
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.subs)
}

// countedIn is how many lists and watches of resource in namespace ns came, by identity.
func (a *kindAPI) countedIn(resource, ns string) (lists, watches int, as map[string]int) {
	a.mu.Lock()
	defer a.mu.Unlock()
	as = map[string]int{}
	for _, k := range a.asks {
		if k.resource != resource || k.namespace != ns {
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

// nsList opens a tab's socket with a live list of name in ns.
func nsList(t *testing.T, m *Multiplexer, name, ns string) *websocket.Conn {
	t.Helper()
	conn := socketTo(t, m, everyCluster)
	request(t, conn, "REQUEST", "c1", nsPath(name, ns), "watch=1")
	return conn
}

func firstResync(t *testing.T, conns ...*websocket.Conn) {
	t.Helper()
	for i, c := range conns {
		if f := nextFrame(t, c); f.Type != "RESYNC" {
			t.Fatalf("list %d: first frame %s, want the join's RESYNC", i, f.Type)
		}
	}
}

func waitLong(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(60 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// TestSharedNamespacedListsOpenOneWatchPerKindAndNamespace measures what the sharing is for, kind by kind and namespace
// by namespace: people each with a live list of every namespaced kind (the alias pvcs too) in team-a, in team-b and in
// every namespace are a watch at the API server per list with the sharing off, and with it on one watch per kind and
// namespace, in that namespace, as kubeast:cache (a list of one item to learn the version it starts from).
func TestSharedNamespacedListsOpenOneWatchPerKindAndNamespace(t *testing.T) {
	const people = 5
	names := watchKindGroups[watchGroupNamespaced]
	namespaces := []string{"team-a", "team-b", ""}
	type place struct{ resource, ns string }
	type measure struct{ watches, kubeast, hubs, onHubs int }
	listsOf := map[place]int{}
	for _, name := range names {
		for _, ns := range namespaces {
			listsOf[place{watchKinds[name].Resource, ns}] += people
		}
	}
	got := map[string]map[place]measure{}
	for _, mode := range []string{"off", "on"} {
		var r *nsRig
		if mode == "off" {
			r = newNSRig(t, nil)
		} else {
			on := namespacedOn
			r = newNSRig(t, &on)
		}
		for range people {
			for _, ns := range namespaces {
				conn := socketTo(t, r.m, everyCluster)
				for _, name := range names {
					request(t, conn, "REQUEST", "c1", nsPath(name, ns), "watch=1")
				}
			}
		}
		waitForSubscriptions(t, r.m, people*len(names)*len(namespaces))
		for p, lists := range listsOf {
			want := func() bool { _, w, _ := r.api.countedIn(p.resource, p.ns); return w == lists }
			if mode == "on" {
				want = func() bool { return r.onHubIn(p.resource, p.ns) == lists && r.api.openedIn(p.resource, p.ns) == 1 }
			}
			waitLong(t, mode+" "+p.resource+" in "+p.ns, want)
		}
		time.Sleep(50 * time.Millisecond) // a late watch would show up here
		got[mode] = map[place]measure{}
		for p := range listsOf {
			_, w, as := r.api.countedIn(p.resource, p.ns)
			hubs := 0
			r.m.hubMu.Lock()
			for k := range r.m.hubs {
				if k.gvr.Resource == p.resource && k.namespace == p.ns {
					hubs++
				}
			}
			r.m.hubMu.Unlock()
			got[mode][p] = measure{watches: w, kubeast: as["kubeast:cache"], hubs: hubs, onHubs: r.onHubIn(p.resource, p.ns)}
		}
	}
	places := slices.SortedFunc(maps.Keys(listsOf), func(a, b place) int {
		return strings.Compare(a.resource+"|"+a.ns, b.resource+"|"+b.ns)
	})
	var out strings.Builder
	out.WriteString("group\tresource\tnamespace\tlists\toff_api_watches\ton_api_watches\ton_hubs\ton_lists_on_hubs\n")
	total := map[string]int{}
	for _, p := range places {
		off, on := got["off"][p], got["on"][p]
		ns := p.ns
		if ns == "" {
			ns = "(every)"
		}
		fmt.Fprintf(&out, "namespaced\t%s\t%s\t%d\t%d\t%d\t%d\t%d\n", p.resource, ns, listsOf[p], off.watches, on.watches, on.hubs, on.onHubs)
		total["lists"] += listsOf[p]
		total["off"] += off.watches
		total["on"] += on.watches
		if off.watches != listsOf[p] || off.kubeast != 0 || on.watches != 1 || on.kubeast != 2 || on.hubs != 1 || on.onHubs != listsOf[p] {
			t.Errorf("%s in %q: off %+v on %+v (lists %d)", p.resource, p.ns, off, on, listsOf[p])
		}
	}
	fmt.Fprintf(&out, "namespaced\tall %d kinds\t%d namespaces\t%d\t%d\t%d\t-\t-\n", len(places)/len(namespaces), len(namespaces), total["lists"], total["off"], total["on"])
	t.Logf("API server watches of the namespaced kinds, %d people with a list of each in each namespace:\n%s", people, out.String())
	if path := os.Getenv("SHARED_NS_KINDS_COUNT_OUT"); path != "" {
		if err := os.WriteFile(path, []byte(out.String()), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// TestANamespacedHubWatchesItsNamespaceAsKubeastCacheAndAsksTheListsNamespace: a list of team-a reads the hub of
// team-a, whose list and watch go out in team-a as kubeast:cache; a list of every namespace reads the hub across the
// cluster; each person is asked for the namespace the list names; an event reaches the lists it is of.
func TestANamespacedHubWatchesItsNamespaceAsKubeastCacheAndAsksTheListsNamespace(t *testing.T) {
	r := newNSRig(t, &namespacedOn)
	a := nsList(t, r.m, "deployments", "team-a")
	all := nsList(t, r.m, "deployments", "")
	firstResync(t, a, all)
	waitShared(t, "both hubs on", func() bool {
		return r.api.openedIn("deployments", "team-a") == 1 && r.api.openedIn("deployments", "") == 1
	})
	for _, ns := range []string{"team-a", ""} {
		lists, watches, as := r.api.countedIn("deployments", ns)
		if lists != 1 || watches != 1 || as["kubeast:cache"] != 2 {
			t.Fatalf("in %q: lists %d watches %d by identity %v, want the hub's list and watch as kubeast:cache", ns, lists, watches, as)
		}
	}
	for _, k := range r.api.asked("deployments") {
		if k.user != "kubeast:cache" || !slices.Equal(k.groups, cacheGroups) {
			t.Fatalf("a hub request went as %q %v", k.user, k.groups)
		}
		if !k.watch && !strings.Contains(k.query, "limit=1") {
			t.Fatalf("list asked %q, want one item", k.query)
		}
	}
	if got := r.nsc.askedNow(); !slices.Equal(slices.Sorted(slices.Values(got)), []string{"apps/deployments:", "apps/deployments:team-a"}) {
		t.Fatalf("asked %v, want each person once for the namespace their list names", got)
	}
	r.api.sendIn("deployments", "team-a", nsEvent("MODIFIED", "deployments", "team-a", "web", "501"))
	for i, c := range []*websocket.Conn{a, all} {
		if f := nextFrame(t, c); f.Type != "DATA" || f.Data.Object["namespace"] != "team-a" || f.Data.Object["name"] != "web" {
			t.Fatalf("list %d: %+v", i, f)
		}
	}
	r.api.sendIn("deployments", "team-b", nsEvent("MODIFIED", "deployments", "team-b", "api", "502"))
	r.api.sendIn("deployments", "team-a", nsEvent("MODIFIED", "deployments", "team-a", "web", "503"))
	if f := nextFrame(t, all); f.Data.Object["namespace"] != "team-b" {
		t.Fatalf("every namespace's list: %+v, want team-b's event", f)
	}
	if f := nextFrame(t, a); f.Data.Object["namespace"] != "team-a" || f.Data.Object["name"] != "web" {
		t.Fatalf("team-a's list: %+v, want team-a's next event and nothing of team-b", f)
	}
}

// TestANamespacesListIsAskedForItsNamespaceAndUsesNoOtherAnswer: an answer of one namespace, or of every namespace, is
// never another's: a refusal or a failure where the list is keeps that list on a watch of its own as the person, and the
// lists of the other places share.
func TestANamespacesListIsAskedForItsNamespaceAndUsesNoOtherAnswer(t *testing.T) {
	for name, c := range map[string]struct {
		refuse, fail []string // namespaces, "" = every namespace
		own          string   // the place whose list keeps its own watch
	}{
		"refused in team-a":         {refuse: []string{"team-a"}, own: "team-a"},
		"refused across namespaces": {refuse: []string{""}, own: ""},
		"no answer in team-b":       {fail: []string{"team-b"}, own: "team-b"},
	} {
		t.Run(name, func(t *testing.T) {
			r := newNSRig(t, &namespacedOn)
			for _, ns := range c.refuse {
				r.nsc.refuse[ns] = true
			}
			for _, ns := range c.fail {
				r.nsc.fail[ns] = true
			}
			for _, ns := range []string{"team-a", "team-b", ""} {
				nsList(t, r.m, "services", ns)
			}
			for _, ns := range []string{"team-a", "team-b", ""} {
				if ns == c.own {
					waitShared(t, "the person's own watch in "+ns, func() bool { _, _, as := r.api.countedIn("services", ns); return as[""] == 1 })
					if r.onHubIn("services", ns) != 0 {
						t.Fatalf("the list of %q is on a hub", ns)
					}
					continue
				}
				waitShared(t, "the hub of "+ns, func() bool { return r.onHubIn("services", ns) == 1 })
				if _, _, as := r.api.countedIn("services", ns); as[""] != 0 {
					t.Fatalf("the list of %q watched as its person too", ns)
				}
			}
		})
	}
}

// TestANamespacedHubSendsNothingOfAnotherNamespaceOrOfNone: an object of another namespace than the hub's, or of none,
// reaches no list and is counted; the hub of every namespace drops an object of none.
func TestANamespacedHubSendsNothingOfAnotherNamespaceOrOfNone(t *testing.T) {
	r := newNSRig(t, &namespacedOn)
	a := nsList(t, r.m, "configmaps", "team-a")
	firstResync(t, a)
	waitShared(t, "the hub of team-a on", func() bool { return r.api.openedIn("configmaps", "team-a") == 1 })
	r.api.sendTo("configmaps", "team-a", nsEvent("ADDED", "configmaps", "team-b", "theirs", "501"))
	r.api.sendTo("configmaps", "team-a", kindEvent("ADDED", "configmaps", "nobodys", "502"))
	r.api.sendTo("configmaps", "team-a", nsEvent("ADDED", "configmaps", "team-a", "ours", "503"))
	if f := nextFrame(t, a); f.Type != "DATA" || f.Data.Object["name"] != "ours" {
		t.Fatalf("frame %+v, want team-a's object and nothing before it", f)
	}
	if n := valueOf(t, r.m.sharedCount, "kubeast_ws_shared_misrouted_total", "resource", "configmaps"); n != 2 {
		t.Fatalf("misrouted = %v, want 2", n)
	}
	all := nsList(t, r.m, "configmaps", "")
	firstResync(t, all)
	waitShared(t, "the hub of every namespace on", func() bool { return r.api.openedIn("configmaps", "") == 1 })
	r.api.sendTo("configmaps", "", kindEvent("ADDED", "configmaps", "nobodys", "504"))
	r.api.sendTo("configmaps", "", nsEvent("ADDED", "configmaps", "team-b", "theirs", "505"))
	if f := nextFrame(t, all); f.Data.Object["name"] != "theirs" || f.Data.Object["namespace"] != "team-b" {
		t.Fatalf("frame %+v, want team-b's object and nothing of none before it", f)
	}
	if n := valueOf(t, r.m.sharedCount, "kubeast_ws_shared_misrouted_total", "resource", "configmaps"); n != 3 {
		t.Fatalf("misrouted = %v, want 3", n)
	}
}

// guardedClients is configClients that names the guarded namespaces (ProtectedResolver), which the test may change.
type guardedClients struct {
	configClients
	guarded *guardedNames
}

type guardedNames struct {
	mu    sync.Mutex
	rules protectedns.Namespaces
	reads atomic.Int32
}

func (g guardedClients) ProtectedNamespaces(context.Context) protectedns.Namespaces {
	g.guarded.reads.Add(1)
	g.guarded.mu.Lock()
	defer g.guarded.mu.Unlock()
	return g.guarded.rules
}

// TestTheEveryNamespaceHubAsksTheGuardedNamespacesRuleOfEachEvent: every namespaced kind is a read the rule refuses in
// neither guarded namespace today, and the hub of every namespace asks the rule of each event's namespace for each list,
// so a rule that refused a read there would hold the event back; a namespace's hub asks nothing, its REQUEST having
// asked for the namespace. The hub reads the guarded namespaces as it starts and at each sweep, not at each event.
func TestTheEveryNamespaceHubAsksTheGuardedNamespacesRuleOfEachEvent(t *testing.T) {
	rules := protectedns.Namespaces{Install: "kubeast", NodeShell: "kubeast-node-shell"}
	reader := auth.TokenPayload{Perms: auth.PermissionMatrix{"c1": {auth.PermObjectsRead}}}
	for _, name := range watchKindGroups[watchGroupNamespaced] {
		gvr := watchKinds[name]
		if act := protectedns.ActOf(gvr.Group, "watch", gvr.Resource, ""); act != protectedns.ActRead {
			t.Errorf("%s: a watch of it is act %d, not a read", name, act)
		}
		for _, ns := range []string{rules.Install, rules.NodeShell} {
			if err := rules.Refusal(reader, "c1", ns, protectedns.ActRead); err != nil {
				t.Errorf("a read in %s is refused: %v", ns, err)
			}
		}
	}

	r := newNSRig(t, &namespacedOn)
	guarded := &guardedNames{rules: protectedns.Namespaces{Install: "kubeast"}}
	r.m.provider = guardedClients{r.m.provider.(configClients), guarded}
	var asked atomic.Int32
	r.m.sharedRefusal = func(rules protectedns.Namespaces, _ auth.TokenPayload, _, ns string, act protectedns.Act) error {
		asked.Add(1)
		if ns == rules.Install && act == protectedns.ActRead {
			return protectedns.ErrRefused
		}
		return nil
	}
	all := nsList(t, r.m, "pods", "")
	a := nsList(t, r.m, "pods", "team-a")
	firstResync(t, all, a)
	waitShared(t, "both hubs on", func() bool { return r.api.openedIn("pods", "") == 1 && r.api.openedIn("pods", "team-a") == 1 })
	r.api.sendIn("pods", "kubeast", nsEvent("ADDED", "pods", "kubeast", "k8s-service-1", "601"))
	r.api.sendIn("pods", "team-a", nsEvent("ADDED", "pods", "team-a", "web-1", "602"))
	for i, c := range []*websocket.Conn{all, a} {
		if f := nextFrame(t, c); f.Type != "DATA" || f.Data.Object["name"] != "web-1" {
			t.Fatalf("list %d: %+v, want team-a's pod and nothing of the guarded namespace", i, f)
		}
	}
	if n := asked.Load(); n != 2 {
		t.Fatalf("the rule was asked %d times, want once per event for the list of every namespace alone", n)
	}
	if n := valueOf(t, r.m.sharedCount, "kubeast_ws_shared_withheld_total", "reason", withheldProtected); n != 1 {
		t.Fatalf("withheld for the rule = %v, want 1", n)
	}
	// the guarded namespaces were read for the REQUESTs and once by the hub as it started, not for each event
	readsBefore := guarded.reads.Load()
	for i := range 10 {
		r.api.sendIn("pods", "team-a", nsEvent("MODIFIED", "pods", "team-a", "web-1", fmt.Sprint(610+i)))
		if f := nextFrame(t, all); f.Data.Object["name"] != "web-1" {
			t.Fatalf("frame %+v", f)
		}
	}
	// the replica's own sweep may read them once in between
	if d := guarded.reads.Load() - readsBefore; d > 1 {
		t.Fatalf("10 events read the guarded namespaces %d times", d)
	}
	// a change of them reaches the hub at its next sweep
	guarded.mu.Lock()
	guarded.rules = protectedns.Namespaces{Install: "team-a"}
	guarded.mu.Unlock()
	r.hubIn(t, "pods", "").sweep()
	r.api.sendIn("pods", "team-a", nsEvent("MODIFIED", "pods", "team-a", "web-1", "620"))
	r.api.sendIn("pods", "kubeast", nsEvent("MODIFIED", "pods", "kubeast", "k8s-service-1", "621"))
	if f := nextFrame(t, all); f.Data.Object["name"] != "k8s-service-1" {
		t.Fatalf("frame %+v, want the pod of kubeast and nothing of team-a, now the guarded namespace", f)
	}
}

// TestAConfigMapHubDecodesTheKeysAlone: the client a ConfigMap hub watches through reads of data and binaryData the
// keys and leaves every value in the bytes, and with that condition not holding a ConfigMap list keeps its own watch
// while the other kinds share.
func TestAConfigMapHubDecodesTheKeysAlone(t *testing.T) {
	r := newNSRig(t, &namespacedOn)
	c := nsList(t, r.m, "configmaps", "team-a")
	firstResync(t, c)
	waitShared(t, "the hub on", func() bool { return r.api.openedIn("configmaps", "team-a") == 1 })
	dyn, err := r.m.rowClientOf(r.up.cfg, false) // the client the hub watches through
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	w, err := dyn.Resource(watchKinds["configmaps"]).Namespace("team-a").Watch(ctx, metav1.ListOptions{Watch: true, ResourceVersion: "500"})
	if err != nil {
		t.Fatal(err)
	}
	defer w.Stop()
	waitShared(t, "the second watch on", func() bool { return r.api.openedIn("configmaps", "team-a") == 2 })
	r.api.sendIn("configmaps", "team-a", nsEvent("ADDED", "configmaps", "team-a", "app", "701"))
	var e watch.Event
	select {
	case e = <-w.ResultChan():
	case <-time.After(10 * time.Second):
		t.Fatal("no event on the hub's client")
	}
	obj, ok := e.Object.(*unstructured.Unstructured)
	if !ok {
		t.Fatalf("event %v", e)
	}
	data, _ := obj.Object["data"].(map[string]any)
	binary, _ := obj.Object["binaryData"].(map[string]any)
	if len(data) != 2 || data["app.yaml"] != "" || data["empty"] != "" || len(binary) != 1 || binary["blob"] != "" {
		t.Fatalf("decoded data %v binaryData %v, want the keys with every value left out", data, binary)
	}
	if f := nextFrame(t, c); f.Type != "DATA" || f.Data.Object["name"] != "app" {
		t.Fatalf("the hub's frame %+v", f)
	}

	r2 := newNSRig(t, &namespacedOn)
	r2.m.sharedKindHolds = func(resource string) bool { return resource != "configmaps" }
	nsList(t, r2.m, "configmaps", "team-a")
	waitShared(t, "the ConfigMap list's own watch", func() bool { _, _, as := r2.api.countedIn("configmaps", "team-a"); return as[""] == 1 })
	d := nsList(t, r2.m, "deployments", "team-a")
	firstResync(t, d)
	if r2.onHubIn("configmaps", "team-a") != 0 || slices.ContainsFunc(r2.nsc.askedNow(), func(a string) bool { return strings.Contains(a, "configmaps") }) {
		t.Fatal("a ConfigMap list was shared or asked for with its condition not holding")
	}
}

// TestANamespacedKindEventIsTheBytesOfTheListsOwnWatch: for every namespaced kind and the alias pvcs, on a namespace's
// path and on every namespace's, the DATA a hub sends is the DATA the list's own watch sends for the same object,
// envelope and row.
func TestANamespacedKindEventIsTheBytesOfTheListsOwnWatch(t *testing.T) {
	own := newNSRig(t, nil)
	shared := newNSRig(t, &namespacedOn)
	for _, name := range watchKindGroups[watchGroupNamespaced] {
		resource := watchKinds[name].Resource
		own.api.set(func(a *kindAPI) {
			a.events[resource] = []string{nsEvent("ADDED", resource, "team-a", "o-"+resource, "101")}
		})
	}
	for _, name := range watchKindGroups[watchGroupNamespaced] {
		resource := watchKinds[name].Resource
		for _, ns := range []string{"team-a", ""} {
			ownConn := nsList(t, own.m, name, ns)
			var ownRaw json.RawMessage
			if err := ownConn.ReadJSON(&ownRaw); err != nil {
				t.Fatal(err)
			}
			conn := nsList(t, shared.m, name, ns)
			firstResync(t, conn)
			waitShared(t, name+"'s hub on in "+ns, func() bool { return shared.api.openedIn(resource, ns) == 1 })
			shared.api.sendIn(resource, "team-a", nsEvent("ADDED", resource, "team-a", "o-"+resource, "101"))
			var sharedRaw json.RawMessage
			if err := conn.ReadJSON(&sharedRaw); err != nil {
				t.Fatal(err)
			}
			if string(sharedRaw) != string(ownRaw) {
				t.Errorf("%s in %q: shared frame\n%s\nown watch's frame\n%s", name, ns, sharedRaw, ownRaw)
			}
			_ = conn.Close()
			_ = ownConn.Close()
			waitShared(t, name+" off the hub", func() bool { return shared.onHubIn(resource, ns) == 0 })
		}
	}
}

// TestWithTheNamespacedGroupOffItsListsAreAsBefore: with the sharing off, with the namespaced group off while the
// groups before it share, with the kinds excluded, and with the group turned off while the server runs, the namespaced
// lists send the same bytes, ask no person and watch as their persons, a watch each, as an install with no sharing.
func TestWithTheNamespacedGroupOffItsListsAreAsBefore(t *testing.T) {
	type outcome struct {
		frames                 []string
		asks, persons, kubeast int
		hubs                   int
	}
	run := func(t *testing.T, limits *sharedwatch.Limits, off *sharedwatch.Off) outcome {
		r := newNSRig(t, limits)
		if off != nil {
			r.off.set(7, *off)
			r.sync.Read(context.Background())
		}
		r.api.set(func(a *kindAPI) {
			a.events["deployments"] = []string{nsEvent("ADDED", "deployments", "team-a", "web", "101")}
			a.events["pods"] = []string{nsEvent("ADDED", "pods", "team-a", "web-1", "102")}
		})
		conns := []*websocket.Conn{nsList(t, r.m, "deployments", "team-a"), nsList(t, r.m, "deployments", ""), nsList(t, r.m, "pods", "team-a")}
		var o outcome
		read := func(c *websocket.Conn) {
			var raw json.RawMessage
			if err := c.ReadJSON(&raw); err != nil {
				t.Fatal(err)
			}
			o.frames = append(o.frames, string(raw))
		}
		for _, c := range conns {
			read(c)
		}
		waitShared(t, "a watch per list", func() bool {
			_, a, _ := r.api.countedIn("deployments", "team-a")
			_, b, _ := r.api.countedIn("deployments", "")
			_, p, _ := r.api.countedIn("pods", "team-a")
			return a == 1 && b == 1 && p == 1 && r.api.openedIn("deployments", "team-a") == 1 && r.api.openedIn("deployments", "") == 1
		})
		r.api.sendIn("deployments", "team-a", nsEvent("MODIFIED", "deployments", "team-a", "web", "103"))
		read(conns[0])
		read(conns[1])
		o.asks = len(r.nsc.askedNow())
		for _, res := range []string{"deployments", "pods"} {
			_, _, as := r.api.counted(res)
			o.persons += as[""]
			o.kubeast += as["kubeast:cache"]
		}
		o.hubs, _ = r.m.sharedCounts()
		return o
	}
	before := run(t, nil, nil)
	if before.persons != 3 || before.kubeast != 0 || before.asks != 0 || len(before.frames) != 5 {
		t.Fatalf("no sharing: %+v", before)
	}
	groupsBefore := sharedwatch.Limits{Enabled: true, Nodes: true, ClusterScoped: true}
	excluded := namespacedOn
	excluded.ExcludeKinds = []string{"deployments", "pods"}
	for name, c := range map[string]struct {
		limits sharedwatch.Limits
		off    *sharedwatch.Off
	}{
		"the namespaced group off, the groups before it on": {limits: groupsBefore},
		"the kinds excluded in the chart":                   {limits: excluded},
		"the group turned off while the server runs":        {limits: namespacedOn, off: &sharedwatch.Off{Groups: []string{sharedwatch.GroupNamespaced}}},
		"the kinds turned off while the server runs":        {limits: namespacedOn, off: &sharedwatch.Off{Kinds: []string{"deployments", "pods"}}},
	} {
		t.Run(name, func(t *testing.T) {
			got := run(t, &c.limits, c.off)
			if !slices.Equal(got.frames, before.frames) {
				t.Errorf("frames\n%s\nwith no sharing\n%s", strings.Join(got.frames, "\n"), strings.Join(before.frames, "\n"))
			}
			if got.asks != 0 || got.persons != before.persons || got.kubeast != 0 || got.hubs != 0 {
				t.Errorf("asks %d persons' watches %d kubeast:cache requests %d hubs %d, want 0, %d, 0, 0", got.asks, got.persons, got.kubeast, got.hubs, before.persons)
			}
		})
	}
}

// TestTheNamespacedGroupFollowsItsSwitchKindByKind: a kind turned off while the server runs hands its lists of every
// namespace over, each from its own cursor, and leaves the other kinds shared; the group turned off hands over every
// namespaced kind and leaves the cluster's other kinds shared.
func TestTheNamespacedGroupFollowsItsSwitchKindByKind(t *testing.T) {
	r := newNSRig(t, &namespacedOn)
	a := nsList(t, r.m, "deployments", "team-a")
	b := nsList(t, r.m, "deployments", "team-b")
	p := nsList(t, r.m, "pods", "team-a")
	sc := kindList(t, r.m, "storageclasses")
	firstResync(t, a, b, p, sc)
	waitShared(t, "the hubs on", func() bool {
		return r.api.openedIn("deployments", "team-a") == 1 && r.api.openedIn("deployments", "team-b") == 1 && r.api.openedIn("pods", "team-a") == 1
	})
	r.api.sendIn("deployments", "team-a", nsEvent("MODIFIED", "deployments", "team-a", "web", "510"))
	if f := nextFrame(t, a); f.Type != "DATA" {
		t.Fatalf("frame %s", f.Type)
	}
	r.off.set(2, sharedwatch.Off{Kinds: []string{"deployments"}})
	r.sync.Read(context.Background())
	for _, ns := range []string{"team-a", "team-b"} {
		r.hubIn(t, "deployments", ns).sweep()
	}
	r.hubIn(t, "pods", "team-a").sweep()
	for ns, from := range map[string]string{"team-a": "510", "team-b": "500"} {
		waitShared(t, "the deployments list of "+ns+" on its own watch", func() bool { _, _, as := r.api.countedIn("deployments", ns); return as[""] == 1 })
		for _, k := range r.api.asked("deployments") {
			if k.namespace == ns && k.user == "" && (!strings.Contains(k.query, "resourceVersion="+from) || strings.Contains(k.query, "sendInitialEvents")) {
				t.Fatalf("own watch of %s asked %q, want from %s with no watch list", ns, k.query, from)
			}
		}
	}
	if r.onHubIn("pods", "team-a") != 1 {
		t.Fatal("turning one kind off handed another over")
	}
	r.off.set(3, sharedwatch.Off{Groups: []string{sharedwatch.GroupNamespaced}})
	r.sync.Read(context.Background())
	r.hubIn(t, "pods", "team-a").sweep()
	r.hub(t, "storageclasses").sweep()
	waitShared(t, "the pods list on its own watch", func() bool { _, _, as := r.api.countedIn("pods", "team-a"); return as[""] == 1 })
	if r.onHubs("storageclasses") != 1 {
		t.Fatal("turning the namespaced group off handed a kind of the cluster over")
	}
}

// TestARefusalInOneNamespaceCutsThatListAlone: asked again before the answers end, a person refused in team-a has the
// list of team-a cut and handed to a watch of its own, while the list of team-b goes on reading its hub.
func TestARefusalInOneNamespaceCutsThatListAlone(t *testing.T) {
	r := newNSRig(t, &namespacedOn)
	a := nsList(t, r.m, "deployments", "team-a")
	b := nsList(t, r.m, "deployments", "team-b")
	firstResync(t, a, b)
	waitShared(t, "the hubs on", func() bool {
		return r.api.openedIn("deployments", "team-a") == 1 && r.api.openedIn("deployments", "team-b") == 1
	})
	r.advance(45 * time.Second)
	r.nsc.mu.Lock()
	r.nsc.refuse["team-a"] = true
	r.nsc.until = r.now().Add(time.Minute)
	r.nsc.mu.Unlock()
	r.hubIn(t, "deployments", "team-a").sweep()
	r.hubIn(t, "deployments", "team-b").sweep()
	waitShared(t, "team-a's list on its own watch", func() bool { _, _, as := r.api.countedIn("deployments", "team-a"); return as[""] == 1 })
	if r.onHubIn("deployments", "team-b") != 1 {
		t.Fatal("team-b's list left its hub")
	}
	r.api.sendIn("deployments", "team-b", nsEvent("MODIFIED", "deployments", "team-b", "api", "520"))
	if f := nextFrame(t, b); f.Type != "DATA" || f.Data.Object["name"] != "api" {
		t.Fatalf("team-b's list: %+v", f)
	}
	fresh := 0
	for _, a := range r.nsc.askedNow() {
		if strings.HasSuffix(a, " fresh") {
			fresh++
			if !strings.HasPrefix(a, "apps/deployments:team-") {
				t.Fatalf("asked again %q", a)
			}
		}
	}
	// the replica's own sweep may have asked again too
	if fresh < 2 || valueOf(t, r.m.sharedCount, "kubeast_ws_shared_handovers_total", "reason", handoverRefused, "from", "version") != 1 {
		t.Fatalf("asked again %d times, refusals handed over %v", fresh, valueOf(t, r.m.sharedCount, "kubeast_ws_shared_handovers_total", "reason", handoverRefused, "from", "version"))
	}
}

func TestOnlyANamespacedKindsOwnPathWithWatchAloneIsShared(t *testing.T) {
	cases := map[[2]string]string{ // what it shares, resource and namespace; "" = not shared
		{"/api/v1/namespaces/team-a/pods", "watch=1"}:                                           "pods team-a",
		{"/api/v1/pods", "watch=1"}:                                                             "pods ",
		{"/api/v1/namespaces/team-a/pvcs", "watch=1"}:                                           "persistentvolumeclaims team-a",
		{"/api/v1/pvcs", "watch=1"}:                                                             "persistentvolumeclaims ",
		{"/apis/apps/v1/namespaces/team-a/deployments", "watch=1"}:                              "deployments team-a",
		{"/apis/apps/v1beta2/namespaces/team-a/deployments", "watch=1"}:                         "deployments team-a",
		{"/apis/apps/v1/deployments", "watch=1"}:                                                "deployments ",
		{"/apis/gateway.networking.k8s.io/v1/namespaces/a/httproutes", "watch=1"}:               "httproutes a",
		{"/api/v1/namespaces/team-a/configmaps", "watch=1"}:                                     "configmaps team-a",
		{"/api/v1/namespaces/team-a/events", "watch=1"}:                                         "events team-a",
		{"/api/v1/namespaces/team-a/pods", "watch=1&labelSelector=app%3Dweb"}:                   "",
		{"/api/v1/namespaces/team-a/pods", "watch=1&fieldSelector=spec.nodeName%3Dn1"}:          "",
		{"/api/v1/namespaces/team-a/events", "watch=1&fieldSelector=involvedObject.name%3Dweb"}: "",
		{"/api/v1/namespaces/team-a/pods", "watch=1&notify=1"}:                                  "",
		{"/api/v1/namespaces/team-a/pods", "watch=true"}:                                        "",
		{"/api/v1/namespaces/team-a/pods/", "watch=1"}:                                          "",
		{"/api/v1/namespaces/team-a/pods/web-1", "watch=1"}:                                     "",
		{"/api/v1/namespaces//pods", "watch=1"}:                                                 "",
		{"/api/v1/namespaces/Team-A/pods", "watch=1"}:                                           "",
		{"/api/v1/namespaces/team.a/pods", "watch=1"}:                                           "",
		{"/api/v1/namespaces/" + strings.Repeat("a", 64) + "/pods", "watch=1"}:                  "",
		{"/api/v1/namespaces/team-a/secrets", "watch=1"}:                                        "",
		{"/api/v1/secrets", "watch=1"}:                                                          "",
		{"/api/v1/namespaces/team-a/nodes", "watch=1"}:                                          "",
		{"/api/v1/namespaces/team-a/storageclasses", "watch=1"}:                                 "",
		{"/api/v1/deployments", "watch=1"}:                                                      "deployments ",
		{"/api/v1/namespaces/team-a/daemonsets", "watch=1"}:                                     "daemonsets team-a",
		{"/api/v1/namespaces/team-a/httproutes", "watch=1"}:                                     "httproutes team-a",
		{"/api/v1/namespaces/team-a/backendtlspolicies", "watch=1"}:                             "backendtlspolicies team-a",
		{"/api/v1/endpointslices", "watch=1"}:                                                   "endpointslices ",
		{"/apis/batch/v1/namespaces/team-a/deployments", "watch=1"}:                             "",
		{"/apis/apps/v1/namespaces/team-a/jobs", "watch=1"}:                                     "",
		{"/apis/apps/v1/namespaces/team-a/pods", "watch=1"}:                                     "",
		{"/apis/example.com/v1/namespaces/team-a/widgets", "watch=1"}:                           "",
		{"/apis/example.com/v1/namespaces/team-a/pods", "watch=1"}:                              "",
		{"/apis//v1/namespaces/team-a/deployments", "watch=1"}:                                  "",
		{"//api/v1/namespaces/team-a/pods", "watch=1"}:                                          "",
		{"/api/v1/namespaces/team-a/x/pods", "watch=1"}:                                         "",
		{"/api/v1/namespaces", "watch=1"}:                                                       "",
	}
	for k, want := range cases {
		gvr, ns, ok := sharesNamespacedKind(RequestMessage{Path: k[0], Query: k[1]})
		got := ""
		if ok {
			got = gvr.Resource + " " + ns
			if sharedwatch.Kinds[gvr.Resource] != sharedwatch.GroupNamespaced {
				t.Errorf("%s: %v is no kind of the namespaced group", k[0], gvr)
			}
		}
		if got != want {
			t.Errorf("%s?%s shares %q, want %q", k[0], k[1], got, want)
		}
	}
	// a path of a kind of the cluster and of the nodes is the other groups', never this one's
	for _, path := range []string{"/api/v1/nodes", "/api/v1/namespaces", "/apis/storage.k8s.io/v1/storageclasses"} {
		if k, ok := sharedKindOf(RequestMessage{Path: path, Query: "watch=1"}, kindConditionHolds); !ok || k.group == sharedwatch.GroupNamespaced || k.namespace != "" {
			t.Errorf("%s: %+v %v", path, k, ok)
		}
	}
	if _, ok := sharedKindOf(RequestMessage{Path: "/api/v1/namespaces/a/configmaps", Query: "watch=1"}, func(string) bool { return false }); ok {
		t.Error("a ConfigMap list shares with its condition not holding")
	}
}

// TestAListedNamespaceEventLeavesNoPlaceToGoOnFrom: a namespace the overview informer read again through a whole list
// (after its watch could not go on, a 410) is told as listed, so a namespace list handed over after it opens from no
// version with a RESYNC, as a node list does.
func TestAListedNamespaceEventLeavesNoPlaceToGoOnFrom(t *testing.T) {
	r := newKindRig(t, &clusterKindsOn)
	feeds := &fakeFeeds{}
	r.m.Shared.Namespaces = nsFeeds{feeds}
	conn := kindList(t, r.m, "namespaces")
	firstResync(t, conn)
	object := func(version string) *unstructured.Unstructured {
		ns := &unstructured.Unstructured{}
		if err := json.Unmarshal([]byte(kindObject("namespaces", "team-a", version)), &ns.Object); err != nil {
			t.Fatal(err)
		}
		return ns
	}
	feeds.send(sharedwatch.Event{Type: watch.Modified, Object: object("301")})
	feeds.send(sharedwatch.Event{Type: watch.Modified, Object: object("350"), Listed: true})
	for range 2 {
		if f := nextFrame(t, conn); f.Type != "DATA" {
			t.Fatalf("frame %s", f.Type)
		}
	}
	r.off.set(8, sharedwatch.Off{Kinds: []string{"namespaces"}})
	r.sync.Read(context.Background())
	r.hub(t, "namespaces").sweep()
	waitShared(t, "the list's own watch", func() bool { _, w, _ := r.api.counted("namespaces"); return w == 1 })
	if q := r.api.asked("namespaces")[0].query; strings.Contains(q, "resourceVersion=3") {
		t.Fatalf("own watch asked %q, want one from no version", q)
	}
	if f := nextFrame(t, conn); f.Type != "RESYNC" {
		t.Fatalf("frame %s, want the RESYNC of a watch from no version", f.Type)
	}
	if n := valueOf(t, r.m.sharedCount, "kubeast_ws_shared_handovers_total", "reason", handoverSwitchOff, "from", "no_version"); n != 1 {
		t.Fatalf("handovers from no version = %v", n)
	}
}

// kwokPod is a pod as KWOK's fixtures make them, in namespace ns.
func kwokPod(ns string, i int) *unstructured.Unstructured {
	return &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "v1", "kind": "Pod",
		"metadata": map[string]any{
			"name": fmt.Sprintf("load-%06d-7d9f8b6c5-x%04d", i, i%10000), "namespace": ns, "uid": fmt.Sprintf("u-%d", i),
			"resourceVersion": fmt.Sprint(1000 + i), "creationTimestamp": "2026-11-14T00:00:00Z",
			"labels":          map[string]any{"app": fmt.Sprintf("load-%03d", i%500), "pod-template-hash": "7d9f8b6c5"},
			"ownerReferences": []any{map[string]any{"apiVersion": "apps/v1", "kind": "ReplicaSet", "name": fmt.Sprintf("load-%06d-7d9f8b6c5", i), "uid": "rs", "controller": true}},
		},
		"spec": map[string]any{
			"nodeName":   fmt.Sprintf("kwok-node-%04d", i%1000),
			"containers": []any{map[string]any{"name": "app", "image": "fake:1", "resources": map[string]any{"requests": map[string]any{"cpu": "10m", "memory": "16Mi"}}}},
		},
		"status": map[string]any{
			"phase": "Running", "podIP": fmt.Sprintf("10.%d.%d.%d", i/65536%256, i/256%256, i%256),
			"conditions":        []any{map[string]any{"type": "Ready", "status": "True"}},
			"containerStatuses": []any{map[string]any{"name": "app", "ready": true, "restartCount": 0, "state": map[string]any{"running": map[string]any{"startedAt": "2026-11-14T00:00:01Z"}}}},
		},
	}}
}

func heapAfterGC() uint64 {
	var ms runtime.MemStats
	for range 3 {
		runtime.GC()
	}
	runtime.ReadMemStats(&ms)
	return ms.HeapAlloc
}

// settledHeap is the heap after collections once it stops moving (two readings 100 ms apart within 32 KiB, 5 s at
// most): what the tests before let go of on goroutines of their own (servers, sockets) is gone by then, so it is not
// counted against what is measured next.
func settledHeap() uint64 {
	last := heapAfterGC()
	for range 50 {
		time.Sleep(100 * time.Millisecond)
		now := heapAfterGC()
		if d := int64(now) - int64(last); d > -32<<10 && d < 32<<10 {
			return now
		}
		last = now
	}
	return last
}

// TestNamespacedHubsKeepNoObject: pod hubs of 500 namespaces with 1 000 lists on them are told 50 000 pod events, as
// the load test's KWOK cluster makes them; after the events, what the heap holds grows with the hubs and the lists
// alone (a fixed 2 MiB and 1 KiB a list), not with the events. A hub that kept each event's row would hold some 25 MiB
// more.
func TestNamespacedHubsKeepNoObject(t *testing.T) {
	if testing.Short() {
		t.Skip("50 000 pod events")
	}
	const namespaces, perNamespace, events = 500, 2, 50_000
	m := NewMultiplexer(nil)
	m.sharedCount = newSharedMetrics()
	m.sharedNow = func() time.Time { return time.Date(2026, 11, 27, 0, 0, 0, 0, time.UTC) }
	until := m.sharedNow().Add(time.Hour)
	before := settledHeap()
	hubs := make([]*sharedHub, namespaces)
	done := make(chan struct{})
	var drained sync.WaitGroup
	var frames atomic.Int64
	for i := range hubs {
		ns := fmt.Sprintf("load-ns-%03d", i)
		h := &sharedHub{m: m, key: hubKey{cluster: "c1", gvr: watchKinds["pods"], namespace: ns}, group: sharedwatch.GroupNamespaced, on: true,
			subs: map[*sharedSub]struct{}{}, done: make(chan struct{})}
		for range perNamespace {
			ch := make(chan *ResponseMessage, 16)
			s := &sharedSub{ctx: context.Background(), req: RequestMessage{ClusterID: "c1", Path: nsPath("pods", ns), Query: "watch=1"}, sendCh: ch, until: until}
			h.subs[s] = struct{}{}
			drained.Add(1)
			go func() {
				defer drained.Done()
				for {
					select {
					case <-ch:
						frames.Add(1)
					case <-done:
						return
					}
				}
			}()
		}
		hubs[i] = h
	}
	withLists := settledHeap()
	for i := range events {
		ns := i % namespaces
		hubs[ns].event(sharedwatch.Event{Type: watch.Modified, Object: kwokPod(fmt.Sprintf("load-ns-%03d", ns), i)})
	}
	waitLong(t, "every frame read", func() bool { return frames.Load() == events*perNamespace })
	after := settledHeap()
	close(done)
	drained.Wait()
	lists := namespaces * perNamespace
	grown, byEvents := int64(after)-int64(before), int64(after)-int64(withLists)
	limit := int64(2<<20 + lists*1024)
	t.Logf("heap: %d B before, %d B with %d hubs and %d lists (+%d), %d B after %d events (+%d by the events); limit %d B",
		before, withLists, namespaces, lists, int64(withLists)-int64(before), after, events, byEvents, limit)
	if grown > limit {
		t.Errorf("the heap grew %d B, past %d B (2 MiB and 1 KiB a list)", grown, limit)
	}
	if byEvents > 512<<10 {
		t.Errorf("the events left %d B on the heap, want what the hubs and lists hold alone", byEvents)
	}
	if n := valueOf(t, m.sharedCount, "kubeast_ws_shared_sent_total", "resource", "pods"); n != events*perNamespace {
		t.Fatalf("sent %v, want %d", n, events*perNamespace)
	}
	runtime.KeepAlive(hubs)
}

// TestTheSharedGaugesNameTheScopeAndTheRowsTheNamespace: the hubs and the lists on them are counted by resource and
// scope — cluster for a watch across the cluster, namespace for one in a namespace, with no namespace named — and the
// audit rows of a namespace's list name its namespace, those of a list of every namespace none.
func TestTheSharedGaugesNameTheScopeAndTheRowsTheNamespace(t *testing.T) {
	r := newNSRig(t, &namespacedOn)
	rows := &rowRecorder{}
	r.m.Shared.Audit = rows
	a := nsList(t, r.m, "deployments", "team-a")
	b := nsList(t, r.m, "deployments", "team-b")
	all := nsList(t, r.m, "deployments", "")
	sc := kindList(t, r.m, "storageclasses")
	firstResync(t, a, b, all, sc)
	reg := prometheus.NewRegistry()
	reg.MustRegister(SharedCollectors(r.m)...)
	families, err := reg.Gather()
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]float64{}
	series := map[string]int{}
	for _, f := range families {
		name := f.GetName()
		if name != "kubeast_ws_shared_hubs" && name != "kubeast_ws_shared_subscribers" {
			continue
		}
		for _, m := range f.GetMetric() {
			labels := map[string]string{}
			for _, lp := range m.GetLabel() {
				labels[lp.GetName()] = lp.GetValue()
				if strings.HasPrefix(lp.GetValue(), "team-") {
					t.Errorf("%s names a namespace: %v", name, m.GetLabel())
				}
			}
			series[name]++
			got[name+" "+labels["resource"]+" "+labels["scope"]] = m.GetGauge().GetValue()
		}
	}
	for k, want := range map[string]float64{
		"kubeast_ws_shared_hubs deployments namespace":        2,
		"kubeast_ws_shared_hubs deployments cluster":          1,
		"kubeast_ws_shared_subscribers deployments namespace": 2,
		"kubeast_ws_shared_subscribers deployments cluster":   1,
		"kubeast_ws_shared_hubs storageclasses cluster":       1,
		"kubeast_ws_shared_hubs pods namespace":               0,
	} {
		if v, ok := got[k]; !ok || v != want {
			t.Errorf("%s = %v (present %v), want %v", k, v, ok, want)
		}
	}
	for _, k := range []string{"kubeast_ws_shared_hubs storageclasses namespace", "kubeast_ws_shared_hubs nodes namespace"} {
		if _, ok := got[k]; ok {
			t.Errorf("%s: a kind of the cluster in the namespace scope", k)
		}
	}
	// nodes and the 15 kinds of the cluster in one scope, the 31 namespaced kinds in two
	if want := 1 + 15 + 31*2; series["kubeast_ws_shared_hubs"] != want || series["kubeast_ws_shared_subscribers"] != want {
		t.Errorf("series %v, want %d each", series, want)
	}

	joined := map[string]string{}
	for i := range rows.actions() {
		rec := rows.row(i)
		if rec.Action == actionShareJoin && rec.TargetID == "deployments" {
			joined[after(t, rec)["path"].(string)] = rec.Namespace
		}
	}
	for path, ns := range map[string]string{nsPath("deployments", "team-a"): "team-a", nsPath("deployments", "team-b"): "team-b", nsPath("deployments", ""): ""} {
		if got, ok := joined[path]; !ok || got != ns {
			t.Errorf("join row of %s: namespace %q (found %v), want %q", path, got, ok, ns)
		}
	}
	r.off.set(5, sharedwatch.Off{Kinds: []string{"deployments"}})
	r.sync.Read(context.Background())
	for _, ns := range []string{"team-a", "team-b", ""} {
		r.hubIn(t, "deployments", ns).sweep()
	}
	waitShared(t, "the handovers' rows", func() bool {
		n := 0
		for _, act := range rows.actions() {
			if act == actionShareHandover {
				n++
			}
		}
		return n == 3
	})
	left := map[string]bool{}
	for i := range rows.actions() {
		if rec := rows.row(i); rec.Action == actionShareHandover {
			left[rec.Namespace] = true
		}
	}
	if !left["team-a"] || !left["team-b"] || !left[""] {
		t.Fatalf("handover rows by namespace %v", left)
	}
}
