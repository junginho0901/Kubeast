//go:build promqltest

// Run with `go test -tags promqltest ./internal/anomaly/` after `go mod tidy` has added Prometheus's query test package
// to go.mod and go.sum (a tidy needs the network; it was not run when this file was written).

package anomaly

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/promql/promqltest"
)

// These tests run QueriesPeaks on Prometheus's own query engine (promqltest) over series made for each case, one sample a minute
// for 120 minutes, the query evaluated at minute 120. The series names are made for these tests.

func minuteSeries(name, lbls string, from, to int, val func(m int) float64) string {
	var b strings.Builder
	b.WriteString(name + "{" + lbls + "}")
	for m := 0; m <= 120; m++ {
		switch {
		case m < from:
			b.WriteString(" _")
		case m <= to:
			fmt.Fprintf(&b, " %g", val(m))
		case m == to+1:
			b.WriteString(" stale")
		default:
			b.WriteString(" _")
		}
	}
	return b.String()
}

func constant(v float64) func(int) float64 { return func(int) float64 { return v } }

// periodsFrom is a counter of CPU periods, 600 a minute from the minute from.
func periodsFrom(from int) func(int) float64 {
	return func(m int) float64 { return float64(600 * (m - from)) }
}

// throttledFrom is the counter of throttled periods when a share of each minute's periods is throttled.
func throttledFrom(from int, share func(int) float64) func(int) float64 {
	return func(m int) float64 {
		sum := 0.0
		for i := from + 1; i <= m; i++ {
			sum += share(i) * 600
		}
		return sum
	}
}

const (
	stateLabels = `namespace="shop",job="ksm",instance="ksm1"`
	cadvLabels  = `namespace="shop",job="cadvisor",container="c"`
)

// engineRun evaluates the check's query over load and reads the answer as the check does.
func engineRun(t *testing.T, load []string, check string) CheckResult {
	t.Helper()
	st := promqltest.LoadedStorage(t, "load 1m\n"+strings.Join(load, "\n"))
	defer st.Close()
	eng := promqltest.NewTestEngine(t, false, 5*time.Minute, 50000000)
	for _, q := range QueriesPeaks("shop", nil, time.Hour) {
		if q.Check != check {
			continue
		}
		qq, err := eng.NewInstantQuery(context.Background(), st, nil, q.Expr, time.Unix(7200, 0))
		if err != nil {
			t.Fatalf("%s: %v", check, err)
		}
		res := qq.Exec(context.Background())
		if res.Err != nil {
			t.Fatalf("%s: %v", check, res.Err)
		}
		vec, _ := res.Vector()
		var samples []Sample
		for _, s := range vec {
			l := map[string]string{}
			s.Metric.Range(func(lb labels.Label) { l[lb.Name] = lb.Value })
			samples = append(samples, Sample{Labels: l, Value: s.F})
		}
		return FromMetricPeaks(check, samples)
	}
	t.Fatalf("no query for %s", check)
	return CheckResult{}
}

func findingOf(t *testing.T, r CheckResult, target string) Finding {
	t.Helper()
	for _, f := range r.Findings {
		if f.Target == target {
			return f
		}
	}
	t.Fatalf("no finding for %s in %+v (not run: %q)", target, r.Findings, r.NotRun)
	return Finding{}
}

// A rollout inside the window that lowers the CPU limit: the new pod throttles, and the lowered limit is named.
func TestEngineRolloutThatLowersTheLimit(t *testing.T) {
	r := engineRun(t, []string{
		minuteSeries("kube_pod_owner", stateLabels+`,pod="app-old-1",owner_kind="ReplicaSet",owner_name="app-old",owner_is_controller="true"`, 0, 90, constant(1)),
		minuteSeries("kube_pod_owner", stateLabels+`,pod="app-new-1",owner_kind="ReplicaSet",owner_name="app-new",owner_is_controller="true"`, 90, 120, constant(1)),
		minuteSeries("kube_replicaset_owner", stateLabels+`,replicaset="app-old",owner_kind="Deployment",owner_name="app",owner_is_controller="true"`, 0, 120, constant(1)),
		minuteSeries("kube_replicaset_owner", stateLabels+`,replicaset="app-new",owner_kind="Deployment",owner_name="app",owner_is_controller="true"`, 90, 120, constant(1)),
		minuteSeries("kube_pod_container_resource_limits", stateLabels+`,pod="app-old-1",container="c",resource="cpu"`, 0, 90, constant(1)),
		minuteSeries("kube_pod_container_resource_limits", stateLabels+`,pod="app-new-1",container="c",resource="cpu"`, 90, 120, constant(0.2)),
		minuteSeries("container_cpu_cfs_periods_total", cadvLabels+`,pod="app-old-1"`, 0, 90, periodsFrom(0)),
		minuteSeries("container_cpu_cfs_throttled_periods_total", cadvLabels+`,pod="app-old-1"`, 0, 90, throttledFrom(0, constant(0.05))),
		minuteSeries("container_cpu_cfs_periods_total", cadvLabels+`,pod="app-new-1"`, 90, 120, periodsFrom(90)),
		minuteSeries("container_cpu_cfs_throttled_periods_total", cadvLabels+`,pod="app-new-1"`, 90, 120, throttledFrom(90, constant(0.4))),
	}, CheckCPUThrottling)
	f := findingOf(t, r, "Deployment/app")
	if f.Verdict != VerdictAnomalous {
		t.Fatalf("%+v", f)
	}
	if len(r.LimitChanges) != 1 || r.LimitChanges[0] != (LimitChange{Target: "Deployment/app", Resource: "cpu", Before: "1 CPU", Now: "0.2 CPU"}) {
		t.Fatalf("limit changes %+v", r.LimitChanges)
	}
}

