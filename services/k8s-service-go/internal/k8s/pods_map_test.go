package k8s

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	k8sruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
)

// mapAnswer is a pod map as the page reads it, each row an array.
type mapAnswer struct {
	Nodes      []string            `json:"nodes"`
	Namespaces []string            `json:"namespaces"`
	Owners     []PodMapOwner       `json:"owners"`
	Labels     []map[string]string `json:"labels"`
	Reasons    []string            `json:"reasons"`
	Pods       [][]any             `json:"pods"`
	Total      int                 `json:"total"`
	Limit      int                 `json:"limit"`
	Over       bool                `json:"over"`
	Revision   string              `json:"revision"`
	Unchanged  bool                `json:"unchanged"`
	Source     string              `json:"source"`

	ReadNamespaces []string `json:"read_namespaces"`
}

func mapOf(t *testing.T, s *Service, ctx context.Context, namespace, revision string) *mapAnswer {
	t.Helper()
	m, err := answerOf[mapAnswer](s.GetPodMapJSON(ctx, namespace, revision))
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func oneUser() map[string][]string { return map[string][]string{"a@example.com": {""}} }

// The map's colours add up to the node map's on every node, the pods not scheduled among them, so the two screens agree.
func TestThePodMapCountsAsTheNodeMap(t *testing.T) {
	pods := sharePods(rand.New(rand.NewSource(7)), 900)
	s, _ := shareCluster(t, pods, oneUser())
	a := wideCaller("a@example.com")
	for _, namespace := range []string{"", "shop"} {
		m := mapOf(t, s, a, namespace, "")
		sum, err := s.GetPodNodeSummary(a, namespace, "", "")
		if err != nil {
			t.Fatal(err)
		}
		got := map[string]*PodNodeCount{}
		for _, p := range m.Pods {
			node := m.Nodes[int(p[2].(float64))]
			c := got[node]
			if c == nil {
				c = &PodNodeCount{Node: node}
				got[node] = c
			}
			c.Total++
			*[]*int{&c.OK, &c.Warn, &c.Error}[int(p[5].(float64))]++
		}
		if len(got) != len(sum.Nodes) || m.Total != sum.Total || len(m.Pods) != sum.Total {
			t.Fatalf("%q: %d nodes and %d pods, the node map has %d and %d", namespace, len(got), len(m.Pods), len(sum.Nodes), sum.Total)
		}
		for _, want := range sum.Nodes {
			if c := got[want.Node]; c == nil || *c != want {
				t.Errorf("%q node %q: %+v, the node map has %+v", namespace, want.Node, c, want)
			}
		}
		if got[""] == nil {
			t.Errorf("%q: no pod that is not scheduled is in the map", namespace)
		}
	}
}

// Up to PodMapLimit pods come whole; one more gives the count alone, empty lists and over.
func TestThePodMapOverItsLimitSendsTheCountAlone(t *testing.T) {
	for _, n := range []int{PodMapLimit, PodMapLimit + 1} {
		s, _ := shareCluster(t, sharePods(rand.New(rand.NewSource(8)), n), oneUser())
		a := wideCaller("a@example.com")
		m := mapOf(t, s, a, "", "")
		if m.Total != n || m.Limit != PodMapLimit || m.Over != (n > PodMapLimit) {
			t.Fatalf("%d pods: total %d limit %d over %v", n, m.Total, m.Limit, m.Over)
		}
		if n <= PodMapLimit {
			if len(m.Pods) != n {
				t.Errorf("%d pods: %d sent", n, len(m.Pods))
			}
			continue
		}
		raw := said(s.GetPodMapJSON(a, "", ""))
		for _, list := range []string{"nodes", "namespaces", "owners", "labels", "reasons", "pods"} {
			if !strings.Contains(raw, `"`+list+`":[]`) {
				t.Errorf("%d pods: %s is not an empty list: %s", n, list, raw)
			}
		}
	}
}

// One label set is sent once however many pods have it; a pod with no labels or no owner has -1, and a pod not yet
// scheduled stays, on node "".
func TestThePodMapSendsSharedValuesOnce(t *testing.T) {
	var pods []k8sruntime.Object
	for i := range 100 {
		p := overviewPod("shop", fmt.Sprintf("cart-%03d", i), corev1.PodRunning)
		p.Labels = map[string]string{"app": "cart", "tier": "web"}
		p.Spec.NodeName = "n1"
		controller := true
		p.OwnerReferences = []metav1.OwnerReference{{Kind: "ReplicaSet", Name: "cart-7c9f", Controller: &controller}}
		pods = append(pods, p)
	}
	bare := overviewPod("shop", "bare", corev1.PodPending)
	bare.Labels, bare.OwnerReferences, bare.Spec.NodeName = nil, nil, ""
	bare.Status.ContainerStatuses = nil
	s, _ := shareCluster(t, append(pods, bare), oneUser())
	m := mapOf(t, s, wideCaller("a@example.com"), "", "")
	if len(m.Labels) != 1 || m.Labels[0]["app"] != "cart" || m.Labels[0]["tier"] != "web" || len(m.Labels[0]) != 2 {
		t.Fatalf("labels %v", m.Labels)
	}
	if len(m.Owners) != 1 || m.Owners[0] != (PodMapOwner{"ReplicaSet", "cart-7c9f"}) || len(m.Pods) != 101 {
		t.Fatalf("owners %v, %d pods", m.Owners, len(m.Pods))
	}
	for _, p := range m.Pods {
		node, owner, labels := m.Nodes[int(p[2].(float64))], p[3].(float64), p[4].(float64)
		if p[0] == "bare" {
			if node != "" || owner != -1 || labels != -1 {
				t.Errorf("the bare pod: node %q owner %v labels %v", node, owner, labels)
			}
		} else if node != "n1" || owner != 0 || labels != 0 {
			t.Errorf("%s: node %q owner %v labels %v", p[0], node, owner, labels)
		}
	}
	if !slices.IsSortedFunc(m.Pods, func(a, b []any) int { return strings.Compare(a[0].(string), b[0].(string)) }) {
		t.Error("the pods of a namespace are not by name")
	}
}

// A poll at the current revision gets unchanged and no pod; a change of labels alone moves the revision.
func TestThePodMapRevisionMovesWithALabel(t *testing.T) {
	cs := fake.NewSimpleClientset(pagePods()...)
	ci := newClusterInformers(cs, time.Hour, nil)
	t.Cleanup(ci.stopNow)
	if !ci.waitSynced(context.Background(), 5*time.Second) {
		t.Fatal("informers did not sync")
	}
	s, bundle := (&clusterAPI{review: rbac(oneUser())}).start(t)
	bundle.inf = ci
	a := wideCaller("a@example.com")
	first := mapOf(t, s, a, "", "")
	if poll := mapOf(t, s, a, "", first.Revision); !poll.Unchanged || len(poll.Pods) != 0 || poll.Revision != first.Revision {
		t.Fatalf("a poll at the current revision: %+v", poll)
	}
	p1, err := cs.CoreV1().Pods("a").Get(context.Background(), "p1", metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	p1.Labels = map[string]string{"app": "relabelled"}
	was := ci.podRevision()
	if _, err := cs.CoreV1().Pods("a").Update(context.Background(), p1, metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the label moves the revision", func() bool { return ci.podRevision() != was })
	next := mapOf(t, s, a, "", first.Revision)
	if next.Unchanged || !slices.ContainsFunc(next.Labels, func(l map[string]string) bool { return l["app"] == "relabelled" }) {
		t.Errorf("after the label: %+v", next)
	}
}

// The map holds the caller's pods only, total included: a namespace outside the grant and a caller who may list no pods
// are refused, not answered with an empty map, and a grant taken back is not answered "unchanged" at the old revision.
func TestThePodMapShowsTheCallersPodsOnly(t *testing.T) {
	var pods []k8sruntime.Object
	for _, ns := range []string{"shop", "payments"} {
		for i := range 3 {
			pods = append(pods, overviewPod(ns, fmt.Sprintf("%s-%d", ns, i), corev1.PodRunning))
		}
	}
	grants := map[string][]string{"shop@example.com": {"shop"}, "none@example.com": {}, "wide@example.com": {""}}
	s, _ := shareCluster(t, pods, grants)
	shop := grantCaller("shop@example.com", "shop")
	for _, ctx := range []context.Context{shop, wideCaller("shop@example.com")} {
		if got := said(s.GetPodMapJSON(ctx, "payments", "")); !strings.HasPrefix(got, "error: ") || !strings.Contains(got, "forbidden") {
			t.Errorf("payments for shop's caller: %s", got)
		}
	}
	m := mapOf(t, s, shop, "", "")
	if m.Total != 3 || len(m.Pods) != 3 || !slices.Equal(m.Namespaces, []string{"shop"}) {
		t.Errorf("shop's map: total %d, %d pods, %v", m.Total, len(m.Pods), m.Namespaces)
	}
	if got := said(s.GetPodMapJSON(wideCaller("none@example.com"), "", "")); !strings.HasPrefix(got, "error: ") || !strings.Contains(got, "forbidden") {
		t.Errorf("a caller who may list no pods: %s", got)
	}

	wide := wideCaller("wide@example.com")
	before := mapOf(t, s, wide, "", "")
	grants["wide@example.com"] = []string{}
	s.accessAnswers.clear()
	if got := said(s.GetPodMapJSON(wide, "", before.Revision)); !strings.HasPrefix(got, "error: ") {
		t.Errorf("after the grant is taken back: %s", got)
	}
	grants["wide@example.com"] = []string{"shop"}
	s.accessAnswers.clear()
	narrowed := grantCaller("wide@example.com", "shop")
	if m := mapOf(t, s, narrowed, "", before.Revision); m.Unchanged || m.Total != 3 {
		t.Errorf("after the grant is narrowed: %+v", m)
	}
}

// A grant whose pods the cluster refuses in one of its namespaces is told which were read, from the informers and from its
// own lists alike; a caller of every namespace gets null.
func TestThePodMapNamesTheNamespacesItRead(t *testing.T) {
	grants := map[string][]string{"g@example.com": {"a", "c"}, "w@example.com": {""}}
	g, w := grantCaller("g@example.com", "a", "b", "c"), wideCaller("w@example.com")
	informed, _ := shareCluster(t, pagePods(), grants)
	api := &clusterAPI{pods: podsOnNodes(), review: rbac(grants)}
	api.may = func(user, _, _, namespace, _ string) bool {
		return slices.Contains(grants[user], "") || slices.Contains(grants[user], namespace)
	}
	for name, s := range map[string]*Service{"index": informed, "list": listingService(t, api, true)} {
		m := mapOf(t, s, g, "", "")
		if m.Source != name || !slices.Equal(m.ReadNamespaces, []string{"a", "c"}) {
			t.Errorf("%s: source %s, read %v, want a and c", name, m.Source, m.ReadNamespaces)
		}
		if m := mapOf(t, s, w, "", ""); m.ReadNamespaces != nil {
			t.Errorf("%s: every namespace read as %v, want null", name, m.ReadNamespaces)
		}
		if m := mapOf(t, s, w, "a", ""); !slices.Equal(m.ReadNamespaces, []string{"a"}) {
			t.Errorf("%s: one namespace chosen read as %v", name, m.ReadNamespaces)
		}
	}
}

// One read of the map lists nothing from the cluster: the rows are the informer's, and the one request is the access check.
func TestThePodMapAsksTheClusterOnlyWhetherTheCallerMayList(t *testing.T) {
	api := &clusterAPI{review: rbac(map[string][]string{"a@example.com": {""}, "b@example.com": {"a", "b"}})}
	s, _ := api.start(t, pagePods()...)
	for _, c := range []struct {
		user   string
		ctx    context.Context
		checks int
	}{
		{"a@example.com", wideCaller("a@example.com"), 1},
		{"b@example.com", grantCaller("b@example.com", "a", "b"), 2},
	} {
		for range 3 {
			mapOf(t, s, c.ctx, "", "")
		}
		calls := api.callsOf(c.user)
		if len(calls) != c.checks || slices.ContainsFunc(calls, func(call apiCall) bool { return call.verb != "review" }) {
			t.Errorf("%s, three reads: %+v, want %d access checks and no list", c.user, calls, c.checks)
		}
	}
	if n := api.count(func(call apiCall) bool { return call.verb == "list" }); n != 0 {
		t.Errorf("%d lists", n)
	}
}

// The size and build time of a full map, logged: PodMapLimit pods of 25 to a label set, names as Deployments give them.
func TestThePodMapsSizeAtItsLimit(t *testing.T) {
	rows := make([]*podRow, PodMapLimit)
	for i := range rows {
		set := i / 25
		rows[i] = &podRow{
			namespace: fmt.Sprintf("team-%02d", set%20), name: fmt.Sprintf("payment-service-%03d-7d9f8c6b5-%05d", set, i),
			node: fmt.Sprintf("ip-10-0-%d-%d.ap-northeast-2.compute.internal", i%3, i%60), healthReason: "Running",
			ownerKind: "ReplicaSet", ownerName: fmt.Sprintf("payment-service-%03d-7d9f8c6b5", set),
			labels: podLabelPairs(map[string]string{
				"app.kubernetes.io/name": fmt.Sprintf("payment-service-%03d", set), "app.kubernetes.io/instance": "payments",
				"app.kubernetes.io/version": "1.24.3", "app.kubernetes.io/managed-by": "Helm", "pod-template-hash": "7d9f8c6b5",
			}),
		}
	}
	start := time.Now()
	raw := answerBytes(podMapFrom(rows, "e-1.all", "index", nil))
	took := time.Since(start)
	t.Logf("%d pods, %d label sets: %d bytes, built and encoded in %v", len(rows), PodMapLimit/25, len(raw), took)
	if len(raw) > 1<<20 {
		t.Errorf("%d bytes, over 1 MiB", len(raw))
	}
}

const podMapCasesFile = "../../../../frontend/src/pages/infra-map/podMap.cases.json"

// The page reads the map's rows by place, so its test reads an answer written here: a change of a column fails one side.
func TestPodMapFixture(t *testing.T) {
	controller := true
	pod := func(namespace, name, node string, phase corev1.PodPhase, app string) *corev1.Pod {
		p := overviewPod(namespace, name, phase)
		p.Spec.NodeName, p.Labels = node, map[string]string{"app": app}
		return p
	}
	cart := pod("shop", "cart-1", "n1", corev1.PodRunning, "cart")
	cart.OwnerReferences = []metav1.OwnerReference{{Kind: "ReplicaSet", Name: "cart-7c9f", Controller: &controller}}
	cart.Status.ContainerStatuses = []corev1.ContainerStatus{{Name: "c", Ready: true, RestartCount: 3, State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{}}}}
	evicted := pod("shop", "cart-2", "n2", corev1.PodFailed, "cart")
	evicted.Status.Reason = "Evicted"
	done := pod("shop", "report-1", "n1", corev1.PodSucceeded, "report")
	waiting := pod("web", "front-1", "", corev1.PodPending, "front")
	hidden := pod("vault", "key-1", "n1", corev1.PodRunning, "key")
	s, _ := shareCluster(t, []k8sruntime.Object{cart, evicted, done, waiting, hidden}, map[string][]string{"g@example.com": {"shop", "web"}})
	m, err := answerOf[map[string]any](s.GetPodMapJSON(grantCaller("g@example.com", "shop", "web"), "", ""))
	if err != nil {
		t.Fatal(err)
	}
	delete(*m, "revision")
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetIndent("", " ")
	if err := enc.Encode(m); err != nil {
		t.Fatal(err)
	}
	if os.Getenv("UPDATE_POD_MAP_CASES") == "1" {
		if err := os.WriteFile(podMapCasesFile, buf.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	have, err := os.ReadFile(podMapCasesFile)
	if err != nil {
		t.Fatalf("%v (UPDATE_POD_MAP_CASES=1 writes it)", err)
	}
	if !bytes.Equal(have, buf.Bytes()) {
		t.Fatalf("podMap.cases.json is not what the map answers now: rerun with UPDATE_POD_MAP_CASES=1 and check the page's test\n%s", buf.Bytes())
	}
}
