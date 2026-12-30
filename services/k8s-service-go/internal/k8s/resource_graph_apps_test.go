package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
)

func appMeta(name string, labels, annotations kv) metav1.ObjectMeta {
	return metav1.ObjectMeta{Namespace: "shop", Name: name, Labels: labels, Annotations: annotations}
}

func controlledBy(apiVersion, kind, name string) []metav1.OwnerReference {
	yes := true
	return []metav1.OwnerReference{{APIVersion: apiVersion, Kind: kind, Name: name, Controller: &yes}}
}

// appPods is n healthy pods of an owner, each changed by opt.
func appPods(n int, ownerKind, owner string, opt func(i int, p *corev1.Pod)) []rgPod {
	var out []rgPod
	for i := 0; i < n; i++ {
		p := groupTestPod(fmt.Sprintf("%s-%02d", owner, i), ownerKind, owner, "node-a")
		p.OwnerReferences = controlledBy("apps/v1", ownerKind, owner)
		if opt != nil {
			opt(i, &p)
		}
		out = append(out, toRGPod(&p))
	}
	return out
}

func shopGraph(res *rgResources, by string, group bool) (map[string]rgNode, []rgEdge) {
	return buildResourceGraph(res, []string{"shop"}, ResourceGraphOptions{GroupPods: group, GroupBy: by})
}

func expectKeys(t *testing.T, nodes map[string]rgNode, want kv) {
	t.Helper()
	for id, w := range want {
		n, ok := nodes[id]
		got := n.GroupKey
		if n.GroupNotRead {
			got = "not read"
		}
		if !ok || got != w {
			t.Errorf("%s (drawn %v): %q, want %q", id, ok, got, w)
		}
	}
}

// G1: the ReplicaSet and the pods take the Deployment's application, not their own instance label.
func TestResourceGraphAppInherited(t *testing.T) {
	res := &rgResources{
		deployments: []appsv1.Deployment{{ObjectMeta: appMeta("web", nil, tracking("shop", "apps", "Deployment", "shop", "web"))}},
		replicaSets: []appsv1.ReplicaSet{{ObjectMeta: appMeta("web-1", nil, nil)}},
		pods:        appPods(12, "ReplicaSet", "web-1", func(_ int, p *corev1.Pod) { p.Labels[lInstance] = "other" }),
	}
	res.replicaSets[0].OwnerReferences = controlledBy("apps/v1", "Deployment", "web")
	nodes, _ := shopGraph(res, "app", true)
	expectKeys(t, nodes, kv{"Deployment/shop/web": "argocd/shop/", "ReplicaSet/shop/web-1": "argocd/shop/"})
	g := groupsOf(nodes)
	if len(g) != 1 || g[0].Count != 12 || g[0].GroupKey != "argocd/shop/" {
		t.Fatalf("groups = %+v", g)
	}
}

// G2: a ConfigMap two applications use is under neither, and both edges stay.
func TestResourceGraphAppSharedConfig(t *testing.T) {
	res := &rgResources{configMaps: []corev1.ConfigMap{{ObjectMeta: appMeta("web-config", nil, nil)}}}
	for _, name := range []string{"a", "b"} {
		p := groupTestPod(name, "ReplicaSet", name, "node-a", labelled(lName, name))
		p.OwnerReferences = nil
		res.pods = append(res.pods, toRGPod(&p))
	}
	nodes, edges := shopGraph(res, "app", false)
	expectKeys(t, nodes, kv{"ConfigMap/shop/web-config": "", "Pod/shop/a": "shop/a", "Pod/shop/b": "shop/b"})
	if got := len(edgesOf(edges, "ConfigMap/shop/web-config")); got != 2 {
		t.Fatalf("%d edges to the ConfigMap", got)
	}
}

