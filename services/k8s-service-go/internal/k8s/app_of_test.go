package k8s

import (
	"strings"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	autoscalingv2 "k8s.io/api/autoscaling/v2"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

const (
	lPartOf    = "app.kubernetes.io/part-of"
	lInstance  = "app.kubernetes.io/instance"
	lName      = "app.kubernetes.io/name"
	lManagedBy = "app.kubernetes.io/managed-by"
)

type kv = map[string]string

func appObj(group, kind, ns, name string, labels, annotations kv, owners ...gitops.Owner) appObject {
	return appObject{Object: gitops.Object{Group: group, Kind: kind, Namespace: ns, Name: name, Labels: labels, Annotations: annotations}, owners: owners}
}

func ref(o appObject) gitops.Owner { return appObjectKey(o) }

func tracking(app, group, kind, ns, name string) kv {
	return kv{gitops.DefaultTrackingAnnotation: app + ":" + group + "/" + kind + ":" + ns + "/" + name}
}

func helmAnn(release, ns string) kv {
	return kv{"meta.helm.sh/release-name": release, "meta.helm.sh/release-namespace": ns}
}

// readAll: the graph's kinds in every namespace but the ones in unreadNS.
func readAll(unreadNS ...string) func(group, kind, ns string) bool {
	return func(group, kind, ns string) bool {
		k, ok := graphReadKinds[kind]
		if !ok || k.group != group {
			return false
		}
		for _, n := range unreadNS {
			if n == ns {
				return false
			}
		}
		return true
	}
}

// answers adds the objects to an index and says for each its key and source, "none" or "not read".
func answers(cfg gitops.Config, read func(group, kind, ns string) bool, objects ...appObject) []string {
	cfg.TrackingAnnotation = gitops.DefaultTrackingAnnotation
	x := newAppIndex(cfg, read)
	for _, o := range objects {
		x.add(o)
	}
	var out []string
	for _, o := range objects {
		a, answer := x.app(o)
		switch answer {
		case appFound:
			out = append(out, a.Key+"("+a.Source+")")
		case appNone:
			out = append(out, "none")
		default:
			out = append(out, "not read")
		}
	}
	return out
}

func expect(t *testing.T, name string, got []string, want ...string) {
	t.Helper()
	if strings.Join(got, ", ") != strings.Join(want, ", ") {
		t.Errorf("%s: %v, want %v", name, got, want)
	}
}

// The inputs of the design's table of cases followed by hand (W1 to W37). W6 and W28 are also in pkg/gitops.
func TestAppIndexCases(t *testing.T) {
	none := gitops.Config{}
	all := readAll()
	dep := func(ns, name string, labels, ann kv, owners ...gitops.Owner) appObject {
		return appObj("apps", "Deployment", ns, name, labels, ann, owners...)
	}
	rs := func(ns, name string, labels, ann kv, owners ...gitops.Owner) appObject {
		return appObj("apps", "ReplicaSet", ns, name, labels, ann, owners...)
	}
	pod := func(ns, name string, labels kv, owners ...gitops.Owner) appObject {
		return appObj("", "Pod", ns, name, labels, nil, owners...)
	}
	mon := "monitoring"

	{ // W1
		d := dep(mon, "a", kv{lPartOf: "x"}, tracking("mon", "apps", "Deployment", mon, "a"))
		r := rs(mon, "a-1", kv{lPartOf: "y"}, nil, ref(d))
		p := pod(mon, "a-1-z", kv{lPartOf: "y"}, ref(r))
		s := appObj("", "Service", mon, "b", kv{lPartOf: "z"}, tracking("mon", "", "Service", mon, "b"))
		expect(t, "W1", answers(none, all, d, r, p, s), "argocd/mon/(argocd)", "argocd/mon/(argocd)", "argocd/mon/(argocd)", "argocd/mon/(argocd)")
	}
	helmLabels := func(partOf string) kv { return kv{lManagedBy: "Helm", lInstance: "mon", lPartOf: partOf} }
	w2 := []appObject{dep(mon, "a", helmLabels("one"), nil), dep(mon, "b", helmLabels("two"), nil)}
	expect(t, "W2", answers(none, all, w2...), "monitoring/mon(instance)", "monitoring/mon(instance)")
	expect(t, "W3", answers(gitops.Config{InstanceLabel: lInstance}, all, w2...), "argocd/mon/(argocd)", "argocd/mon/(argocd)")
	expect(t, "W4", answers(none, all, dep(mon, "a", nil, helmAnn("mon", mon))), "monitoring/mon(helm)")
	{ // W5
		j := appObj("batch", "Job", mon, "hook", helmLabels("kube-prometheus-stack"), nil)
		expect(t, "W5", answers(none, all, j, pod(mon, "hook-1", nil, ref(j))), "monitoring/mon(instance)", "monitoring/mon(instance)")
	}
	expect(t, "W6", answers(none, all, appObj("", "Secret", mon, "sh.helm.release.v1.mon.v3", kv{"owner": "helm", "name": "mon"}, nil)), "monitoring/mon(helm)")
	expect(t, "W7", answers(none, all,
		dep(mon, "main", helmLabels("main"), nil),
		dep(mon, "state", helmLabels("state"), nil),
		appObj("apps", "DaemonSet", mon, "exporter", helmLabels("exporter"), nil),
		dep(mon, "grafana", kv{"helm.sh/chart": "grafana-1", lInstance: "mon"}, nil)),
		"monitoring/mon(instance)", "monitoring/mon(instance)", "monitoring/mon(instance)", "monitoring/mon(instance)")
	{ // W8, W9
		d := dep("shop", "web", nil, nil)
		d.template = kv{lName: "web"}
		expect(t, "W8", answers(none, all, d, appObj("", "Service", "shop", "web", kv{lName: "web"}, nil)), "shop/web(name)", "shop/web(name)")
		expect(t, "W9", answers(none, all, dep("shop", "web", kv{"app": "web"}, nil)), "none")
	}
	wp := func(name, instance string, helm bool) appObject {
		l := kv{lInstance: instance, lPartOf: "wordpress"}
		if helm {
			l[lManagedBy] = "Helm"
		}
		return dep("default", name, l, nil)
	}
	expect(t, "W10", answers(none, all, wp("a", "wordpress-abcxyz", true), wp("b", "mysql-abcxyz", true)), "default/wordpress-abcxyz(instance)", "default/mysql-abcxyz(instance)")
	expect(t, "W11", answers(none, all, wp("a", "wordpress-abcxyz", false), wp("b", "mysql-abcxyz", false)), "default/wordpress(part-of)", "default/wordpress(part-of)")
	rollout := gitops.Owner{Group: "argoproj.io", Kind: "Rollout", Namespace: "shop", Name: "web"}
	{ // W12
		r := rs("shop", "web-1", kv{lInstance: "other"}, tracking("shop", "argoproj.io", "Rollout", "shop", "web"), rollout)
		expect(t, "W12", answers(none, all, r, pod("shop", "web-1-a", kv{lInstance: "other"}, ref(r))), "argocd/shop/(argocd)", "argocd/shop/(argocd)")
	}
	{ // W13, W14
		cr := gitops.Owner{Group: "db.example.com", Kind: "Database", Namespace: "shop", Name: "db1"}
		d := dep("shop", "db1", nil, nil, cr)
		expect(t, "W13", answers(none, all, d, pod("shop", "db1-a", nil, ref(d))), "not read", "not read")
		d.Labels = kv{lInstance: "db1"}
		expect(t, "W14", answers(none, all, d, pod("shop", "db1-a", nil, ref(d))), "shop/db1(instance)", "shop/db1(instance)")
	}
	scaled := gitops.Owner{Group: "keda.sh", Kind: "ScaledObject", Namespace: "shop", Name: "web-scaler"}
	hpa := func(labels, ann kv) appObject {
		o := appObj("autoscaling", "HorizontalPodAutoscaler", "shop", "keda-hpa-web-scaler", labels, ann, scaled)
		o.target = &gitops.Owner{Group: "apps", Kind: "Deployment", Namespace: "shop", Name: "web"}
		return o
	}
	web := dep("shop", "web", kv{lName: "web"}, nil)
	keda := kv{lPartOf: "web-scaler", lName: "keda-hpa-web-scaler"}
	expect(t, "W15", answers(none, all, web, hpa(keda, nil)), "shop/web(name)", "shop/web(name)")
	expect(t, "W16", answers(none, all, web, hpa(keda, tracking("shop", "keda.sh", "ScaledObject", "shop", "web-scaler"))), "shop/web(name)", "argocd/shop/(argocd)")
	// an HPA whose workload was read says what the workload says, its own labels aside
	expect(t, "HPA of a workload with no application", answers(none, all, dep("shop", "web", nil, nil), hpa(keda, nil)), "none", "none")
	expect(t, "HPA of a workload that is not read", answers(none, all,
		dep("shop", "web", nil, nil, gitops.Owner{Group: "x.io", Kind: "App", Namespace: "shop", Name: "web"}), hpa(keda, nil)), "not read", "not read")
	{ // W17
		c := appObj("batch", "CronJob", "shop", "c", kv{lName: "cron"}, nil)
		j := appObj("batch", "Job", "shop", "c-1", nil, nil, ref(c))
		expect(t, "W17", answers(none, all, c, j, pod("shop", "c-1-a", nil, ref(j))), "shop/cron(name)", "shop/cron(name)", "shop/cron(name)")
	}
	{ // W18
		cj := &batchv1.CronJob{ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: "c"}}
		cj.Spec.JobTemplate.Labels = kv{lName: "cron"}
		c := appObjectOf("batch", "CronJob", &cj.ObjectMeta)
		c.template = cronJobTemplate(cj)
		expect(t, "W18", answers(none, all, c, appObj("batch", "Job", "shop", "c-1", nil, nil, ref(c))), "shop/cron(name)", "shop/cron(name)")
	}
	set := func(ns, name, template string) appObject {
		o := appObj("apps", "StatefulSet", ns, name, kv{lName: name + "-app"}, nil)
		o.claims = []string{template}
		return o
	}
	claim := func(ns, name string) appObject {
		return appObjectOf("", "PersistentVolumeClaim", &metav1.ObjectMeta{Namespace: ns, Name: name})
	}
	expect(t, "W19", answers(none, all,
		set("a", "db", "data"), set("a", "db-db", "data"), claim("a", "data-db-7"), claim("a", "data-db-db-0"),
		set("b", "db", "a"), set("b", "a-db", "data"), claim("b", "data-a-db-0")),
		"a/db-app(name)", "a/db-db-app(name)", "a/db-app(name)", "a/db-db-app(name)",
		"b/db-app(name)", "b/a-db-app(name)", "b/a-db-app(name)")
	// "x-y-z-0" is template x of y-z and template x-y of z: the first by name
	expect(t, "claim of two sets", answers(none, all, set("s", "z", "x-y"), set("s", "y-z", "x"), claim("s", "x-y-z-0")),
		"s/z-app(name)", "s/y-z-app(name)", "s/y-z-app(name)")
	unread := func(group, kind, ns string) bool { return kind != "StatefulSet" && all(group, kind, ns) }
	expect(t, "W36", answers(none, unread, claim("shop", "data-db-0"), claim("shop", "uploads")), "not read", "none")
	expect(t, "claim of no set", answers(none, all, claim("shop", "data-db-0")), "none")
	{ // W20
		cm := func(name string, ann kv) appObject { return appObj("", "ConfigMap", "shop", name, nil, ann) }
		expect(t, "W20", answers(none, all, cm("shared", nil), cm("own", tracking("a", "", "ConfigMap", "shop", "own"))), "none", "argocd/a/(argocd)")
	}
	expect(t, "W21 Argo CD", answers(none, all, dep("a", "w", nil, tracking("x", "apps", "Deployment", "a", "w")), dep("b", "w", nil, tracking("x", "apps", "Deployment", "b", "w"))), "argocd/x/(argocd)", "argocd/x/(argocd)")
	expect(t, "W21 Helm", answers(none, all, dep("a", "w", nil, helmAnn("x", "a")), dep("b", "w", nil, helmAnn("x", "a"))), "a/x(helm)", "a/x(helm)")
	expect(t, "W21 labels", answers(none, all, dep("a", "w", kv{lName: "x"}, nil), dep("b", "w", kv{lName: "x"}, nil)), "a/x(name)", "b/x(name)")
	{ // W22
		var objects []appObject
		for _, ns := range []string{"a", "b"} {
			d := dep(ns, "web", kv{lName: ns + "-app"}, nil)
			r := rs(ns, "web-1", nil, nil, ref(d))
			objects = append(objects, d, r, pod(ns, "web-1-x", nil, ref(r)))
		}
		expect(t, "W22", answers(none, all, objects...), "a/a-app(name)", "a/a-app(name)", "a/a-app(name)", "b/b-app(name)", "b/b-app(name)", "b/b-app(name)")
	}
	two := func(f func(i string) appObject) []appObject { return []appObject{f("one"), f("two")} }
	expect(t, "W23 labels", answers(none, all, two(func(i string) appObject { return dep("s", i, kv{lPartOf: "p", lInstance: i}, nil) })...), "s/p(part-of)", "s/p(part-of)")
	expect(t, "W23 Helm", answers(none, all, two(func(i string) appObject { return dep("s", i, kv{lPartOf: "p", lInstance: i}, helmAnn(i, "s")) })...), "s/one(helm)", "s/two(helm)")
	expect(t, "W23 Argo CD", answers(none, all, two(func(i string) appObject {
		return dep("s", i, kv{lPartOf: "p"}, tracking(i, "apps", "Deployment", "s", i))
	})...), "argocd/one/(argocd)", "argocd/two/(argocd)")
	pv := func(claimNS string, labels kv) appObject {
		return pvAppObject(&corev1.PersistentVolume{ObjectMeta: metav1.ObjectMeta{Name: "pv", Labels: labels},
			Spec: corev1.PersistentVolumeSpec{ClaimRef: &corev1.ObjectReference{Namespace: claimNS, Name: "data"}}})
	}
	expect(t, "W24", answers(none, readAll("other"), pv("other", nil)), "not read")
	expect(t, "W25", answers(none, all, pv("shop", nil)), "none")
	expect(t, "PV with labels, its claim without an application", answers(none, all, appObj("", "PersistentVolumeClaim", "shop", "data", nil, nil), pv("shop", kv{lName: "nfs"})), "none", "/nfs(name)")
	expect(t, "PV with labels, its claim not read", answers(none, readAll("other"), pv("other", kv{lName: "nfs"})), "/nfs(name)")
	// W26: the graph lists no ClusterRole — see TestResourceGraphNotRead
	expect(t, "W27", answers(none, all, appObj("", "Pod", "kube-system", "p", kv{"component": "x"}, nil, appOwners("kube-system", []metav1.OwnerReference{{APIVersion: "v1", Kind: "Node", Name: "n"}})...)), "none")
	expect(t, "W28", answers(none, all,
		dep("x", "a", nil, kv{gitops.DefaultTrackingAnnotation: "shop:apps/Deployment:x/a", "argocd.argoproj.io/installation-id": "web"}),
		dep("shop", "b", nil, helmAnn("web", "shop"))), "argocd/shop/web(argocd)", "shop/web(helm)")
	expect(t, "W29", answers(none, all, dep("shop", "web", kv{lName: "web"}, helmAnn(strings.Repeat("r", 9000), "shop"))), "shop/web(name)")
	{ // W30
		a := dep("s", "a", nil, nil, gitops.Owner{Group: "apps", Kind: "Deployment", Namespace: "s", Name: "b"})
		b := dep("s", "b", nil, nil, ref(a))
		expect(t, "W30", answers(none, all, a, b), "none", "none")
		// a chain back to itself keeps no answer that depends on where it was entered
		a.Labels = kv{lName: "a"}
		expect(t, "W30 with a mark", answers(none, all, a, b), "s/a(name)", "s/a(name)")
		expect(t, "W30 with a mark, asked the other way", answers(none, all, b, a), "s/a(name)", "s/a(name)")
	}
	{ // W31
		j := appObj("batch", "Job", "s", "x", kv{lName: "batch-app"}, nil)
		p := appObj("", "Pod", "s", "x-1", nil, nil, gitops.Owner{Group: "other.io", Kind: "Job", Namespace: "s", Name: "x"})
		expect(t, "W31", answers(none, all, j, p), "s/batch-app(name)", "not read")
	}
	{ // W32
		chart := func(name string) appObject {
			return dep(mon, name, kv{lManagedBy: "Helm", lInstance: "release-name", lPartOf: name}, nil)
		}
		expect(t, "W32", answers(none, all, chart("kube-state-metrics"), chart("prometheus-node-exporter")),
			"monitoring/kube-state-metrics(part-of)", "monitoring/prometheus-node-exporter(part-of)")
	}
	{ // W33
		nfs := pvAppObject(&corev1.PersistentVolume{ObjectMeta: metav1.ObjectMeta{Name: "nfs-data", Labels: kv{lName: "nfs"}},
			Spec: corev1.PersistentVolumeSpec{ClaimRef: &corev1.ObjectReference{Namespace: "shop", Name: "data"}}})
		expect(t, "W33", answers(none, all, claim("shop", "data"), nfs), "none", "/nfs(name)")
	}
	{ // W34
		cr := gitops.Owner{Group: "x.example.com", Kind: "App", Namespace: "shop", Name: "web"}
		h := appObj("autoscaling", "HorizontalPodAutoscaler", "shop", "keda-hpa-web", kv{lName: "keda-hpa-web"}, nil)
		h.target = &gitops.Owner{Group: "apps", Kind: "Deployment", Namespace: "shop", Name: "web"}
		expect(t, "W34", answers(none, all, dep("shop", "web", nil, nil, cr), h), "not read", "not read")
	}
	expect(t, "W35", answers(none, all, dep("shop", "web", kv{lPartOf: "", lName: "web"}, nil)), "shop/web(name)")
	{ // W37
		d := dep(mon, "a", kv{"helm.sh/chart": "c-1"}, nil)
		d.template = kv{lInstance: "mon", lPartOf: "x"}
		expect(t, "W37", answers(none, all, d), "monitoring/mon(instance)")
	}
}

