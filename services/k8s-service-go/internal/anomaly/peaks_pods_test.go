package anomaly

import (
	"reflect"
	"testing"
	"time"
)

func restartsOf(t *testing.T, samples []Sample) Finding {
	t.Helper()
	got := FromMetricPeaks(CheckRestarts, samples)
	if len(got.Findings) != 1 {
		t.Fatalf("%+v", got.Findings)
	}
	return got.Findings[0]
}

// A workload's restarts finding names the pods that restarted, not the ones its query returned with a count of 0.
func TestPeaksRestartsNameThePodsThatRestarted(t *testing.T) {
	f := restartsOf(t, []Sample{sample("now", "web-a-1", "Deployment/web", 5), sample("now", "web-b-1", "Deployment/web", 0),
		sample("before", "web-a-1", "Deployment/web", 1)})
	if !reflect.DeepEqual(f.pods, []string{"web-a-1"}) {
		t.Fatalf("pods = %v", f.pods)
	}
}

// The pod of a workload's restarts that has been replaced and is gone is marked ended, while the new pod beside it lives;
// the new pod restarting too keeps it from being so.
func TestMarkGoneOnAWorkloadRestartsFindingOfPeaks(t *testing.T) {
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	rows := []IssueRow{{Kind: "Pod", Name: "web-a-1", LastSeen: now.Add(-time.Hour).Format(time.RFC3339)}}
	run := func(newPodRestarts float64) string {
		f := restartsOf(t, []Sample{sample("now", "web-a-1", "Deployment/web", 5), sample("now", "web-b-1", "Deployment/web", newPodRestarts)})
		results := []CheckResult{{Check: CheckRestarts, Findings: []Finding{f}}}
		MarkGone(results, &Pods{listed: map[string]bool{"web-b-1": true}}, rows, now)
		return results[0].Findings[0].EndedBecause
	}
	if got := run(0); got != EndedGone {
		t.Errorf("a new pod that never restarted: ended_because = %q", got)
	}
	if got := run(1); got != "" {
		t.Errorf("a new pod that restarted: ended_because = %q", got)
	}
}

// A live pod of another workload whose name fits the workload's is among the pods read, so a finding about it is not marked gone.
func TestMarkGoneKeepsALivePodOfAnotherWorkloadWhoseNameFits(t *testing.T) {
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	ps := NewPods(&Workload{Kind: "Deployment", Name: "cart"}, Window{})
	ps.KeepListed()
	ps.Add(map[string]interface{}{"name": "cart-v2-x7k2p", "owner_references": []interface{}{map[string]interface{}{"kind": "DaemonSet", "name": "cart-v2"}}})
	if ps.read != 0 || ps.names["cart-v2-x7k2p"] || !ps.listed["cart-v2-x7k2p"] {
		t.Fatalf("read %d, names %v, listed %v", ps.read, ps.names, ps.listed)
	}
	rows := []IssueRow{{Kind: "Pod", Name: "cart-v2-x7k2p", LastSeen: now.Add(-time.Hour).Format(time.RFC3339)}}
	f := restartsOf(t, []Sample{sample("now", "cart-v2-x7k2p", "Deployment/cart", 5)})
	results := []CheckResult{{Check: CheckRestarts, Findings: []Finding{f}}}
	MarkGone(results, ps, rows, now)
	if got := results[0].Findings[0].EndedBecause; got != "" {
		t.Errorf("ended_because = %q", got)
	}
}

// assembledWorse runs the findings of a check and the issues rows of the pods through Assemble and says which pods are worse.
func assembledWorse(t *testing.T, check string, samples []Sample, issuePods []string) map[string]bool {
	t.Helper()
	var rows []Finding
	for _, p := range issuePods {
		rows = append(rows, Finding{Check: CheckIssues, Target: "Pod/" + p, Verdict: VerdictAnomalous, AlreadyThere: true})
	}
	got := Assemble("shop", nil, Window{}, []CheckResult{{Check: CheckIssues, Findings: rows}, FromMetricPeaks(check, samples)}, 0)
	out := map[string]bool{}
	for _, f := range got.Findings {
		if pod, ok := targetPod(f.Target); ok && f.Check == CheckIssues {
			out[pod] = f.Worse
		}
	}
	return out
}