// A throttle that bursts the same way in both windows is not an anomaly: the stretch is set against the window before's stretch.
func TestEngineChronicBurstIsTheSameInBothWindows(t *testing.T) {
	share := func(m int) float64 {
		if m%30 < 10 {
			return 0.36
		}
		return 0.045
	}
	r := engineRun(t, []string{
		minuteSeries("kube_pod_owner", stateLabels+`,pod="chr-1",owner_kind="ReplicaSet",owner_name="chr-rs",owner_is_controller="true"`, 0, 120, constant(1)),
		minuteSeries("kube_replicaset_owner", stateLabels+`,replicaset="chr-rs",owner_kind="Deployment",owner_name="chr",owner_is_controller="true"`, 0, 120, constant(1)),
		minuteSeries("container_cpu_cfs_periods_total", cadvLabels+`,pod="chr-1"`, 0, 120, periodsFrom(0)),
		minuteSeries("container_cpu_cfs_throttled_periods_total", cadvLabels+`,pod="chr-1"`, 0, 120, throttledFrom(0, share)),
	}, CheckCPUThrottling)
	if f := findingOf(t, r, "Deployment/chr"); f.Verdict != VerdictNormal {
		t.Fatalf("%+v", f)
	}
}

// A rise that lasts eight minutes in a window of an hour is found, and one of a single minute is not.
func TestEngineASustainedRiseCountsAndASingleMinuteDoesNot(t *testing.T) {
	for _, c := range []struct {
		name      string
		from, to  int
		anomalous bool
	}{{"eight minutes", 100, 108, true}, {"one minute", 100, 100, false}} {
		share := func(m int) float64 {
			if m >= c.from && m <= c.to {
				return 0.9
			}
			return 0.01
		}
		r := engineRun(t, []string{
			minuteSeries("kube_pod_owner", stateLabels+`,pod="s-1",owner_kind="ReplicaSet",owner_name="s-rs",owner_is_controller="true"`, 0, 120, constant(1)),
			minuteSeries("kube_replicaset_owner", stateLabels+`,replicaset="s-rs",owner_kind="Deployment",owner_name="s",owner_is_controller="true"`, 0, 120, constant(1)),
			minuteSeries("container_cpu_cfs_periods_total", cadvLabels+`,pod="s-1"`, 0, 120, periodsFrom(0)),
			minuteSeries("container_cpu_cfs_throttled_periods_total", cadvLabels+`,pod="s-1"`, 0, 120, throttledFrom(0, share)),
		}, CheckCPUThrottling)
		if got := findingOf(t, r, "Deployment/s").Verdict == VerdictAnomalous; got != c.anomalous {
			t.Errorf("%s: anomalous %v", c.name, got)
		}
	}
}

// Two series of the same ReplicaSet's owner (the state metrics pod restarted, its instance label changed) do not fail the query.
func TestEngineTwoStateMetricsSeriesDoNotFailTheQuery(t *testing.T) {
	other := `namespace="shop",job="ksm",instance="ksm2"`
	r := engineRun(t, []string{
		minuteSeries("kube_pod_owner", stateLabels+`,pod="app-1",owner_kind="ReplicaSet",owner_name="app-rs",owner_is_controller="true"`, 0, 100, constant(1)),
		minuteSeries("kube_pod_owner", other+`,pod="app-1",owner_kind="ReplicaSet",owner_name="app-rs",owner_is_controller="true"`, 100, 120, constant(1)),
		minuteSeries("kube_replicaset_owner", stateLabels+`,replicaset="app-rs",owner_kind="Deployment",owner_name="app",owner_is_controller="true"`, 0, 100, constant(1)),
		minuteSeries("kube_replicaset_owner", other+`,replicaset="app-rs",owner_kind="Deployment",owner_name="app",owner_is_controller="true"`, 100, 120, constant(1)),
		minuteSeries("container_cpu_cfs_periods_total", cadvLabels+`,pod="app-1"`, 0, 120, periodsFrom(0)),
		minuteSeries("container_cpu_cfs_throttled_periods_total", cadvLabels+`,pod="app-1"`, 0, 120, throttledFrom(0, constant(0.05))),
	}, CheckCPUThrottling)
	findingOf(t, r, "Deployment/app")
}