// T4: an empty value is no mark on either basis; "release-name" is ignored only when grouping by application.
func TestAppIndexEmptyValues(t *testing.T) {
	for _, tc := range []struct {
		labels kv
		app    []string
	}{
		{kv{lPartOf: "", lInstance: "i"}, []string{"shop/i(instance)"}},
		{kv{lInstance: "", lName: "n"}, []string{"shop/n(name)"}},
		{kv{lName: ""}, []string{"none"}},
		{kv{lInstance: "release-name", lName: "n"}, []string{"shop/n(name)"}},
	} {
		o := appObj("apps", "Deployment", "shop", "web", tc.labels, nil)
		expect(t, "T4 app", answers(gitops.Config{}, readAll(), o), tc.app...)
		x := newAppIndex(gitops.Config{}, readAll())
		x.add(o)
		for key, value := range tc.labels {
			want := appFound
			if value == "" {
				want = appNone
			}
			if got, answer := x.label(o, key); got != value || answer != want {
				t.Errorf("T4 label %s of %v: %q, %d", key, tc.labels, got, answer)
			}
		}
	}
}

// T1, step 2 against its neighbours, and the source told for a key that two marks name.
func TestAppOfTheOwnerAmongTheMarks(t *testing.T) {
	d := func(app string) appObject {
		return appObj("apps", "Deployment", "shop", "web", nil, tracking(app, "apps", "Deployment", "shop", "web"))
	}
	rs := func(of appObject, ann kv) appObject {
		return appObj("apps", "ReplicaSet", "shop", "web-1", nil, ann, ref(of))
	}
	web := d("web")
	expect(t, "own tracking id over the owner", answers(gitops.Config{}, readAll(), web, rs(web, tracking("self", "apps", "ReplicaSet", "shop", "web-1"))),
		"argocd/web/(argocd)", "argocd/self/(argocd)")
	shop := d("shop")
	plain := rs(shop, nil)
	pod := appObj("", "Pod", "shop", "web-1-a", kv{lInstance: "other"}, nil, ref(plain))
	expect(t, "owner over the instance label", answers(gitops.Config{InstanceLabel: lInstance}, readAll(), shop, plain, pod),
		"argocd/shop/(argocd)", "argocd/shop/(argocd)", "argocd/shop/(argocd)")
	expect(t, "owner over Helm", answers(gitops.Config{}, readAll(), shop, rs(shop, helmAnn("other", "shop"))),
		"argocd/shop/(argocd)", "argocd/shop/(argocd)")

	res := &rgResources{deployments: []appsv1.Deployment{
		{ObjectMeta: appMeta("a", kv{lManagedBy: "Helm", lInstance: "web"}, nil)},
		{ObjectMeta: appMeta("b", nil, helmAnn("web", "shop"))},
	}}
	nodes, _ := shopGraph(res, "app", false)
	expectKeys(t, nodes, kv{"Deployment/shop/a": "shop/web", "Deployment/shop/b": "shop/web"})
	names := graphGroupNames(nodes)
	if name, _ := names["shop/web"].(map[string]interface{}); len(names) != 1 || name["source"] != "helm" {
		t.Errorf("names = %v", names)
	}
}