// Whether a pod already failing got worse is judged on its own value, not on the workload's: a pod that did not grow is not
// worse because another pod of the workload grew, and one that grew is worse though the total fell or the workload's
// finding is normal. Read through Assemble, which keeps only the anomalous findings.
func TestPeaksMarkWorseByThePodsOwnGrowth(t *testing.T) {
	type pv struct {
		pod         string
		before, now float64
		noNow       bool
		noBefore    bool
	}
	run := func(check string, pods []pv) map[string]bool {
		var samples []Sample
		var issuePods []string
		for _, p := range pods {
			if !p.noBefore {
				samples = append(samples, sample("before", p.pod, "Deployment/web", p.before))
			}
			if !p.noNow {
				samples = append(samples, sample("now", p.pod, "Deployment/web", p.now))
			}
			issuePods = append(issuePods, p.pod)
		}
		return assembledWorse(t, check, samples, issuePods)
	}
	for _, c := range []struct {
		name  string
		check string
		pods  []pv
		worse map[string]bool
	}{
		{"unchanged beside a new one", CheckRestarts, []pv{{"web-1", 4, 4, false, false}, {"web-2", 0, 10, false, false}}, map[string]bool{"web-1": false, "web-2": true}},
		{"fewer beside a new one", CheckRestarts, []pv{{"web-1", 4, 1, false, false}, {"web-2", 0, 10, false, false}}, map[string]bool{"web-1": false, "web-2": true}},
		{"grew while the total fell", CheckRestarts, []pv{{"web-1", 4, 12, false, false}, {"web-2", 20, 0, false, false}}, map[string]bool{"web-1": true, "web-2": false}},
		{"grew in a rollout", CheckRestarts, []pv{{"web-b-1", 4, 12, false, false}, {"web-a-1", 12, 0, true, false}}, map[string]bool{"web-b-1": true, "web-a-1": false}},
		{"grew alone", CheckRestarts, []pv{{"web-1", 4, 12, false, false}}, map[string]bool{"web-1": true}},
		{"no value before", CheckRestarts, []pv{{"web-1", 0, 12, false, true}, {"web-2", 4, 12, false, false}}, map[string]bool{"web-1": false, "web-2": true}},
		{"restarts grew beside a steady pod", CheckRestarts, []pv{{"web-1", 2, 10, false, false}, {"web-2", 12, 12, false, false}}, map[string]bool{"web-1": true, "web-2": false}},
		{"memory grew beside a full pod", CheckMemoryNearLimit, []pv{{"web-1", 0.30, 0.95, false, false}, {"web-2", 0.97, 0.97, false, false}}, map[string]bool{"web-1": true, "web-2": false}},
		{"cpu grew beside a throttled pod", CheckCPUThrottling, []pv{{"web-1", 0.05, 0.60, false, false}, {"web-2", 0.70, 0.70, false, false}}, map[string]bool{"web-1": true, "web-2": false}},
	} {
		got := run(c.check, c.pods)
		for pod, want := range c.worse {
			if got[pod] != want {
				t.Errorf("%s: %s worse = %v, want %v (all %v)", c.name, pod, got[pod], want, got)
			}
		}
	}
}

// A pod's highest stretch is read against its own, whatever the workload's highest pod did: web-1's stretch grew though
// its whole-window value grew little, and another pod has the higher values.
func TestPeaksReadEachPodsStretchByItself(t *testing.T) {
	samples := []Sample{
		sample("now", "web-1", "Deployment/web", 0.15), sample("before", "web-1", "Deployment/web", 0.05),
		sample("peak", "web-1", "Deployment/web", 0.60), sample("peak_before", "web-1", "Deployment/web", 0.05),
		sample("now", "web-2", "Deployment/web", 0.70), sample("before", "web-2", "Deployment/web", 0.30),
		sample("peak", "web-2", "Deployment/web", 0.60), sample("peak_before", "web-2", "Deployment/web", 0.20),
	}
	got := assembledWorse(t, CheckCPUThrottling, samples, []string{"web-1", "web-2"})
	if !got["web-1"] || !got["web-2"] {
		t.Fatalf("worse = %v", got)
	}
}

// With peaks the queries are the same number as without, so the query budget of the narrowing is the same.
func TestPeaksQueriesAreNoMoreThanTheOthers(t *testing.T) {
	if p, q := len(QueriesPeaks("shop", nil, time.Hour)), len(Queries("shop", nil, time.Hour)); p != q {
		t.Fatalf("%d queries with peaks, %d without", p, q)
	}
}