// ReplicaSets with no owner are not one workload.
func TestEngineBareReplicaSetsStayApart(t *testing.T) {
	r := engineRun(t, []string{
		minuteSeries("kube_pod_owner", stateLabels+`,pod="a-1",owner_kind="ReplicaSet",owner_name="a",owner_is_controller="true"`, 0, 120, constant(1)),
		minuteSeries("kube_pod_owner", stateLabels+`,pod="b-1",owner_kind="ReplicaSet",owner_name="b",owner_is_controller="true"`, 0, 120, constant(1)),
		minuteSeries("kube_replicaset_owner", stateLabels+`,replicaset="a",owner_kind="<none>",owner_name="<none>",owner_is_controller="<none>"`, 0, 120, constant(1)),
		minuteSeries("kube_replicaset_owner", stateLabels+`,replicaset="b",owner_kind="<none>",owner_name="<none>",owner_is_controller="<none>"`, 0, 120, constant(1)),
		minuteSeries("container_cpu_cfs_periods_total", cadvLabels+`,pod="a-1"`, 0, 120, periodsFrom(0)),
		minuteSeries("container_cpu_cfs_throttled_periods_total", cadvLabels+`,pod="a-1"`, 0, 120, throttledFrom(0, constant(0.05))),
		minuteSeries("container_cpu_cfs_periods_total", cadvLabels+`,pod="b-1"`, 0, 120, periodsFrom(0)),
		minuteSeries("container_cpu_cfs_throttled_periods_total", cadvLabels+`,pod="b-1"`, 0, 120, throttledFrom(0, func(m int) float64 {
			if m >= 70 {
				return 0.3
			}
			return 0.02
		})),
	}, CheckCPUThrottling)
	for _, f := range r.Findings {
		if strings.Contains(f.Target, "<none>") {
			t.Fatalf("merged: %+v", r.Findings)
		}
	}
	if len(r.Findings) != 2 || findingOf(t, r, "Pod/a-1").Verdict != VerdictNormal || findingOf(t, r, "Pod/b-1").Verdict != VerdictAnomalous {
		t.Fatalf("%+v", r.Findings)
	}
}

// A pod that is gone before the window ends still has its memory limit in the share.
func TestEngineMemoryShareKeepsThePodsLimitAfterItIsGone(t *testing.T) {
	r := engineRun(t, []string{
		minuteSeries("kube_pod_owner", stateLabels+`,pod="m-1",owner_kind="ReplicaSet",owner_name="m-rs",owner_is_controller="true"`, 0, 120, constant(1)),
		minuteSeries("kube_replicaset_owner", stateLabels+`,replicaset="m-rs",owner_kind="Deployment",owner_name="m",owner_is_controller="true"`, 0, 120, constant(1)),
		minuteSeries("container_memory_working_set_bytes", cadvLabels+`,pod="m-1"`, 0, 70, constant(900)),
		minuteSeries("kube_pod_container_resource_limits", stateLabels+`,pod="m-1",container="c",resource="memory"`, 0, 70, constant(1000)),
	}, CheckMemoryNearLimit)
	if f := findingOf(t, r, "Deployment/m container c"); f.Now == nil || *f.Now < 0.89 {
		t.Fatalf("%+v", f)
	}
}

// Restarts spread over a workload's pods after a rollout: the sum doubled while no pod's count did.
func TestEngineRestartsSpreadOverAWorkloadsPods(t *testing.T) {
	load := []string{
		minuteSeries("kube_pod_owner", stateLabels+`,pod="w-a-1",owner_kind="ReplicaSet",owner_name="w-a",owner_is_controller="true"`, 0, 120, constant(1)),
		minuteSeries("kube_replicaset_owner", stateLabels+`,replicaset="w-a",owner_kind="Deployment",owner_name="w",owner_is_controller="true"`, 0, 120, constant(1)),
		minuteSeries("kube_pod_container_status_restarts_total", stateLabels+`,pod="w-a-1",container="c"`, 0, 59, func(m int) float64 { return float64(m) * 2 / 59 }),
	}
	for i := 1; i <= 10; i++ {
		pod := fmt.Sprintf("w-b-%d", i)
		load = append(load,
			minuteSeries("kube_pod_owner", stateLabels+`,pod="`+pod+`",owner_kind="ReplicaSet",owner_name="w-b",owner_is_controller="true"`, 60, 120, constant(1)),
			minuteSeries("kube_pod_container_status_restarts_total", stateLabels+`,pod="`+pod+`",container="c"`, 60, 120, func(m int) float64 { return float64(m-60) * 2 / 60 }))
	}
	load = append(load, minuteSeries("kube_replicaset_owner", stateLabels+`,replicaset="w-b",owner_kind="Deployment",owner_name="w",owner_is_controller="true"`, 0, 120, constant(1)))
	r := engineRun(t, load, CheckRestarts)
	if f := findingOf(t, r, "Deployment/w"); f.Verdict != VerdictAnomalous {
		t.Fatalf("%+v", f)
	}
}

