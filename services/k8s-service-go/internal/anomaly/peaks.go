package anomaly

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
)

// The metric checks with workload peaks (with_peaks, ai.anomalyWorkloadPeaks): the values are compared by the workload that
// owns the pods (a Deployment through its ReplicaSets, or the StatefulSet, DaemonSet or Job of the pod), so a rollout does
// not make a value look new; the throttled share is also read over five-minute stretches, and a stretch counts when the share
// stayed past its value over five minutes in a row; and the check's highest values and the limits that changed come with it.
const (
	// PeakSpan is the length of the stretch a peak is read over.
	PeakSpan = 5 * time.Minute
	// MaxHighest is how many of the highest values a normal check shows.
	MaxHighest = 3
	// MaxLimitChanges is how many changed limits an answer shows.
	MaxLimitChanges = 5

	windowPeak        = "peak"
	windowPeakBefore  = "peak_before"
	windowLimitNow    = "limit_now"
	windowLimitBefore = "limit_before"
	workloadLabel     = "workload"
	spanWindow        = "window"
	spanStretch       = "5 minutes"
	resourceCPU       = "cpu"
	resourceMemory    = "memory"
)

// Highest is one of the highest values of a check that found nothing: the target, its value, over what span it was
// read and the check's threshold.
type Highest struct {
	Check     string  `json:"check"`
	Target    string  `json:"target"`
	Value     float64 `json:"value"`
	Span      string  `json:"span"`
	Threshold float64 `json:"threshold"`
}

// LimitChange is a workload whose limit of a resource was another in the window before than at the window's end.
type LimitChange struct {
	Target   string `json:"target"`
	Resource string `json:"resource"`
	Before   string `json:"before"`
	Now      string `json:"now"`
}

// ownerOf is the query of each pod's workload, as series of pod and workload ("Kind/name") labelled over the window of
// length r that ends at the offset: a ReplicaSet's pod gets its Deployment (or the ReplicaSet's own owner), another pod
// its own owner. Only the owner that controls the pod counts: kube-state-metrics gives a pod one series for each of its
// owners, and a second series for the same pod would make the join many-to-many and fail the whole query. A pod with no owner, or a ReplicaSet with none, has no series, and its value keeps its pod.
func ownerOf(namespace, podMatch, r, offset string) string {
	own := `max by (namespace, pod, owner_name) (last_over_time(kube_pod_owner{namespace=` + promString(namespace) + podMatch + `,owner_kind="ReplicaSet",owner_is_controller="true"}[` + r + `]` + offset + `))`
	sets := `max by (namespace, replicaset, owner_kind, owner_name) (last_over_time(kube_replicaset_owner{namespace=` + promString(namespace) + `,owner_kind!~"|<none>",owner_is_controller="true"}[` + r + `]` + offset + `))`
	named := `label_replace(label_replace(label_replace(` + sets + `, "up_kind", "$1", "owner_kind", "(.+)"), "up_name", "$1", "owner_name", "(.+)"), "owner_name", "$1", "replicaset", "(.+)")`
	viaSet := `max by (pod, workload) (label_join(` + own + ` * on (namespace, owner_name) group_left (up_kind, up_name) ` + named + `, "workload", "/", "up_kind", "up_name"))`
	direct := `max by (pod, workload) (label_join(last_over_time(kube_pod_owner{namespace=` + promString(namespace) + podMatch +
		`,owner_kind!~"ReplicaSet|<none>",owner_is_controller="true"}[` + r + `]` + offset + `), "workload", "/", "owner_kind", "owner_name"))`
	return `(` + viaSet + ` or ` + direct + `)`
}

// withWorkload puts the workload label on each series of x (which has a pod label) whose pod has an owner; the others
// stay as they are.
func withWorkload(x, owner string) string {
	return `((` + x + `) * on (pod) group_left (workload) ` + owner + `) or ((` + x + `) unless on (pod) ` + owner + `)`
}

// peakStep is the step both of the peak's subqueries move by, whatever the window: a coarser outer step missed a rise shorter
// than the step.
const peakStep = time.Minute