// G3: the members of one folded box are all under what the box is under, for every grouping.
func TestResourceGraphGroupsDoNotCrossTheGrouping(t *testing.T) {
	res := &rgResources{statefulSets: []appsv1.StatefulSet{{ObjectMeta: appMeta("db", kv{lName: "db"}, nil),
		Spec: appsv1.StatefulSetSpec{VolumeClaimTemplates: []corev1.PersistentVolumeClaim{{ObjectMeta: metav1.ObjectMeta{Name: "data"}}}}}}}
	res.pods = appPods(48, "StatefulSet", "db", func(i int, p *corev1.Pod) {
		p.Labels = kv{lPartOf: fmt.Sprintf("p%d", i%2), lInstance: "db", lName: "db"}
		p.Spec.Volumes = []corev1.Volume{{Name: "data", VolumeSource: corev1.VolumeSource{
			PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{ClaimName: "data-" + p.Name}}}}
	})
	for i, p := range res.pods {
		res.pvcs = append(res.pvcs, corev1.PersistentVolumeClaim{
			ObjectMeta: appMeta("data-"+p.name, kv{lPartOf: fmt.Sprintf("c%d", i/24)}, nil),
			Spec:       corev1.PersistentVolumeClaimSpec{VolumeName: "pv-" + p.name},
		})
		res.pvs = append(res.pvs, corev1.PersistentVolume{ObjectMeta: metav1.ObjectMeta{Name: "pv-" + p.name}})
	}
	prefix := map[string]string{"Pod": "Pod/shop/", "PersistentVolumeClaim": "PersistentVolumeClaim/shop/", "PersistentVolume": "PersistentVolume//"}
	for _, by := range []string{"app", "part-of", "instance", "name"} {
		whole, _ := shopGraph(res, by, false)
		folded, _ := shopGraph(res, by, true)
		groups := groupsOf(folded)
		if len(groups) == 0 {
			t.Fatalf("%s: nothing folded", by)
		}
		for _, g := range groups {
			for _, m := range g.Members {
				n := whole[prefix[g.Kind]+m]
				if n.GroupKey != g.GroupKey || n.GroupNotRead != g.GroupNotRead {
					t.Errorf("%s: %s %s is under %q, its box under %q", by, g.Kind, m, n.GroupKey, g.GroupKey)
				}
			}
		}
	}
}

// G4: W19 as a graph.
func TestResourceGraphClaimsOfStatefulSets(t *testing.T) {
	res := &rgResources{}
	for _, s := range [][3]string{{"a", "db", "data"}, {"a", "db-db", "data"}, {"b", "db", "a"}, {"b", "a-db", "data"}} {
		set := appsv1.StatefulSet{ObjectMeta: appMeta(s[1], kv{lName: s[1] + "-app"}, nil),
			Spec: appsv1.StatefulSetSpec{VolumeClaimTemplates: []corev1.PersistentVolumeClaim{{ObjectMeta: metav1.ObjectMeta{Name: s[2]}}}}}
		set.Namespace = s[0]
		res.statefulSets = append(res.statefulSets, set)
	}
	want := kv{}
	for _, c := range [][3]string{{"a", "data-db-7", "a/db-app"}, {"a", "data-db-db-0", "a/db-db-app"}, {"b", "data-a-db-0", "b/a-db-app"}} {
		res.pvcs = append(res.pvcs, corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{Namespace: c[0], Name: c[1]}})
		want["PersistentVolumeClaim/"+c[0]+"/"+c[1]] = c[2]
	}
	nodes, _ := buildResourceGraph(res, []string{"a", "b"}, ResourceGraphOptions{GroupBy: "app"})
	expectKeys(t, nodes, want)
}

// G5: with Deployments not listed, the tracking id that names the owner still answers.
func TestResourceGraphAppOfAnOwnerNotListed(t *testing.T) {
	ann := tracking("shop", "apps", "Deployment", "shop", "web")
	res := &rgResources{
		replicaSets: []appsv1.ReplicaSet{{ObjectMeta: appMeta("web-1", kv{lName: "other"}, ann)}},
		pods:        appPods(1, "ReplicaSet", "web-1", func(_ int, p *corev1.Pod) { p.Labels[lName] = "other" }),
		forbidden:   []string{"Deployment"},
	}
	res.replicaSets[0].OwnerReferences = controlledBy("apps/v1", "Deployment", "web")
	nodes, _ := shopGraph(res, "app", false)
	expectKeys(t, nodes, kv{"ReplicaSet/shop/web-1": "argocd/shop/", "Pod/shop/web-1-00": "argocd/shop/"})
}

// G6: an owner that draws no box (a ReplicaSet of no replicas) is still followed.
func TestResourceGraphAppThroughAnUndrawnOwner(t *testing.T) {
	zero := int32(0)
	res := &rgResources{
		deployments: []appsv1.Deployment{{ObjectMeta: appMeta("web", kv{lName: "web"}, nil)}},
		replicaSets: []appsv1.ReplicaSet{{ObjectMeta: appMeta("web-old", nil, nil), Spec: appsv1.ReplicaSetSpec{Replicas: &zero}}},
		pods: appPods(1, "ReplicaSet", "web-old", func(_ int, p *corev1.Pod) {
			p.Labels[lName] = "stale"
			now := metav1.Now()
			p.DeletionTimestamp = &now
		}),
	}
	res.replicaSets[0].OwnerReferences = controlledBy("apps/v1", "Deployment", "web")
	nodes, _ := shopGraph(res, "app", false)
	if _, drawn := nodes["ReplicaSet/shop/web-old"]; drawn {
		t.Fatal("the old ReplicaSet is drawn")
	}
	expectKeys(t, nodes, kv{"Pod/shop/web-old-00": "shop/web"})
}

