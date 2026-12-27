package k8s

import (
	"context"
	"reflect"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func optPod(name, ownerKind, ownerName, container string, phase corev1.PodPhase, req, lim corev1.ResourceList) corev1.Pod {
	ctrl := true
	p := corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "ns"},
		Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: container, Resources: corev1.ResourceRequirements{Requests: req, Limits: lim}}}},
		Status:     corev1.PodStatus{Phase: phase},
	}
	if ownerKind != "" {
		p.OwnerReferences = []metav1.OwnerReference{{Kind: ownerKind, Name: ownerName, Controller: &ctrl}}
	}
	return p
}

func rl(cpu, mem string) corev1.ResourceList {
	out := corev1.ResourceList{}
	if cpu != "" {
		out[corev1.ResourceCPU] = resource.MustParse(cpu)
	}
	if mem != "" {
		out[corev1.ResourceMemory] = resource.MustParse(mem)
	}
	return out
}

func testOwner(p corev1.Pod) (string, string, string) {
	c := metav1.GetControllerOf(&p)
	if c == nil || c.Kind == "Node" {
		return "Pod", p.Name, "v1"
	}
	if c.Kind == "ReplicaSet" {
		return "Deployment", "web", "apps/v1"
	}
	return c.Kind, c.Name, c.APIVersion
}

func TestOptimizationRows(t *testing.T) {
	pods := []corev1.Pod{
		optPod("web-abc-1", "ReplicaSet", "web-abc", "app", corev1.PodRunning, rl("500m", "512Mi"), rl("1", "1Gi")),
		optPod("web-abc-2", "ReplicaSet", "web-abc", "app", corev1.PodRunning, rl("500m", "512Mi"), rl("1", "1Gi")),
		optPod("db-0", "StatefulSet", "db", "postgres", corev1.PodRunning, rl("100m", "128Mi"), rl("", "")),
		optPod("bare", "", "", "sh", corev1.PodRunning, rl("", ""), rl("", "")),
		optPod("done", "Job", "once", "run", corev1.PodSucceeded, rl("1", "1Gi"), rl("1", "1Gi")),
	}
	usage := map[usageKey]usageSample{
		{"web-abc-1", "app"}: {cpuM: 40, memBytes: 200 << 20, hasCPU: true, hasMem: true},
		{"web-abc-2", "app"}: {cpuM: 55, memBytes: 180 << 20, hasCPU: true, hasMem: true},
		{"db-0", "postgres"}: {cpuM: 250, memBytes: 300 << 20, hasCPU: true, hasMem: true},
	}
	rows := optimizationRows(pods, testOwner, usage)
	if len(rows) != 3 {
		t.Fatalf("got %d rows: %+v", len(rows), rows)
	}
	web := rows[0]
	if web.Kind != "Deployment" || web.Name != "web" || web.Container != "app" || web.Pods != 2 {
		t.Fatalf("first row should be the over-provisioned web deployment: %+v", web)
	}
	if web.CPURequestM != 500 || web.CPULimitM != 1000 || web.MemRequestBytes != 512<<20 || web.MemLimitBytes != 1<<30 {
		t.Errorf("web requests/limits: %+v", web)
	}
	if *web.CPUUsageM != 55 || *web.CPURecommendM != 55 || *web.MemUsageBytes != 200<<20 || *web.MemRecommendBytes != 230<<20 {
		t.Errorf("web usage/recommend: cpu %d→%d mem %d→%d", *web.CPUUsageM, *web.CPURecommendM, *web.MemUsageBytes>>20, *web.MemRecommendBytes>>20)
	}
	if !reflect.DeepEqual(web.Flags, []string{"cpu_over", "mem_over"}) {
		t.Errorf("web flags = %v", web.Flags)
	}
	// No reclaimable request on the other two: ordered by kind/name.
	bare := rows[1]
	if bare.Kind != "Pod" || bare.Name != "bare" || bare.CPUUsageM != nil || !reflect.DeepEqual(bare.Flags, []string{"no_cpu_request", "no_mem_request", "no_mem_limit"}) {
		t.Errorf("bare: %+v", bare)
	}
	db := rows[2]
	if db.Kind != "StatefulSet" || !reflect.DeepEqual(db.Flags, []string{"no_mem_limit", "cpu_under", "mem_under"}) {
		t.Errorf("db: %+v", db)
	}

	noUsage := optimizationRows(pods, testOwner, map[usageKey]usageSample{})
	for _, r := range noUsage {
		if r.CPUUsageM != nil || r.CPURecommendM != nil || r.MemUsageBytes != nil || r.MemRecommendBytes != nil {
			t.Errorf("without usage no row should carry usage or recommendations: %+v", r)
		}
	}
}