// QueriesPeaks are the PromQL of the metric checks with workload values and peaks (with_peaks) over a window of length d.
// One query reads the window, the window before, the peak and the limits, told apart by WindowLabel.
func QueriesPeaks(namespace string, wl *Workload, d time.Duration) []Query {
	podMatch := wl.podMatcher()
	ns := `namespace=` + promString(namespace) + podMatch
	ctr := ns + `,container!=""`
	r := seconds(d)
	span := seconds(PeakSpan)
	step := seconds(peakStep)
	labelled := func(e, window string) string {
		return `label_replace(` + e + `, "` + WindowLabel + `", "` + window + `", "pod", ".*")`
	}
	limit := func(resource string) func(offset string) string {
		return func(offset string) string {
			return withWorkload(`sum by (pod) (kube_pod_container_resource_limits{`+ns+`,resource="`+resource+`"}`+offset+`)`,
				ownerOf(namespace, podMatch, r, offset))
		}
	}
	both := func(x func(offset string) string, peak func(offset string) string, limitExpr func(offset string) string) string {
		parts := []string{
			labelled(withWorkload(x(""), ownerOf(namespace, podMatch, r, "")), windowNow),
			labelled(withWorkload(x(" offset "+seconds(d)), ownerOf(namespace, podMatch, r, " offset "+seconds(d))), windowBefore),
		}
		if peak != nil {
			parts = append(parts, labelled(withWorkload(peak(""), ownerOf(namespace, podMatch, r, "")), windowPeak))
			before := " offset " + seconds(d)
			parts = append(parts, labelled(withWorkload(peak(before), ownerOf(namespace, podMatch, r, before)), windowPeakBefore))
		}
		if limitExpr != nil {
			parts = append(parts, labelled(limitExpr(""), windowLimitNow), labelled(limitExpr(" offset "+seconds(d)), windowLimitBefore))
		}
		return strings.Join(parts, " or ")
	}
	restarts := func(offset string) string {
		return `sum by (pod) (increase(kube_pod_container_status_restarts_total{` + ns + `}[` + r + `]` + offset + `))`
	}
	memory := func(offset string) string {
		return `max by (pod, container) (max_over_time(container_memory_working_set_bytes{` + ctr + `}[` + r + `]` + offset + `)) / ` +
			`max by (pod, container) (last_over_time(kube_pod_container_resource_limits{` + ns + `,resource="memory"}[` + r + `]` + offset + `) > 0)`
	}
	throttle := func(offset string) string {
		return `sum by (pod) (increase(container_cpu_cfs_throttled_periods_total{` + ctr + `}[` + r + `]` + offset + `)) / ` +
			`sum by (pod) (increase(container_cpu_cfs_periods_total{` + ctr + `}[` + r + `]` + offset + `) > 0)`
	}
	stretch := `sum by (pod) (increase(container_cpu_cfs_throttled_periods_total{` + ctr + `}[` + span + `])) / ` +
		`sum by (pod) (increase(container_cpu_cfs_periods_total{` + ctr + `}[` + span + `]) > 0)`
	peak := func(offset string) string {
		return `max_over_time(min_over_time((` + stretch + `)[` + span + `:` + step + `])[` + r + `:` + step + `]` + offset + `)`
	}
	return []Query{
		{Check: CheckRestarts, Expr: both(restarts, nil, nil)},
		{Check: CheckMemoryNearLimit, Expr: both(memory, nil, limit(resourceMemory))},
		{Check: CheckCPUThrottling, Expr: both(throttle, peak, limit(resourceCPU))},
	}
}

// peakKey is what a sample's value is kept under: its workload (a container of it, for the memory check), or its pod
// where it has no workload.
func peakKey(check string, labels map[string]string) (key, target string, ofWorkload bool) {
	if w := labels[workloadLabel]; w != "" {
		if check == CheckMemoryNearLimit {
			return "w:" + w + "/" + labels["container"], w + " container " + labels["container"], true
		}
		return "w:" + w, w, true
	}
	return "p:" + sampleKey(check, labels), sampleTarget(check, labels), false
}

func keepMax(m map[string]float64, key string, v float64) {
	if cur, ok := m[key]; !ok || v > cur {
		m[key] = v
	}
}

