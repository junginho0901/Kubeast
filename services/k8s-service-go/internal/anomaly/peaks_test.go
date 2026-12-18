package anomaly

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

func sample(window, pod, workload string, v float64) Sample {
	l := map[string]string{WindowLabel: window, "pod": pod}
	if workload != "" {
		l["workload"] = workload
	}
	return Sample{Labels: l, Value: v}
}

func verdictOf(r CheckResult, target string) string {
	for _, f := range r.Findings {
		if f.Target == target {
			return f.Verdict
		}
	}
	return "missing"
}

// A workload that kept throttling through a rollout is the same as before; compared by pod it has no window before.
func TestPeaksCompareTheWorkloadThroughARollout(t *testing.T) {
	samples := []Sample{sample("now", "web-b-1", "Deployment/web", 0.62), sample("before", "web-a-1", "Deployment/web", 0.6)}
	got := FromMetricPeaks(CheckCPUThrottling, samples)
	if v := verdictOf(got, "Deployment/web"); v != VerdictNormal {
		t.Fatalf("workload verdict %s: %+v", v, got.Findings)
	}
	byPod := FromMetric(CheckCPUThrottling, []Sample{sample("now", "web-b-1", "", 0.62)}, nil)
	if byPod.Findings[0].Verdict != VerdictAnomalous {
		t.Fatalf("by pod: %+v", byPod.Findings)
	}
}

func TestPeaksTakeTheHighestPodOfAWorkloadAndTheHighestStretch(t *testing.T) {
	samples := []Sample{
		sample("now", "web-1", "Deployment/web", 0.05), sample("now", "web-2", "Deployment/web", 0.1),
		sample("before", "web-0", "Deployment/web", 0.02), sample("peak", "web-1", "Deployment/web", 0.4),
	}
	got := FromMetricPeaks(CheckCPUThrottling, samples)
	if len(got.Findings) != 1 || got.Findings[0].Verdict != VerdictAnomalous || *got.Findings[0].Now != 0.4 {
		t.Fatalf("%+v", got.Findings)
	}
	if !strings.Contains(got.Findings[0].Summary, "stretch of 5 minutes") || !strings.Contains(got.Findings[0].Summary, "10% over the whole window") {
		t.Fatalf("summary %q", got.Findings[0].Summary)
	}
	// no stretch past the threshold: the window's value decides, as before
	none := FromMetricPeaks(CheckCPUThrottling, samples[:3])
	if none.Findings[0].Verdict != VerdictNormal || *none.Findings[0].Now != 0.1 {
		t.Fatalf("%+v", none.Findings)
	}
}

func TestPeaksWithNoWorkloadGiveFromMetricsFindings(t *testing.T) {
	for _, check := range []string{CheckRestarts, CheckMemoryNearLimit, CheckCPUThrottling} {
		now := []Sample{{Labels: map[string]string{WindowLabel: "now", "pod": "a", "container": "c"}, Value: 0.95}}
		before := []Sample{{Labels: map[string]string{WindowLabel: "before", "pod": "a", "container": "c"}, Value: 0.2}}
		old, _ := json.Marshal(FromMetric(check, now, before).Findings)
		got, _ := json.Marshal(FromMetricPeaks(check, append(append([]Sample{}, now...), before...)).Findings)
		if string(old) != string(got) {
			t.Errorf("%s:\n%s\n%s", check, old, got)
		}
	}
}

func TestPeaksShowTheHighestOfANormalCheckAndTheLimitsThatChanged(t *testing.T) {
	var samples []Sample
	for i, w := range []string{"Deployment/a", "Deployment/b", "Deployment/c", "Deployment/d"} {
		samples = append(samples, sample("now", "p"+w, w, 0.01*float64(i+1)))
	}
	samples = append(samples, sample("limit_before", "x", "Deployment/a", 0.5), sample("limit_now", "y", "Deployment/a", 1), sample("limit_before", "x", "Deployment/b", 2), sample("limit_now", "y", "Deployment/b", 2))
	got := FromMetricPeaks(CheckCPUThrottling, samples)
	if len(got.Highest) != 3 || got.Highest[0].Target != "Deployment/d" || got.Highest[0].Threshold != ThrottleShare || got.Highest[2].Target != "Deployment/b" {
		t.Fatalf("%+v", got.Highest)
	}
	if len(got.LimitChanges) != 1 || got.LimitChanges[0] != (LimitChange{Target: "Deployment/a", Resource: "cpu", Before: "0.5 CPU", Now: "1 CPU"}) {
		t.Fatalf("%+v", got.LimitChanges)
	}
	res := Assemble("shop", nil, Window{}, []CheckResult{got}, 0)
	if len(res.Highest) != 3 || len(res.LimitChanges) != 1 {
		t.Fatalf("%+v", res)
	}
	// an anomalous check shows no highest, and a result with none has neither key
	hot := FromMetricPeaks(CheckCPUThrottling, []Sample{sample("now", "p", "Deployment/a", 0.9)})
	if res := Assemble("shop", nil, Window{}, []CheckResult{hot}, 0); len(res.Highest) != 0 {
		t.Fatalf("%+v", res.Highest)
	}
	plain, _ := json.Marshal(Assemble("shop", nil, Window{}, []CheckResult{FromMetric(CheckRestarts, []Sample{sample("now", "a", "", 1)}, nil)}, 0))
	if strings.Contains(string(plain), "highest") || strings.Contains(string(plain), "limit_changes") {
		t.Fatalf("%s", plain)
	}
}

