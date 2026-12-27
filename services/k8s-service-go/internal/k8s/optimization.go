package k8s

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"regexp"
	"sort"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/anomaly"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// OptimizationRow is one container of one workload: what its pods ask for,
// what they used over the window, and the request that usage suggests
// (CPU = 95th percentile, memory = peak + 15%, as Robusta KRR's simple
// strategy sizes them). Requests and limits are 0 when unset.
type OptimizationRow struct {
	Kind              string   `json:"kind"`
	Namespace         string   `json:"namespace"`
	Name              string   `json:"name"`
	Container         string   `json:"container"`
	Pods              int      `json:"pods"`
	CPURequestM       int64    `json:"cpu_request_m"`
	CPULimitM         int64    `json:"cpu_limit_m"`
	CPUUsageM         *int64   `json:"cpu_usage_m,omitempty"`
	CPURecommendM     *int64   `json:"cpu_recommend_m,omitempty"`
	MemRequestBytes   int64    `json:"mem_request_bytes"`
	MemLimitBytes     int64    `json:"mem_limit_bytes"`
	MemUsageBytes     *int64   `json:"mem_usage_bytes,omitempty"`
	MemRecommendBytes *int64   `json:"mem_recommend_bytes,omitempty"`
	Flags             []string `json:"flags"`
	// APIVersion is the workload's, so a Kind two groups serve opens the right object.
	APIVersion string `json:"api_version,omitempty"`
	// With an OpenCost in the cluster (Pricing set): what the row's requests
	// cost a month and what its recommendation would save (cost.go).
	CostMonthUSD   *float64 `json:"cost_month_usd,omitempty"`
	SavingMonthUSD *float64 `json:"saving_month_usd,omitempty"`
}

// OptimizationResult: Source says where the usage came from — "prometheus"
// (percentile/peak over WindowHours), "metrics-server" (one instant sample)
// or "none". Pricing is set when the cluster has an OpenCost.
type OptimizationResult struct {
	Namespace   string             `json:"namespace"`
	WindowHours int                `json:"window_hours"`
	Source      string             `json:"source"`
	GeneratedAt string             `json:"generated_at"`
	Rows        []OptimizationRow  `json:"rows"`
	Totals      OptimizationTotals `json:"totals"`
	Pricing     *CostUnitPrices    `json:"pricing,omitempty"`
	// PricingUnread: an OpenCost is there but its prices could not be read, so the rows carry no cost.
	PricingUnread bool `json:"pricing_unread,omitempty"`
	// ResizeKinds are the row kinds "Apply without restart" takes (POST …/optimization/resize).
	ResizeKinds []string `json:"resize_kinds"`
	// StoreRefused: the metrics store is not read for this person (cluster.ErrSharedStoreNoValue), which the screen says.
	StoreRefused bool `json:"store_refused,omitempty"`
	// StoreFailed: the metrics store did not answer, so the usage is metrics-server's or none.
	StoreFailed bool `json:"store_failed,omitempty"`
	// StoreFailedReason: why, without the store's addresses.
	StoreFailedReason string `json:"store_failed_reason,omitempty"`
	// StoreMixesClusters: the store's series carry several cluster values and this cluster has none of its own, so the
	// usage may be another cluster's.
	StoreMixesClusters bool `json:"store_mixes_clusters,omitempty"`
}

// OptimizationTotals sums requests and recommendations over all pods of the rows.
type OptimizationTotals struct {
	Pods              int   `json:"pods"`
	CPURequestM       int64 `json:"cpu_request_m"`
	CPURecommendM     int64 `json:"cpu_recommend_m"`
	MemRequestBytes   int64 `json:"mem_request_bytes"`
	MemRecommendBytes int64 `json:"mem_recommend_bytes"`
	// Unmeasured is the rows without usage: their recommendation totals count them at their requests (nothing to
	// change on no data), so the two totals compare the same pods.
	Unmeasured     int      `json:"unmeasured_rows"`
	CostMonthUSD   *float64 `json:"cost_month_usd,omitempty"`
	SavingMonthUSD *float64 `json:"saving_month_usd,omitempty"`
}

const (
	sourcePrometheus    = "prometheus"
	sourceMetricsServer = "metrics-server"
	sourceNone          = "none"

	cpuMinRecommendM     = 10
	memMinRecommendBytes = 100 << 20
	memHeadroom          = 1.15
)

