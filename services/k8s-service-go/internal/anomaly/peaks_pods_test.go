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

// A pod already failing before the window that restarted more in it is worse, whether its restarts are read by pod or by
// workload; a pod beside it that did not restart is not.
func TestPeaksRestartsMarkTheAlreadyFailingPodWorse(t *testing.T) {
	f := restartsOf(t, []Sample{sample("now", "web-1", "Deployment/web", 12), sample("now", "web-2", "Deployment/web", 0),
		sample("before", "web-1", "Deployment/web", 4), sample("before", "web-2", "Deployment/web", 0)})
	found := []Finding{
		{Check: CheckIssues, Target: "Pod/web-1", AlreadyThere: true},
		{Check: CheckIssues, Target: "Pod/web-2", AlreadyThere: true},
		f,
	}
	markBefore(found)
	if !found[0].Worse || found[1].Worse {
		t.Fatalf("web-1 worse = %v, web-2 worse = %v", found[0].Worse, found[1].Worse)
	}
}