// Two objects of one key named in two ways each keep their own, also when the index answers again from what it kept.
func TestAppOfOneKeyTwoSources(t *testing.T) {
	labelled := appObj("apps", "Deployment", "shop", "a", kv{lManagedBy: "Helm", lInstance: "web"}, nil)
	released := appObj("apps", "Deployment", "shop", "b", nil, helmAnn("web", "shop"))
	expect(t, "one key, two sources", answers(gitops.Config{}, readAll(), labelled, released, labelled, released),
		"shop/web(instance)", "shop/web(helm)", "shop/web(instance)", "shop/web(helm)")
}

func TestHPAAndOwnerHelpers(t *testing.T) {
	h := &autoscalingv2.HorizontalPodAutoscaler{ObjectMeta: metav1.ObjectMeta{Namespace: "s", Name: "h"},
		Spec: autoscalingv2.HorizontalPodAutoscalerSpec{ScaleTargetRef: autoscalingv2.CrossVersionObjectReference{Kind: "Deployment", Name: "web"}}}
	if got := *hpaAppObject(h).target; got != (gitops.Owner{Group: "apps", Kind: "Deployment", Namespace: "s", Name: "web"}) {
		t.Errorf("target without an apiVersion: %+v", got)
	}
	yes := true
	got := appOwners("s", []metav1.OwnerReference{{APIVersion: "v1", Kind: "ConfigMap", Name: "a"}, {APIVersion: "apps/v1", Kind: "Deployment", Name: "b", Controller: &yes}})
	if len(got) != 2 || got[0].Name != "b" || got[0].Group != "apps" {
		t.Errorf("owners, controller first: %+v", got)
	}
}