type usageKey struct{ pod, container string }

type usageSample struct {
	cpuM     int64
	memBytes int64
	hasCPU   bool
	hasMem   bool
}

// CollectOptimization sizes the running pods of a namespace against their usage.
func (s *Service) CollectOptimization(ctx context.Context, namespace string, windowHours int) (*OptimizationResult, error) {
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return nil, errNotLoaded
	}
	owner, err := s.workloadOwner(ctx, namespace)
	if err != nil {
		return nil, err
	}

	usage, source, storeRefused, storeFailed, storeFailedReason := map[usageKey]usageSample{}, sourceNone, false, false, ""
	mixed := false
	if s.PrometheusAvailable(ctx) {
		// bounded: a store behind the API server's proxy has no limit of its own, and one at a URL takes the whole read's
		storeCtx, cancel := context.WithTimeout(ctx, optimizationStoreLimit)
		usage, mixed, err = s.prometheusUsage(storeCtx, namespace, windowHours)
		late := storeCtx.Err() != nil
		cancel()
		// a store this person is not read leaves the table with metrics-server's numbers, as a cluster without one
		storeRefused = errors.Is(err, cluster.ErrSharedStoreNoValue)
		// so does a store that cannot be read, saying why; a refusal of the person stays one
		storeFailed = err != nil && (late || errors.Is(err, ErrPrometheusUpstream)) && ctx.Err() == nil
		if storeFailed {
			storeFailedReason = response.Public(err)
			slog.Warn("optimization: the metrics store could not be read, reading metrics-server", "namespace", namespace, "err", err)
		} else if err != nil && !storeRefused {
			return nil, err
		}
		if len(usage) > 0 {
			source = sourcePrometheus
		}
	}
	if source == sourceNone {
		usage, err = s.metricsServerUsage(ctx, namespace)
		if err != nil {
			return nil, err
		}
		if len(usage) > 0 {
			source = sourceMetricsServer
		}
	}

	// the pods a page at a time into the rows (the whole namespace in one list took k8s-service past 512 Mi)
	acc := newOptimizationAcc(owner, usage)
	if err := eachPod(ctx, cs.CoreV1(), namespace, metav1.ListOptions{}, acc.add); err != nil {
		return nil, fmt.Errorf("list pods: %w", err)
	}
	// names alone do not say a pod that is gone was this cluster's, when the store holds several
	if source == sourcePrometheus && !mixed {
		acc.addEarlier()
	}
	rows := acc.rows()
	res := &OptimizationResult{Namespace: namespace, WindowHours: windowHours, Source: source, StoreRefused: storeRefused, StoreFailed: storeFailed, StoreFailedReason: storeFailedReason, StoreMixesClusters: mixed && source == sourcePrometheus, GeneratedAt: time.Now().UTC().Format(time.RFC3339), Rows: rows, Totals: optimizationTotals(rows)}
	res.ResizeKinds = ResizeKinds()
	prices, err := s.costUnitPricesForCtx(ctx, windowHours)
	res.PricingUnread = err != nil
	applyCostPricing(res, prices)
	return res, nil
}

// optimizationTotals adds the rows up: the requests of every pod, and the recommendations of the same pods, a row
// without usage at its requests (nothing to change on no data) and counted in Unmeasured.
func optimizationTotals(rows []OptimizationRow) OptimizationTotals {
	var t OptimizationTotals
	for _, r := range rows {
		n := int64(r.Pods)
		t.Pods += r.Pods
		t.CPURequestM += r.CPURequestM * n
		t.MemRequestBytes += r.MemRequestBytes * n
		if r.CPURecommendM == nil || r.MemRecommendBytes == nil {
			t.Unmeasured++
		}
		if r.CPURecommendM != nil {
			t.CPURecommendM += *r.CPURecommendM * n
		} else {
			t.CPURecommendM += r.CPURequestM * n
		}
		if r.MemRecommendBytes != nil {
			t.MemRecommendBytes += *r.MemRecommendBytes * n
		} else {
			t.MemRecommendBytes += r.MemRequestBytes * n
		}
	}
	return t
}

// optimizationStoreLimit bounds the metrics store's two reads, so that one that never answers leaves time for
// metrics-server's. Swapped in tests.
var optimizationStoreLimit = PromReadLimit

