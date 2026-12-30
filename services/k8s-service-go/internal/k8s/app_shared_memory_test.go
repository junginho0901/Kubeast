package k8s

import (
	"context"
	"fmt"
	"maps"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// appCopied is objects with nothing shared with them.
func appCopied(objects []appObject) []appObject {
	out := slices.Clone(objects)
	for i := range out {
		o := &out[i]
		o.Annotations, o.Labels, o.template = maps.Clone(o.Annotations), maps.Clone(o.Labels), maps.Clone(o.template)
		o.owners, o.claims = slices.Clone(o.owners), slices.Clone(o.claims)
		if o.marks != nil {
			marks := *o.marks
			o.marks = &marks
		}
	}
	return out
}

// T18: one bundle used by many at once is after them what it was.
func TestAppSharedBundleIsNotWritten(t *testing.T) {
	var ten []string
	for i := range appNamespaceLists {
		ten = append(ten, fmt.Sprintf("ns-%02d", i))
	}
	a := &appShare{c: appCluster{items: appShareItems(append([]string{"shop"}, ten...)...)}}
	a.c.items["secrets"] = []string{`{"metadata":{"namespace":"shop","name":"sh.helm.release.v1.web.v1","labels":{"app.kubernetes.io/name":"web","owner":"helm","name":"web"}}}`}
	a.c.items["configmaps"] = []string{appJSON("shop", "settings", "")}
	legacy := `{"metadata":{"namespace":"shop","name":"legacy-abc","labels":{"app.kubernetes.io/name":"web"},"ownerReferences":[{"apiVersion":"apps/v1","kind":"Deployment","name":"web-shop","controller":true}]}}`
	a.c.items["replicasets"] = []string{legacy, strings.Replace(legacy, "legacy-abc", "legacy-def", 1)}
	lone := appRunningPod("shop", "legacy")
	lone.Name, lone.GenerateName, lone.Labels = "lone", "", nil
	s, b := a.service(t, lone)
	s.gitops = gitops.Config{TrackingAnnotation: gitops.DefaultTrackingAnnotation, InstanceLabel: "app.kubernetes.io/instance"}
	ctx := wideCaller("a@x")
	defer appReadsEnd(t)
	screens := []func(context.Context) error{
		func(ctx context.Context) error { _, err := s.GetApplications(ctx, nil, false); return err },
		func(context.Context) error {
			_, err := s.GetApplications(grantCaller("b@x", ten...), nil, false)
			return err
		},
		func(ctx context.Context) error {
			_, err := s.GetApplicationObjects(ctx, "shop/web", nil, false)
			return err
		},
		func(ctx context.Context) error {
			_, err := s.GetPodPageJSON(ctx, PodPageQuery{Limit: 50, App: "shop/web"})
			return err
		},
	}
	for _, screen := range screens {
		if err := screen(ctx); err != nil {
			t.Fatal(err)
		}
	}
	appReadsEnd(t)
	type held struct {
		b        *appBundle
		objects  []appObject
		sets     map[string][]appObject
		workload []appWorkload
	}
	var before []held
	b.apps.mu.Lock()
	places := slices.Collect(maps.Values(b.apps.places))
	b.apps.mu.Unlock()
	for _, p := range places {
		p.mu.Lock()
		kept := p.kept
		p.mu.Unlock()
		if kept == nil {
			continue
		}
		h := held{b: kept, objects: appCopied(kept.objects), workload: slices.Clone(kept.workloads), sets: map[string][]appObject{}}
		kept.mu.Lock()
		for ns, st := range kept.sets {
			<-st.done
			h.sets[ns] = appCopied(st.objects)
		}
		kept.mu.Unlock()
		before = append(before, h)
	}
	if len(before) == 0 || !slices.ContainsFunc(before, func(h held) bool { return len(h.sets) > 0 }) {
		t.Fatalf("%d bundles kept, none with ReplicaSets", len(before))
	}
	var wg sync.WaitGroup
	for range 5 {
		for _, screen := range screens {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if err := screen(ctx); err != nil {
					t.Error(err)
				}
			}()
		}
	}
	wg.Wait()
	appReadsEnd(t)
	for _, h := range before {
		if !reflect.DeepEqual(appCopied(h.b.objects), h.objects) || !reflect.DeepEqual(h.b.workloads, h.workload) {
			t.Errorf("bundle of %q was written", h.b.namespace)
		}
		for ns, was := range h.sets {
			if !reflect.DeepEqual(appCopied(h.b.sets[ns].objects), was) {
				t.Errorf("ReplicaSets of %q were written", ns)
			}
		}
		for _, o := range h.b.objects {
			if o.Kind == "Deployment" && o.Labels["owner"] != "" {
				t.Errorf("%s/%s has the Secret's label", o.Namespace, o.Name)
			}
		}
	}
}

