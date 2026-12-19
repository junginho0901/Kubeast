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

// Whether a pod already failing got worse is judged on its own restarts, not on the workload's total: a pod that did not
// grow is not worse because another pod of the workload restarted, and one that grew is worse though the total fell.
func TestPeaksRestartsMarkWorseByThePodsOwnGrowth(t *testing.T) {
	type pv struct {
		pod         string
		before, now float64
		noNow       bool
		noBefore    bool
	}
	for _, c := range []struct {
		name  string
		pods  []pv
		worse map[string]bool
	}{
		{"unchanged beside a new one", []pv{{"web-1", 4, 4, false, false}, {"web-2", 0, 10, false, false}}, map[string]bool{"web-1": false, "web-2": true}},
		{"fewer beside a new one", []pv{{"web-1", 4, 1, false, false}, {"web-2", 0, 10, false, false}}, map[string]bool{"web-1": false, "web-2": true}},
		{"grew while the total fell", []pv{{"web-1", 4, 12, false, false}, {"web-2", 20, 0, false, false}}, map[string]bool{"web-1": true, "web-2": false}},
		{"grew in a rollout", []pv{{"web-b-1", 4, 12, false, false}, {"web-a-1", 12, 0, true, false}}, map[string]bool{"web-b-1": true, "web-a-1": false}},
		{"grew alone", []pv{{"web-1", 4, 12, false, false}}, map[string]bool{"web-1": true}},
		{"no value before", []pv{{"web-1", 0, 12, false, true}, {"web-2", 4, 12, false, false}}, map[string]bool{"web-1": false, "web-2": true}},
	} {
		var samples []Sample
		var found []Finding
		for _, p := range c.pods {
			if !p.noBefore {
				samples = append(samples, sample("before", p.pod, "Deployment/web", p.before))
			}
			if !p.noNow {
				samples = append(samples, sample("now", p.pod, "Deployment/web", p.now))
			}
			if _, asked := c.worse[p.pod]; asked {
				found = append(found, Finding{Check: CheckIssues, Target: "Pod/" + p.pod, AlreadyThere: true})
			}
		}
		found = append(found, restartsOf(t, samples))
		markBefore(found)
		for _, f := range found {
			if pod, ok := targetPod(f.Target); ok && f.Check == CheckIssues {
				if want, asked := c.worse[pod]; asked && f.Worse != want {
					t.Errorf("%s: %s worse = %v, want %v", c.name, pod, f.Worse, want)
				}
			}
		}
	}
}

// With peaks the queries are the same number as without, so the query budget of the narrowing is the same.
func TestPeaksQueriesAreNoMoreThanTheOthers(t *testing.T) {
	if p, q := len(QueriesPeaks("shop", nil, time.Hour)), len(Queries("shop", nil, time.Hour)); p != q {
		t.Fatalf("%d queries with peaks, %d without", p, q)
	}
}

// A workload's memory or CPU finding names the pods at the value shown, and the pod whose own share grew is worse.
func TestPeaksSharesNameTheHighestPodsAndMarkTheOneThatGrew(t *testing.T) {
	samples := []Sample{sample("now", "web-1", "Deployment/web", 0.9), sample("now", "web-2", "Deployment/web", 0.2),
		sample("before", "web-1", "Deployment/web", 0.3), sample("before", "web-2", "Deployment/web", 0.9)}
	got := FromMetricPeaks(CheckCPUThrottling, samples)
	if len(got.Findings) != 1 || !reflect.DeepEqual(got.Findings[0].pods, []string{"web-1"}) || !reflect.DeepEqual(got.Findings[0].grewPods, []string{"web-1"}) {
		t.Fatalf("%+v", got.Findings)
	}
}

// When the highest stretch is another pod's than the highest whole-window value, the finding names the pod of the stretch.
func TestPeaksSharesNameThePodOfTheStretchTheyShow(t *testing.T) {
	samples := []Sample{sample("now", "web-1", "Deployment/web", 0.3), sample("now", "web-2", "Deployment/web", 0.2),
		sample("peak", "web-1", "Deployment/web", 0.35), sample("peak", "web-2", "Deployment/web", 0.9)}
	got := FromMetricPeaks(CheckCPUThrottling, samples)
	if len(got.Findings) != 1 || !reflect.DeepEqual(got.Findings[0].pods, []string{"web-2"}) {
		t.Fatalf("%+v", got.Findings)
	}
}