// workloadOwner maps a pod to the workload it belongs to: ReplicaSets fold
// into their Deployment, Jobs into their CronJob, anything else keeps its
// controller; a bare pod and a static (Node-owned mirror) pod are their own "Pod". The owner's apiVersion comes
// along: an owner of another group with the same Kind and name is another workload.
func (s *Service) workloadOwner(ctx context.Context, namespace string) (func(corev1.Pod) (string, string, string), error) {
	cs := s.clientsetCtx(ctx)
	rsList, err := cs.AppsV1().ReplicaSets(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, fmt.Errorf("list replicasets: %w", err)
	}
	jobList, err := cs.BatchV1().Jobs(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, fmt.Errorf("list jobs: %w", err)
	}
	parent := map[string][3]string{}
	for _, rs := range rsList.Items {
		if c := metav1.GetControllerOf(&rs); c != nil {
			parent["ReplicaSet/"+rs.Name] = [3]string{c.Kind, c.Name, c.APIVersion}
		}
	}
	for _, j := range jobList.Items {
		if c := metav1.GetControllerOf(&j); c != nil {
			parent["Job/"+j.Name] = [3]string{c.Kind, c.Name, c.APIVersion}
		}
	}
	return func(p corev1.Pod) (string, string, string) {
		c := metav1.GetControllerOf(&p)
		if c == nil || c.Kind == "Node" {
			return "Pod", p.Name, "v1"
		}
		if up, ok := parent[c.Kind+"/"+c.Name]; ok {
			return up[0], up[1], up[2]
		}
		return c.Kind, c.Name, c.APIVersion
	}, nil
}

// optimizationRows groups the running pods' containers by workload and
// container name, keeps the largest request/limit seen and the heaviest
// usage sample across the pods, and flags and sizes each row.
func optimizationRows(pods []corev1.Pod, owner func(corev1.Pod) (string, string, string), usage map[usageKey]usageSample) []OptimizationRow {
	a := newOptimizationAcc(owner, usage)
	for i := range pods {
		a.add(&pods[i])
	}
	return a.rows()
}

// optimizationAcc folds pods into the rows one at a time, so the namespace can be read a page at a time.
type optimizationAcc struct {
	owner func(corev1.Pod) (string, string, string)
	usage map[usageKey]usageSample
	byKey map[string]*optimizationRowAcc
	order []string
	// listed: every pod the namespace lists, whose usage is its own workload's or nobody's
	listed map[string]bool
	// ended: per row, the memory peak of the listed pods that no longer run
	ended map[string]usageSample
}

type optimizationRowAcc struct {
	row  OptimizationRow
	pods map[string]bool
	use  usageSample
}

func newOptimizationAcc(owner func(corev1.Pod) (string, string, string), usage map[usageKey]usageSample) *optimizationAcc {
	return &optimizationAcc{owner: owner, usage: usage, byKey: map[string]*optimizationRowAcc{}, listed: map[string]bool{}, ended: map[string]usageSample{}}
}

// earlierPodKinds are the workloads whose pods' names say they were its own once they are gone.
var earlierPodKinds = map[string]bool{"Deployment": true, "StatefulSet": true, "DaemonSet": true, "CronJob": true}

// addEarlier folds into the rows the memory peak of earlier pods (a rollout's, a CronJob's earlier runs): those still
// listed by their owner, those gone into the one workload whose names they have, a name two workloads could have given
// left out. CPU stays that of the running pods: a short-lived pod's p95 is what it used while starting.
func (o *optimizationAcc) addEarlier() {
	type named struct {
		row *optimizationRowAcc
		re  *regexp.Regexp
	}
	byContainer := map[string][]named{}
	for _, key := range o.order {
		a := o.byKey[key]
		if !earlierPodKinds[a.row.Kind] {
			continue
		}
		w := anomaly.Workload{Kind: a.row.Kind, Name: a.row.Name}
		if re, err := regexp.Compile("^(?:" + w.PodPattern() + ")$"); err == nil {
			byContainer[a.row.Container] = append(byContainer[a.row.Container], named{a, re})
		}
	}
	for k, u := range o.usage {
		if o.listed[k.pod] {
			continue
		}
		var of *optimizationRowAcc
		n := 0
		for _, c := range byContainer[k.container] {
			if c.re.MatchString(k.pod) {
				of, n = c.row, n+1
			}
		}
		if n == 1 {
			of.use.heaviest(u.memory())
		}
	}
	for key, u := range o.ended {
		if a := o.byKey[key]; a != nil {
			a.use.heaviest(u)
		}
	}
}