// FromMetricPeaks is FromMetric over the series of QueriesPeaks. A value is the highest of the workload's pods (of a pod
// with no workload, its own). A share counts as its window's value, or as the highest stretch of the window when that
// is more; the thresholds are those of FromMetric.
func FromMetricPeaks(check string, samples []Sample) CheckResult {
	now, before, peak, peakBefore := map[string]float64{}, map[string]float64{}, map[string]float64{}, map[string]float64{}
	limitNow, limitBefore := map[string]float64{}, map[string]float64{}
	targets := map[string]string{}
	// the restarts of a workload also count as the sum over its pods, each pod's count rounded first
	nowSum, beforeSum := map[string]float64{}, map[string]float64{}
	ofWorkload := map[string]bool{}
	// each workload's pods with the value they gave, to name the pods that made the value shown (Finding.pods)
	podNow, podPeak := map[string]map[string]float64{}, map[string]map[string]float64{}
	podBefore, podPeakBefore := map[string]map[string]float64{}, map[string]map[string]float64{}
	keepPod := func(m map[string]map[string]float64, key, pod string, v float64) {
		if pod == "" {
			return
		}
		if m[key] == nil {
			m[key] = map[string]float64{}
		}
		keepMax(m[key], pod, v)
	}
	for _, s := range samples {
		if !usable(s.Value) {
			continue
		}
		key, target, isWorkload := peakKey(check, s.Labels)
		switch s.Labels[WindowLabel] {
		case windowNow:
			keepMax(now, key, s.Value)
			targets[key] = target
			ofWorkload[key] = isWorkload
			if isWorkload {
				keepPod(podNow, key, s.Labels["pod"], s.Value)
			}
			if check == CheckRestarts {
				nowSum[key] += math.Round(s.Value)
			}
		case windowBefore:
			keepMax(before, key, s.Value)
			if isWorkload {
				keepPod(podBefore, key, s.Labels["pod"], s.Value)
			}
			if check == CheckRestarts {
				beforeSum[key] += math.Round(s.Value)
			}
		case windowPeak:
			keepMax(peak, key, s.Value)
			if isWorkload {
				keepPod(podPeak, key, s.Labels["pod"], s.Value)
			}
		case windowPeakBefore:
			keepMax(peakBefore, key, s.Value)
			if isWorkload {
				keepPod(podPeakBefore, key, s.Labels["pod"], s.Value)
			}
		case windowLimitNow:
			if s.Labels[workloadLabel] != "" {
				keepMax(limitNow, s.Labels[workloadLabel], s.Value)
			}
		case windowLimitBefore:
			if s.Labels[workloadLabel] != "" {
				keepMax(limitBefore, s.Labels[workloadLabel], s.Value)
			}
		}
	}
	switch {
	case len(now) == 0 && len(before) == 0:
		return CheckResult{Check: check, NotRun: NoSeries}
	case len(now) == 0:
		return CheckResult{Check: check, NotRun: NoSeriesNow}
	}
	keys := make([]string, 0, len(now))
	for k := range now {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return targets[keys[i]] < targets[keys[j]] })

	r := CheckResult{Check: check}
	var top []Highest
	for _, k := range keys {
		v := now[k]
		var b *float64
		if prev, ok := before[k]; ok {
			b = &prev
		}
		f := Finding{Check: check, Target: targets[k], Verdict: VerdictNormal}
		switch check {
		case CheckRestarts:
			f.pods = podsOver(podNow[k], func(v float64) bool { return math.Round(v) >= 1 })
			if ofWorkload[k] {
				f.perPod = true
				f.grewPods = podsGrew(podNow[k], podBefore[k], func(b *float64, v float64) bool {
					if b != nil {
						whole := math.Round(*b)
						b = &whole
					}
					return countAnomalous(b, math.Round(v))
				})
			}
			v = math.Round(v)
			if b != nil {
				whole := math.Round(*b)
				b = &whole
			}
			vSum := nowSum[k]
			var bSum *float64
			if s, ok := beforeSum[k]; ok {
				bSum = &s
			}
			if countAnomalous(bSum, vSum) || countAnomalous(b, v) {
				f.Verdict = VerdictAnomalous
			}
			compare(&f, bSum, vSum)
			spread := ofWorkload[k] && (vSum != v || (b != nil && bSum != nil && *bSum != *b))
			if spread {
				earlier := NoEarlier
				if b != nil && bSum != nil {
					earlier = fmt.Sprintf("%g in the window before (at most %g in one)", *bSum, *b)
				}
				f.Summary = fmt.Sprintf("%g restarts in the window over its pods (at most %g in one), %s", vSum, v, earlier)
			} else {
				f.Summary = fmt.Sprintf("%g restarts in the window, %s", vSum, earlierText(bSum, "%g in the window before"))
			}
		case CheckMemoryNearLimit, CheckCPUThrottling:
			threshold, span := ThrottleShare, spanWindow
			if check == CheckMemoryNearLimit {
				threshold = MemoryShare
			}
			whole := v
			f.pods = podsAtMax(podNow[k])
			ownNow, ownBefore := podNow[k], podBefore[k]
			if p, ok := peak[k]; ok && p > v {
				f.pods = podsAtMax(podPeak[k])
				ownNow, ownBefore = podsHighest(podNow[k], podPeak[k]), podsHighest(podBefore[k], podPeakBefore[k])
				v, span = p, spanStretch
				// a stretch is set against the window before's stretch, the same statistic, not its whole-window value
				if pb, ok := peakBefore[k]; ok && b != nil && pb > *b {
					b = &pb
				}
			}
			if ofWorkload[k] {
				f.perPod = true
				f.grewPods = podsGrew(ownNow, ownBefore, func(b *float64, v float64) bool { return shareAnomalous(b, v, threshold) })
			}
			if shareAnomalous(b, v, threshold) {
				f.Verdict = VerdictAnomalous
			}
			compare(&f, b, v)
			f.Summary = peakSummary(check, v, whole, span, b)
			top = append(top, Highest{Check: check, Target: f.Target, Value: math.Round(v*1000) / 1000, Span: span, Threshold: threshold})
		}
		r.Findings = append(r.Findings, f)
	}
	sort.SliceStable(top, func(i, j int) bool { return top[i].Value > top[j].Value })
	if len(top) > MaxHighest {
		top = top[:MaxHighest]
	}
	r.Highest = top
	r.LimitChanges = limitChanges(check, limitNow, limitBefore)
	return r
}