func TestRecommendRounding(t *testing.T) {
	for in, want := range map[int64]int64{0: 10, 3: 10, 11: 15, 55: 55, 56: 60} {
		if got := recommendCPU(in); got != want {
			t.Errorf("recommendCPU(%d) = %d, want %d", in, got, want)
		}
	}
	if got := recommendMem(10 << 20); got != 100<<20 {
		t.Errorf("recommendMem(10Mi) = %dMi, want 100Mi", got>>20)
	}
	if got := recommendMem(200 << 20); got != 230<<20 {
		t.Errorf("recommendMem(200Mi) = %dMi, want 230Mi", got>>20)
	}
	if got := recommendMem(1<<30 + 1); got != 1178<<20 {
		t.Errorf("recommendMem(1Gi+1) = %dMi, want 1178Mi", got>>20)
	}
}

// The totals compare the same pods: a row without usage counts at its requests in the recommendation too (nothing
// to change on no data) and is counted as unmeasured, instead of dropping out of one side only.
func TestOptimizationTotals_SamePodsOnBothSides(t *testing.T) {
	rows := []OptimizationRow{
		{Pods: 2, CPURequestM: 500, MemRequestBytes: 512 << 20, CPURecommendM: ptrTo[int64](55), MemRecommendBytes: ptrTo[int64](230 << 20)},
		{Pods: 1, CPURequestM: 300, MemRequestBytes: 256 << 20},                                  // no usage
		{Pods: 3, CPURequestM: 100, MemRequestBytes: 128 << 20, CPURecommendM: ptrTo[int64](40)}, // CPU only
	}
	got := optimizationTotals(rows)
	want := OptimizationTotals{
		Pods: 6, CPURequestM: 2*500 + 300 + 3*100, MemRequestBytes: 2*(512<<20) + 256<<20 + 3*(128<<20),
		CPURecommendM: 2*55 + 300 + 3*40, MemRecommendBytes: 2*(230<<20) + 256<<20 + 3*(128<<20), Unmeasured: 2,
	}
	if got != want {
		t.Fatalf("totals = %+v\nwant     %+v", got, want)
	}
}

// A metrics store refused to a person held to namespaces leaves the table with metrics-server's numbers, saying why.
func TestOptimizationWithoutARefusedMetricsStore(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	api := &listAPI{pods: []corev1.Pod{allocPod("ns", "p", "n1", corev1.PodRunning, allocBox("app", resourceList("cpu", "100m"), nil))}}
	s := api.serve(t)
	bundle := s.defaultBundle.Load()
	_, bundle.promSvc = promSourceFromInfo(cluster.Info{ID: bundle.id, PrometheusService: "monitoring/thanos-query:9090", PrometheusClusterLabel: "alpha"})
	bundle.prom, s.promQ = &promCache{}, newPromQueryCache(0)
	ctx := WithPromNamespaces(context.Background(), []string{"ns"})
	res, err := s.CollectOptimization(ctx, "ns", 24)
	if err != nil {
		t.Fatal(err)
	}
	if !res.StoreRefused || res.Source == sourcePrometheus || len(res.Rows) != 1 {
		t.Errorf("refused %v source %q rows %d", res.StoreRefused, res.Source, len(res.Rows))
	}
}

// The usage of a workload's earlier pods counts, so a table read just after a rollout does not size from minutes of
// use; a pod of another workload whose name starts the same, or one still listed, is not taken.
func TestOptimizationRowsCountEarlierPodsOfTheWorkload(t *testing.T) {
	pods := []corev1.Pod{
		optPod("web-7d9f8b6c5d-x2x4k", "Deployment", "web", "app", corev1.PodRunning, rl("500m", "512Mi"), nil),
		optPod("web-db-0", "StatefulSet", "web-db", "app", corev1.PodRunning, rl("500m", "512Mi"), nil),
	}
	usage := map[usageKey]usageSample{
		{"web-7d9f8b6c5d-x2x4k", "app"}: {cpuM: 10, memBytes: 100 << 20, hasCPU: true, hasMem: true},
		{"web-6c5b4d7f9b-q8m2z", "app"}: {cpuM: 300, memBytes: 400 << 20, hasCPU: true, hasMem: true},
		{"web-v2-q8m2z", "app"}:         {cpuM: 900, memBytes: 900 << 20, hasCPU: true, hasMem: true},
		{"web-db-0", "app"}:             {cpuM: 800, memBytes: 800 << 20, hasCPU: true, hasMem: true},
	}
	a := newOptimizationAcc(testOwner, usage)
	for i := range pods {
		a.add(&pods[i])
	}
	a.addEarlier()
	for _, r := range a.rows() {
		if r.Name == "web" && (r.Pods != 1 || *r.CPUUsageM != 300 || *r.MemUsageBytes != 400<<20) {
			t.Errorf("web: pods %d cpu %d mem %dMi", r.Pods, *r.CPUUsageM, *r.MemUsageBytes>>20)
		}
	}
}