// memory is u's memory figure alone.
func (u usageSample) memory() usageSample {
	return usageSample{memBytes: u.memBytes, hasMem: u.hasMem}
}

// heaviest keeps the larger of each of u's and v's figures.
func (u *usageSample) heaviest(v usageSample) {
	if v.hasCPU && (!u.hasCPU || v.cpuM > u.cpuM) {
		u.cpuM, u.hasCPU = v.cpuM, true
	}
	if v.hasMem && (!u.hasMem || v.memBytes > u.memBytes) {
		u.memBytes, u.hasMem = v.memBytes, true
	}
}

func (o *optimizationAcc) add(p *corev1.Pod) {
	o.listed[p.Name] = true
	ended := p.Status.Phase == corev1.PodSucceeded || p.Status.Phase == corev1.PodFailed
	if p.Status.Phase != corev1.PodRunning && !ended {
		return
	}
	kind, name, apiVersion := o.owner(*p)
	for _, c := range p.Spec.Containers {
		key := kind + "/" + apiGroup(apiVersion) + "/" + name + "/" + c.Name
		if u, ok := o.usage[usageKey{p.Name, c.Name}]; ok && ended {
			have := o.ended[key]
			have.heaviest(u.memory())
			o.ended[key] = have
		}
		if ended {
			continue
		}
		a, ok := o.byKey[key]
		if !ok {
			a = &optimizationRowAcc{row: OptimizationRow{Kind: kind, APIVersion: apiVersion, Namespace: p.Namespace, Name: name, Container: c.Name}, pods: map[string]bool{}}
			o.byKey[key] = a
			o.order = append(o.order, key)
		}
		a.pods[p.Name] = true
		a.row.CPURequestM = maxInt64(a.row.CPURequestM, c.Resources.Requests.Cpu().MilliValue())
		a.row.CPULimitM = maxInt64(a.row.CPULimitM, c.Resources.Limits.Cpu().MilliValue())
		a.row.MemRequestBytes = maxInt64(a.row.MemRequestBytes, c.Resources.Requests.Memory().Value())
		a.row.MemLimitBytes = maxInt64(a.row.MemLimitBytes, c.Resources.Limits.Memory().Value())
		if u, ok := o.usage[usageKey{p.Name, c.Name}]; ok {
			a.use.heaviest(u)
		}
	}
}

func (o *optimizationAcc) rows() []OptimizationRow {
	rows := make([]OptimizationRow, 0, len(o.order))
	for _, key := range o.order {
		a := o.byKey[key]
		r := a.row
		r.Pods = len(a.pods)
		r.Flags = []string{}
		if r.CPURequestM == 0 {
			r.Flags = append(r.Flags, "no_cpu_request")
		}
		if r.MemRequestBytes == 0 {
			r.Flags = append(r.Flags, "no_mem_request")
		}
		if r.MemLimitBytes == 0 {
			r.Flags = append(r.Flags, "no_mem_limit")
		}
		if a.use.hasCPU {
			u, rec := a.use.cpuM, recommendCPU(a.use.cpuM)
			r.CPUUsageM, r.CPURecommendM = &u, &rec
			switch {
			case r.CPURequestM > 0 && u > r.CPURequestM:
				r.Flags = append(r.Flags, "cpu_under")
			case r.CPURequestM >= 2*rec && r.CPURequestM-rec >= 50:
				r.Flags = append(r.Flags, "cpu_over")
			}
		}
		if a.use.hasMem {
			u, rec := a.use.memBytes, recommendMem(a.use.memBytes)
			r.MemUsageBytes, r.MemRecommendBytes = &u, &rec
			switch {
			case r.MemRequestBytes > 0 && u > r.MemRequestBytes:
				r.Flags = append(r.Flags, "mem_under")
			case r.MemRequestBytes >= 2*rec && r.MemRequestBytes-rec >= 64<<20:
				r.Flags = append(r.Flags, "mem_over")
			}
		}
		rows = append(rows, r)
	}
	// Largest reclaimable CPU first, then memory, then name.
	waste := func(r OptimizationRow) (int64, int64) {
		var c, m int64
		if r.CPURecommendM != nil && r.CPURequestM > *r.CPURecommendM {
			c = (r.CPURequestM - *r.CPURecommendM) * int64(r.Pods)
		}
		if r.MemRecommendBytes != nil && r.MemRequestBytes > *r.MemRecommendBytes {
			m = (r.MemRequestBytes - *r.MemRecommendBytes) * int64(r.Pods)
		}
		return c, m
	}
	sort.SliceStable(rows, func(i, j int) bool {
		ci, mi := waste(rows[i])
		cj, mj := waste(rows[j])
		if ci != cj {
			return ci > cj
		}
		if mi != mj {
			return mi > mj
		}
		return rows[i].Kind+rows[i].Name+rows[i].Container < rows[j].Kind+rows[j].Name+rows[j].Container
	})
	return rows
}