// G7: W30 and W31 as a graph.
func TestResourceGraphAppOwnerChains(t *testing.T) {
	a := appsv1.Deployment{ObjectMeta: appMeta("a", nil, nil)}
	b := appsv1.Deployment{ObjectMeta: appMeta("b", nil, nil)}
	a.OwnerReferences, b.OwnerReferences = controlledBy("apps/v1", "Deployment", "b"), controlledBy("apps/v1", "Deployment", "a")
	p := groupTestPod("x-1", "Job", "x", "node-a")
	p.OwnerReferences = controlledBy("other.io/v1", "Job", "x")
	res := &rgResources{
		deployments: []appsv1.Deployment{a, b},
		jobs:        []batchv1.Job{{ObjectMeta: appMeta("x", kv{lName: "batch-app"}, nil)}},
		pods:        []rgPod{toRGPod(&p)},
	}
	nodes, _ := shopGraph(res, "app", false)
	expectKeys(t, nodes, kv{"Deployment/shop/a": "", "Deployment/shop/b": "", "Job/shop/x": "shop/batch-app", "Pod/shop/x-1": "not read"})
}

// G8: without one of the four groupings nothing new is in the answer (the bytes against main are in
// resource_graph_golden_test.go).
func TestResourceGraphOtherGroupingsAddNothing(t *testing.T) {
	for _, by := range []string{"", "node"} {
		nodes, edges := shopGraph(webGraph(24, func(int) []podOpt { return []podOpt{labelled(lName, "web")} }), by, true)
		raw, err := json.Marshal(buildResourceGraphResponse(nodes, edges))
		if err != nil {
			t.Fatal(err)
		}
		for _, field := range []string{"groupKey", "groupNotRead"} {
			if strings.Contains(string(raw), `"`+field+`"`) {
				t.Errorf("group_by=%q: %s in the answer", by, field)
			}
		}
	}
}

// G9: a folded box says an instance label only when every member has it.
func TestResourceGraphGroupInstanceLabel(t *testing.T) {
	for _, tc := range []struct {
		name     string
		labelled func(i int) bool
		want     string
	}{
		{"all labelled", func(int) bool { return true }, "x"},
		{"none labelled", func(int) bool { return false }, ""},
		{"half labelled", func(i int) bool { return i%2 == 0 }, ""},
	} {
		res := &rgResources{
			deployments: []appsv1.Deployment{{ObjectMeta: appMeta("web", kv{lInstance: "x"}, nil)}},
			replicaSets: []appsv1.ReplicaSet{{ObjectMeta: appMeta("web-1", nil, nil)}},
			pods: appPods(12, "ReplicaSet", "web-1", func(i int, p *corev1.Pod) {
				if tc.labelled(i) {
					p.Labels[lInstance] = "x"
				}
			}),
		}
		res.replicaSets[0].OwnerReferences = controlledBy("apps/v1", "Deployment", "web")
		nodes, _ := shopGraph(res, "instance", true)
		g := groupsOf(nodes)
		if len(g) != 1 || g[0].GroupKey != "x" || g[0].InstanceLabel != tc.want {
			t.Errorf("%s: %+v", tc.name, g)
		}
	}
}

// listServer answers every list with no items but ConfigMaps, which has one with a name label, and counts the lists.
func listServer(t *testing.T) (*Service, *atomic.Int32) {
	t.Helper()
	lists := &atomic.Int32{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lists.Add(1)
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/configmaps") {
			_, _ = w.Write([]byte(`{"items":[{"metadata":{"namespace":"shop","name":"c","labels":{"app.kubernetes.io/name":"web"}}}]}`))
			return
		}
		_, _ = w.Write([]byte(`{"items":[]}`))
	}))
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatalf("clientset: %v", err)
	}
	s := &Service{cache: cache.New("", 0, 0, "")}
	s.defaultBundle.Store(&clientBundle{clientset: cs})
	return s, lists
}

// G10: with folding off, the answer kept for no grouping is not given to group_by=app.
func TestResourceGraphCacheKeepsGroupingsApart(t *testing.T) {
	s, _ := listServer(t)
	if _, err := s.GetResourceGraph(context.Background(), []string{"shop"}, ResourceGraphOptions{}); err != nil {
		t.Fatal(err)
	}
	got, err := s.GetResourceGraph(context.Background(), []string{"shop"}, ResourceGraphOptions{GroupBy: "app"})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(got)
	if !strings.Contains(string(raw), `"groupKey":"shop/web"`) || !strings.Contains(string(raw), `"group_names":{"shop/web"`) {
		t.Fatalf("%s", raw)
	}
}