// The sizes of the large cluster of the design (§5), each above what was counted. A limit is not raised to make this
// pass.
const (
	appBundleMaxBytes = 12_000_000
	appSetsMaxBytes   = 5_500_000
	appCutMaxBytes    = 22_000_000
	appRunCutMaxBytes = 14_500_000 // one set of each Deployment has pods, a tenth of the Jobs
)

// appSizeRead is the large cluster as a read for everyone holds it: 11,600 workloads with template labels, 8,000 other
// objects, every one marked, about four workloads to an application.
func appSizeRead(sets bool) *appRead {
	r := &appRead{labels: appPodLabelKeys(gitops.Config{InstanceLabel: "app.kubernetes.io/instance"}),
		track: gitops.DefaultTrackingAnnotation, left: map[string]map[string]bool{}, labelMaps: map[string]map[string]string{}}
	const namespaces = 200
	made := metav1.NewTime(time.Unix(1_790_000_000, 0))
	meta := func(kind, name string, i int) (metav1.ObjectMeta, map[string]string) {
		ns := fmt.Sprintf("ns%03d", i%namespaces)
		app := fmt.Sprintf("app%05d", (i%namespaces)*1000+i/namespaces/4)
		labels := map[string]string{"app": name, "app.kubernetes.io/instance": app, "app.kubernetes.io/name": app,
			"app.kubernetes.io/part-of": app}
		return metav1.ObjectMeta{Namespace: ns, Name: fmt.Sprintf("%s%05d", name, i), Labels: labels, CreationTimestamp: made,
			Annotations: map[string]string{gitops.DefaultTrackingAnnotation: fmt.Sprintf("%s:apps/%s:%s/%s%05d", app, kind, ns, name, i)}}, labels
	}
	owned := func(kind, name string) []metav1.OwnerReference {
		yes := true
		return []metav1.OwnerReference{{APIVersion: "apps/v1", Kind: kind, Name: name, Controller: &yes}}
	}
	template := func(labels map[string]string) corev1.PodTemplateSpec {
		return corev1.PodTemplateSpec{ObjectMeta: metav1.ObjectMeta{Labels: maps.Clone(labels)}}
	}
	if sets {
		for i := range 15_000 {
			m, _ := meta("ReplicaSet", "dep", i/3)
			m.Name += fmt.Sprintf("-%d", i%3)
			m.OwnerReferences = owned("Deployment", fmt.Sprintf("dep%05d", i/3))
			o := r.object("apps", "ReplicaSet", &m)
			r.addSet(&o)
		}
		return r
	}
	for i := range 5000 {
		m, l := meta("Deployment", "dep", i)
		r.deployment(&appsv1.Deployment{ObjectMeta: m, Spec: appsv1.DeploymentSpec{Template: template(l)}})
	}
	for i := range 500 {
		m, l := meta("StatefulSet", "sts", i)
		r.statefulSet(&appsv1.StatefulSet{ObjectMeta: m, Spec: appsv1.StatefulSetSpec{Template: template(l)}})
	}
	for i := range 100 {
		m, l := meta("DaemonSet", "ds", i)
		r.daemonSet(&appsv1.DaemonSet{ObjectMeta: m, Spec: appsv1.DaemonSetSpec{Template: template(l)}})
	}
	for i := range 1000 {
		m, l := meta("CronJob", "cron", i)
		r.cronJob(&batchv1.CronJob{ObjectMeta: m, Spec: batchv1.CronJobSpec{JobTemplate: batchv1.JobTemplateSpec{
			Spec: batchv1.JobSpec{Template: template(l)}}}})
	}
	for i := range 5000 {
		m, l := meta("Job", "job", i)
		r.job(&batchv1.Job{ObjectMeta: m, Spec: batchv1.JobSpec{Template: template(l)}})
	}
	for _, other := range []struct {
		group, kind, name string
		n                 int
	}{{"", "Service", "svc", 5000}, {"networking.k8s.io", "Ingress", "ing", 1000}, {"", "PersistentVolumeClaim", "pvc", 2000}} {
		for i := range other.n {
			m, _ := meta(other.kind, other.name, i)
			r.add(r.object(other.group, other.kind, &m), nil)
		}
	}
	return r
}