// podsOver are the names of the pods whose value passes keep, sorted: a restarts line names the pods that restarted, not
// the others the workload's query also returned with a count of 0.
func podsOver(pods map[string]float64, keep func(float64) bool) []string {
	var out []string
	for p, v := range pods {
		if keep(v) {
			out = append(out, p)
		}
	}
	sort.Strings(out)
	return out
}

// podsHighest is each pod's higher value of the two windows' readings (a pod missing from one keeps the other's).
func podsHighest(a, b map[string]float64) map[string]float64 {
	out := map[string]float64{}
	for _, m := range []map[string]float64{a, b} {
		for p, v := range m {
			keepMax(out, p, v)
		}
	}
	return out
}

// podsGrew are the pods whose own value grew against their own value in the window before (anomalous says whether that
// is enough to be a finding, as the workload's value is judged), sorted. A pod with no value before has no earlier to
// compare with and is not named: what a workload's total did says nothing of which of its pods grew.
func podsGrew(now, before map[string]float64, anomalous func(before *float64, now float64) bool) []string {
	var out []string
	for p, v := range now {
		b, ok := before[p]
		if !ok || !anomalous(&b, v) {
			continue
		}
		if (b == 0 && v > 0) || (b > 0 && v/b > 1) {
			out = append(out, p)
		}
	}
	sort.Strings(out)
	return out
}

// podsAtMax are the pods that gave the highest value of the workload, which is the value its finding shows.
func podsAtMax(pods map[string]float64) []string {
	hi := math.Inf(-1)
	for _, v := range pods {
		hi = math.Max(hi, v)
	}
	return podsOver(pods, func(v float64) bool { return v == hi })
}

func peakSummary(check string, v, whole float64, span string, b *float64) string {
	earlier := earlierText(percent(b), "%.0f%% before")
	if check == CheckMemoryNearLimit {
		return fmt.Sprintf("working set peaked at %.0f%% of the memory limit, %s", v*100, earlier)
	}
	if span == spanWindow {
		return fmt.Sprintf("%.0f%% of CPU periods throttled, %s", v*100, earlier)
	}
	return fmt.Sprintf("%.0f%% of CPU periods throttled over a stretch of %s (%.0f%% over the whole window), %s", v*100, span, whole*100, earlier)
}

// limitChanges are the workloads whose limit of the check's resource was another in the window before than now.
func limitChanges(check string, now, before map[string]float64) []LimitChange {
	resource := resourceCPU
	if check == CheckMemoryNearLimit {
		resource = resourceMemory
	}
	if check != CheckMemoryNearLimit && check != CheckCPUThrottling {
		return nil
	}
	var out []LimitChange
	for w, n := range now {
		if b, ok := before[w]; ok && math.Abs(n-b) > 1e-9*math.Max(1, math.Abs(b)) {
			out = append(out, LimitChange{Target: w, Resource: resource, Before: limitText(resource, b), Now: limitText(resource, n)})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Target < out[j].Target })
	if len(out) > MaxLimitChanges {
		out = out[:MaxLimitChanges]
	}
	return out
}

func limitText(resource string, v float64) string {
	if resource == resourceMemory {
		return fmt.Sprintf("%.0f MiB", v/(1<<20))
	}
	return fmt.Sprintf("%.3g CPU", v)
}