// G11: a grouping lists nothing more, and only grouping by application names the applications.
func TestResourceGraphGroupingListsNoMore(t *testing.T) {
	for _, by := range []string{"", "node", "app", "part-of", "instance", "name"} {
		s, lists := listServer(t)
		graph, err := s.GetResourceGraph(context.Background(), []string{"shop"}, ResourceGraphOptions{GroupBy: by})
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(graph)
		if named := strings.Contains(string(raw), `"group_names"`); named != (by == "app") {
			t.Errorf("group_by=%q: group_names in the answer: %v", by, named)
		}
		if got := lists.Load(); got != 19 {
			t.Errorf("group_by=%q: %d lists", by, got)
		}
	}
}

// G12: what was not read is told as such, and no namespace that was not read is named (W24, W26).
func TestResourceGraphNotRead(t *testing.T) {
	res := &rgResources{
		pvs: []corev1.PersistentVolume{{ObjectMeta: metav1.ObjectMeta{Name: "pv"},
			Spec: corev1.PersistentVolumeSpec{ClaimRef: &corev1.ObjectReference{Namespace: "payments", Name: "data"}}}},
		roleBindings: []rbacv1.RoleBinding{{ObjectMeta: appMeta("rb", nil, nil), RoleRef: rbacv1.RoleRef{Kind: "ClusterRole", Name: "view"},
			Subjects: []rbacv1.Subject{{Kind: "ServiceAccount", Name: "sa"}}}},
		forbidden: []string{"ServiceAccount"},
	}
	for _, by := range []string{"app", "name"} {
		nodes, edges := shopGraph(res, by, false)
		expectKeys(t, nodes, kv{"PersistentVolume//pv": "not read", "ClusterRole//view": "not read", "ServiceAccount/shop/sa": "not read"})
		response := buildResourceGraphResponse(nodes, edges)
		response["group_names"] = graphGroupNames(nodes)
		raw, _ := json.Marshal(response)
		if strings.Contains(string(raw), "payments") {
			t.Errorf("%s: %s", by, raw)
		}
	}
}

// An object outside the chosen namespaces, and one that draws no box, give the answer no application name.
func TestResourceGraphNamesOnlyWhatItDraws(t *testing.T) {
	zero := int32(0)
	outside := appsv1.Deployment{ObjectMeta: appMeta("pay", kv{lName: "payments-app"}, nil)}
	outside.Namespace = "payments"
	res := &rgResources{
		deployments: []appsv1.Deployment{outside},
		replicaSets: []appsv1.ReplicaSet{{ObjectMeta: appMeta("old", kv{lName: "undrawn-app"}, nil), Spec: appsv1.ReplicaSetSpec{Replicas: &zero}}},
		pvs: []corev1.PersistentVolume{{ObjectMeta: metav1.ObjectMeta{Name: "pv"},
			Spec: corev1.PersistentVolumeSpec{ClaimRef: &corev1.ObjectReference{Namespace: "payments", Name: "data"}}}},
		pvcs: []corev1.PersistentVolumeClaim{{ObjectMeta: metav1.ObjectMeta{Namespace: "payments", Name: "data", Labels: kv{lName: "payments-claim-app"}}}},
	}
	nodes, _ := buildResourceGraph(res, []string{"shop", "billing"}, ResourceGraphOptions{GroupBy: "app"})
	if names := graphGroupNames(nodes); !reflect.DeepEqual(names, map[string]interface{}{}) {
		t.Fatalf("names = %v", names)
	}
}

// BenchmarkResourceGraphGrouping: 2,000 boxes in 100 applications, without a grouping and by application.
func BenchmarkResourceGraphGrouping(b *testing.B) {
	res := &rgResources{}
	for i := 0; i < 500; i++ {
		name := fmt.Sprintf("web-%03d", i)
		res.deployments = append(res.deployments, appsv1.Deployment{ObjectMeta: appMeta(name, kv{lName: fmt.Sprintf("app-%02d", i%100)}, nil)})
		rs := appsv1.ReplicaSet{ObjectMeta: appMeta(name+"-1", nil, nil)}
		rs.OwnerReferences = controlledBy("apps/v1", "Deployment", name)
		res.replicaSets = append(res.replicaSets, rs)
		res.pods = append(res.pods, appPods(2, "ReplicaSet", name+"-1", nil)...)
	}
	for _, by := range []string{"", "app"} {
		b.Run("by="+by, func(b *testing.B) {
			for i := 0; i < b.N; i++ {
				nodes, edges := shopGraph(res, by, false)
				response := buildResourceGraphResponse(nodes, edges)
				if by == "app" {
					response["group_names"] = graphGroupNames(nodes)
				}
				raw, err := json.Marshal(response)
				if err != nil {
					b.Fatal(err)
				}
				b.ReportMetric(float64(len(raw)), "bytes/answer")
			}
		})
	}
}