func TestPeakQueriesAreInTheNamespaceAndKeepThePodsOfAWorkload(t *testing.T) {
	wl, _ := ParseWorkload("Deployment", "api")
	for _, w := range []*Workload{nil, wl} {
		qs := QueriesPeaks("shop", w, time.Hour)
		if len(qs) != 3 || qs[0].Check != CheckRestarts || qs[1].Check != CheckMemoryNearLimit || qs[2].Check != CheckCPUThrottling {
			t.Fatalf("%+v", qs)
		}
		for _, q := range qs {
			for _, metric := range []string{"kube_pod_owner{", "kube_replicaset_owner{", "kube_pod_container_resource_limits{"} {
				for _, part := range strings.Split(q.Expr, metric)[1:] {
					if !strings.Contains(strings.SplitN(part, "}", 2)[0], `namespace="shop"`) {
						t.Errorf("%s: %s read outside the namespace", q.Check, metric)
					}
				}
			}
			if w != nil && !strings.Contains(q.Expr, `pod=~"api-`) {
				t.Errorf("%s: no pods of the workload", q.Check)
			}
		}
		if !strings.Contains(qs[2].Expr, `[3600s:60s]`) && !strings.Contains(qs[2].Expr, `[300s:60s]`) {
			t.Errorf("no stretch in %s", qs[2].Expr)
		}
		if strings.Contains(qs[0].Expr, `"peak"`) || strings.Contains(qs[1].Expr, `"peak"`) {
			t.Errorf("a peak for a check that reads none")
		}
	}
	if strings.Count(QueriesPeaks("shop", nil, time.Hour)[2].Expr, `"peak"`) != 1 {
		t.Errorf("throttle query has no peak part")
	}
}

func TestPeaksCountTheRestartsOfAllTheWorkloadsPods(t *testing.T) {
	samples := []Sample{sample("before", "web-a-1", "Deployment/web", 2)}
	for i := 1; i <= 10; i++ {
		samples = append(samples, sample("now", fmt.Sprintf("web-b-%d", i), "Deployment/web", 2))
	}
	got := FromMetricPeaks(CheckRestarts, samples)
	if verdictOf(got, "Deployment/web") != VerdictAnomalous || len(got.Findings) != 1 || !strings.Contains(got.Findings[0].Summary, "20 restarts") {
		t.Fatalf("%+v", got.Findings)
	}
}

func TestPeaksStillFlagTheRestartsOfOnePodThatDoubled(t *testing.T) {
	var samples []Sample
	for i := 1; i <= 10; i++ {
		samples = append(samples, sample("before", fmt.Sprintf("web-a-%d", i), "Deployment/web", 1))
	}
	samples = append(samples, sample("now", "web-b-1", "Deployment/web", 5))
	got := FromMetricPeaks(CheckRestarts, samples)
	if verdictOf(got, "Deployment/web") != VerdictAnomalous {
		t.Fatalf("%+v", got.Findings)
	}
}

func TestPeaksRestartsThroughARolloutStayNormal(t *testing.T) {
	samples := []Sample{sample("before", "web-a-1", "Deployment/web", 1), sample("before", "web-a-2", "Deployment/web", 1),
		sample("now", "web-b-1", "Deployment/web", 1), sample("now", "web-b-2", "Deployment/web", 1)}
	got := FromMetricPeaks(CheckRestarts, samples)
	if verdictOf(got, "Deployment/web") != VerdictNormal {
		t.Fatalf("%+v", got.Findings)
	}
}