// Without the peaks the memory share still divides by the limit a pod had before it went.
func TestEngineMemoryShareWithoutPeaksKeepsThePodsLimitAfterItIsGone(t *testing.T) {
	st := promqltest.LoadedStorage(t, "load 1m\n"+strings.Join([]string{
		minuteSeries("container_memory_working_set_bytes", cadvLabels+`,pod="m-1"`, 0, 70, constant(900)),
		minuteSeries("kube_pod_container_resource_limits", stateLabels+`,pod="m-1",container="c",resource="memory"`, 0, 70, constant(1000)),
	}, "\n"))
	defer st.Close()
	eng := promqltest.NewTestEngine(t, false, 5*time.Minute, 50000000)
	for _, q := range Queries("shop", nil, time.Hour) {
		if q.Check != CheckMemoryNearLimit {
			continue
		}
		qq, err := eng.NewInstantQuery(context.Background(), st, nil, q.Expr, time.Unix(7200, 0))
		if err != nil {
			t.Fatal(err)
		}
		res := qq.Exec(context.Background())
		if res.Err != nil {
			t.Fatal(res.Err)
		}
		vec, _ := res.Vector()
		for _, s := range vec {
			if s.Metric.Get(WindowLabel) == "now" && s.F > 0.89 {
				return
			}
		}
		t.Fatalf("no share of about 0.9 in %v", vec)
	}
	t.Fatal("no memory query")
}

// A pod with a second owner that does not control it (kube_pod_owner has one series for each owner) must not make the
// join many-to-many and fail the check: the controller's workload is the pod's.
func TestEngineAPodWithTwoOwnersStillGetsItsWorkload(t *testing.T) {
	r := engineRun(t, []string{
		minuteSeries("kube_pod_owner", stateLabels+`,pod="two-1",owner_kind="ReplicaSet",owner_name="two-rs",owner_is_controller="true"`, 0, 120, constant(1)),
		minuteSeries("kube_pod_owner", stateLabels+`,pod="two-1",owner_kind="Node",owner_name="node-a",owner_is_controller="false"`, 0, 120, constant(1)),
		minuteSeries("kube_replicaset_owner", stateLabels+`,replicaset="two-rs",owner_kind="Deployment",owner_name="two",owner_is_controller="true"`, 0, 120, constant(1)),
		minuteSeries("container_cpu_cfs_periods_total", cadvLabels+`,pod="two-1"`, 0, 120, periodsFrom(0)),
		minuteSeries("container_cpu_cfs_throttled_periods_total", cadvLabels+`,pod="two-1"`, 0, 120, throttledFrom(0, constant(0.05))),
	}, CheckCPUThrottling)
	if r.NotRun != "" {
		t.Fatalf("not run: %q", r.NotRun)
	}
	findingOf(t, r, "Deployment/two")
}

// A pod whose owner series has no owner_is_controller label (an older kube-state-metrics) has no workload, as a pod with no
// owner has: it keeps its own finding and the query does not fail.
func TestEngineAPodWithNoControllerLabelStaysItsOwn(t *testing.T) {
	r := engineRun(t, []string{
		minuteSeries("kube_pod_owner", stateLabels+`,pod="old-1",owner_kind="ReplicaSet",owner_name="old-rs",owner_is_controller=""`, 0, 120, constant(1)),
		minuteSeries("kube_replicaset_owner", stateLabels+`,replicaset="old-rs",owner_kind="Deployment",owner_name="old",owner_is_controller=""`, 0, 120, constant(1)),
		minuteSeries("container_cpu_cfs_periods_total", cadvLabels+`,pod="old-1"`, 0, 120, periodsFrom(0)),
		minuteSeries("container_cpu_cfs_throttled_periods_total", cadvLabels+`,pod="old-1"`, 0, 120, throttledFrom(0, constant(0.05))),
	}, CheckCPUThrottling)
	if r.NotRun != "" {
		t.Fatalf("not run: %q", r.NotRun)
	}
	findingOf(t, r, "Pod/old-1")
}