// T20: the size of what a read for everyone keeps.
func TestAppSharedMemory(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates a large cluster")
	}
	if !inOwnProcess(t) {
		return
	}
	appSizeRead(false) // the first allocations are not per object
	before := heapInUse()
	r := appSizeRead(false)
	objects, workloads := appValues(r.objects), appValues(r.workloads)
	r = nil
	bundle := heapInUse() - before
	if len(objects) != 19_600 || len(workloads) != 11_600 {
		t.Fatalf("%d objects, %d workloads", len(objects), len(workloads))
	}
	before = heapInUse()
	r = appSizeRead(true)
	replicaSets := appValues(r.replicaSets)
	r = nil
	sets := heapInUse() - before
	t.Logf("bundle %.1f MB, ReplicaSets %.1f MB", float64(bundle)/1e6, float64(sets)/1e6)
	if bundle > appBundleMaxBytes {
		t.Errorf("a bundle takes %d bytes, more than %d", bundle, appBundleMaxBytes)
	}
	if sets > appSetsMaxBytes {
		t.Errorf("the ReplicaSets take %d bytes, more than %d", sets, appSetsMaxBytes)
	}
	for _, c := range []struct {
		name string
		pods []*podRow
		max  uint64
	}{
		{"a large cut", appSizePods(replicaSets), appCutMaxBytes},
		{"a large cut of what runs", appSizeRunningPods(workloads, replicaSets), appRunCutMaxBytes},
	} {
		cut := appSizeCut(t, objects, workloads, replicaSets, c.pods)
		t.Logf("%s, %d owners of pods: %.1f MB", c.name, len(c.pods), float64(cut)/1e6)
		if cut > c.max {
			t.Errorf("%s takes %d bytes, more than %d", c.name, cut, c.max)
		}
	}
}

// appSizePods is one pod of each ReplicaSet whose name says no Deployment, so that the sets are read to place it.
func appSizePods(replicaSets []appObject) []*podRow {
	shared := &podShared{ownerGroup: "apps"}
	rows := make([]*podRow, len(replicaSets))
	for i := range replicaSets {
		rows[i] = appSizePod(shared, "ReplicaSet", replicaSets[i].Namespace, replicaSets[i].Name)
	}
	return rows
}

// appSizeRunningPods is one pod of each owner that runs some: one ReplicaSet of the three of each Deployment, each
// StatefulSet and DaemonSet, and 2000 Jobs.
func appSizeRunningPods(workloads []appWorkload, replicaSets []appObject) []*podRow {
	apps, batch := &podShared{ownerGroup: "apps"}, &podShared{ownerGroup: "batch"}
	var rows []*podRow
	for i := 0; i < len(replicaSets); i += 3 {
		rows = append(rows, appSizePod(apps, "ReplicaSet", replicaSets[i].Namespace, replicaSets[i].Name))
	}
	jobs := 0
	for _, w := range workloads {
		switch {
		case w.Kind == "StatefulSet" || w.Kind == "DaemonSet":
			rows = append(rows, appSizePod(apps, w.Kind, w.Namespace, w.Name))
		case w.Kind == "Job" && jobs < 2000:
			rows = append(rows, appSizePod(batch, w.Kind, w.Namespace, w.Name))
			jobs++
		}
	}
	return rows
}

func appSizePod(shared *podShared, kind, namespace, owner string) *podRow {
	return &podRow{name: owner + "-x", namespace: namespace, phase: "Running", status: "Running",
		ownerKind: kind, ownerName: owner, shared: shared, ready: 1, containers: 1}
}

// BenchmarkAppSizeRead is the building of the large cluster's objects.
func BenchmarkAppSizeRead(b *testing.B) {
	for b.Loop() {
		appSizeRead(false)
	}
}

// appSizeCut is what one list of every object holds beside the kept read, when its rows are made.
func appSizeCut(t *testing.T, objects []appObject, workloads []appWorkload, replicaSets []appObject, pods []*podRow) uint64 {
	t.Helper()
	s, b := (&appShare{}).service(t)
	s.gitops = gitops.Config{TrackingAnnotation: gitops.DefaultTrackingAnnotation, InstanceLabel: "app.kubernetes.io/instance"}
	ctx := wideCaller("a@x")
	list := func() *ApplicationList {
		out, err := s.GetApplications(ctx, nil, false)
		if err != nil {
			t.Fatal(err)
		}
		appReadsEnd(t)
		return out
	}
	list() // makes the place; the clients and what is asked once are not the cut's
	done := make(chan struct{})
	close(done)
	filled := 0
	for _, p := range b.apps.places {
		p.mu.Lock()
		if p.kept != nil {
			kept := p.kept
			kept.objects, kept.workloads, kept.pods = objects, workloads, pods
			kept.until = time.Now().Add(time.Hour)
			kept.sets = map[string]*appSets{"": {done: done, objects: replicaSets}}
			p.timer.Stop()
			filled++
		}
		p.mu.Unlock()
	}
	if filled != 1 {
		t.Fatalf("%d kept reads", filled)
	}
	list()
	before := heapInUse()
	var cut uint64
	appAnswerMade = func(held ...any) {
		cut = heapInUse() - before
		runtime.KeepAlive(held)
	}
	defer func() { appAnswerMade = nil }()
	if out := list(); out.ObjectsRead != len(objects) || len(out.Applications) == 0 {
		t.Fatalf("%d objects read, %d applications", out.ObjectsRead, len(out.Applications))
	}
	if cut == 0 {
		t.Fatal("the answer was not made")
	}
	return cut
}