// recommendCPU: the 95th-percentile millicores, rounded up to 5m, at least 10m.
func recommendCPU(p95M int64) int64 {
	rec := (p95M + 4) / 5 * 5
	if rec < cpuMinRecommendM {
		rec = cpuMinRecommendM
	}
	return rec
}

// recommendMem: peak + 15%, rounded up to 1Mi, at least 100Mi.
func recommendMem(peakBytes int64) int64 {
	rec := int64(math.Ceil(float64(peakBytes)*memHeadroom/float64(1<<20))) << 20
	if rec < memMinRecommendBytes {
		rec = memMinRecommendBytes
	}
	return rec
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

// prometheusUsage reads cAdvisor series over the window: CPU p95 of the
// 5-minute rate, memory peak of the working set, per pod and container. mixed says the series carry more than one value
// of the cluster label although no value of this cluster narrows them (a URL store registered without one).
func (s *Service) prometheusUsage(ctx context.Context, namespace string, windowHours int) (out map[usageKey]usageSample, mixed bool, err error) {
	by, label := "pod, container", ""
	if src := s.getPromSource(ctx); src != nil && src.ext != nil && src.ext.labelValue == "" {
		label = src.ext.clusterLabelName()
		by = label + ", " + by
	}
	clusters := map[string]bool{}
	add := func(r PrometheusQueryResult, u usageSample) {
		// a series without the label is a group of its own: another cluster's that does not name itself
		if label != "" {
			v, _ := r.Metric[label].(string)
			clusters[v] = true
		}
		k := usageKey{fmt.Sprint(r.Metric["pod"]), fmt.Sprint(r.Metric["container"])}
		have := out[k]
		have.heaviest(u)
		out[k] = have
	}
	sel := fmt.Sprintf(`{namespace=%q, container!="", container!="POD"}`, namespace)
	cpuQ := fmt.Sprintf(`max by (%s) (quantile_over_time(0.95, rate(container_cpu_usage_seconds_total%s[5m])[%dh:1m]))`, by, sel, windowHours)
	memQ := fmt.Sprintf(`max by (%s) (max_over_time(container_memory_working_set_bytes%s[%dh]))`, by, sel, windowHours)
	out = map[usageKey]usageSample{}
	cpu, err := s.PrometheusQuery(ctx, cpuQ)
	if err != nil {
		return nil, false, fmt.Errorf("prometheus cpu usage: %w", err)
	}
	for _, r := range cpu {
		add(r, usageSample{cpuM: int64(math.Ceil(r.Value * 1000)), hasCPU: true})
	}
	mem, err := s.PrometheusQuery(ctx, memQ)
	if err != nil {
		return nil, false, fmt.Errorf("prometheus memory usage: %w", err)
	}
	for _, r := range mem {
		add(r, usageSample{memBytes: int64(r.Value), hasMem: true})
	}
	return out, len(clusters) > 1, nil
}

// metricsServerUsage reads one instant sample per container from metrics.k8s.io.
func (s *Service) metricsServerUsage(ctx context.Context, namespace string) (map[usageKey]usageSample, error) {
	items, err := s.GetPodMetrics(ctx, namespace)
	if err != nil {
		if strings.Contains(err.Error(), "could not find the requested resource") {
			return map[usageKey]usageSample{}, nil
		}
		return nil, err
	}
	out := map[usageKey]usageSample{}
	for _, it := range items {
		pod := mapStr(it, "name")
		for _, c := range mapList(it, "containers") {
			out[usageKey{pod, mapStr(c, "name")}] = usageSample{
				cpuM: cpuToNanoCores(mapStr(c, "cpu")) / 1_000_000, memBytes: memoryToBytes(mapStr(c, "memory")), hasCPU: true, hasMem: true,
			}
		}
	}
	return out, nil
}
