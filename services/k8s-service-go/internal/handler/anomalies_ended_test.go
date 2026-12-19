package handler

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/anomaly"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// endedAnomalies is a namespace where pod app-1-x is gone and only its events and its restarts series are left, and web-y runs
// throttled. The issue check says ended_because for app-1-x only when asked (EndedByObject), as the real one does.
type endedAnomalies struct {
	fakeAnomalies
	lastApp1x time.Time
	listed    []string
}

func (f *endedAnomalies) CollectIssues(_ context.Context, opts k8s.IssuesOptions) ([]k8s.Issue, error) {
	f.mu.Lock()
	f.issueOpts = append(f.issueOpts, opts)
	f.mu.Unlock()
	gone := k8s.Issue{Kind: "Pod", Namespace: "shop", Name: "app-1-x", Severity: "warning", Reason: "BackOff", Message: "back-off restarting",
		LastSeen: f.lastApp1x.UTC().Format(time.RFC3339)}
	if opts.EndedByObject {
		gone.EndedBecause = "gone"
	}
	return []k8s.Issue{gone, {Kind: "Pod", Namespace: "shop", Name: "web-y", Severity: "critical", Reason: "CrashLoopBackOff", Message: "back-off restarting",
		LastSeen: anomalyNow.UTC().Format(time.RFC3339)}}, nil
}

func (f *endedAnomalies) EachPodRow(_ context.Context, namespace, _ string, fn func(map[string]interface{})) error {
	for _, name := range f.listed {
		fn(map[string]interface{}{"name": name, "namespace": namespace, "node_name": "n1", "containers": []map[string]interface{}{{"name": "app"}}})
	}
	return nil
}

func (f *endedAnomalies) PrometheusQueryAt(_ context.Context, q string, _ time.Time) ([]k8s.PrometheusQueryResult, error) {
	switch {
	case strings.Contains(q, "kube_pod_container_status_restarts_total"):
		return append(bothWindows(map[string]interface{}{"pod": "app-1-x"}, 6, 1), bothWindows(map[string]interface{}{"pod": "web-y"}, 6, 1)...), nil
	case strings.Contains(q, "container_cpu_cfs_throttled_periods_total"):
		return bothWindows(map[string]interface{}{"pod": "web-y"}, 0.30, 0.02), nil
	}
	return nil, nil
}

func findingOf(res anomaly.Result, check, target string) *anomaly.Finding {
	for i := range res.Findings {
		if res.Findings[i].Check == check && res.Findings[i].Target == target {
			return &res.Findings[i]
		}
	}
	return nil
}

func indexOfFinding(res anomaly.Result, check, target string) int {
	for i, f := range res.Findings {
		if f.Check == check && f.Target == target {
			return i
		}
	}
	return -1
}

// With with_ended the issues and restarts findings of a pod that is gone (its last record five minutes before the window's
// end) say ended_because gone and are background stopped, after the findings of web-y; a pod the pod list holds, a last
// record ten seconds back and a read without with_ended are as before.
func TestAnomaliesEnded_AGonePodsFindingsEndAndGoLast(t *testing.T) {
	const target = "/api/v1/namespaces/shop/anomalies?with_discovery=true&with_since=true&with_ended=true"
	f := &endedAnomalies{fakeAnomalies: fakeAnomalies{prometheus: true}, lastApp1x: anomalyNow.Add(-5 * time.Minute), listed: []string{"web-y"}}
	h := anomalyHandler(&f.fakeAnomalies, config.Config{})
	h.anomalySrc = f
	w, res := getAnomalies(h, target, flowReader)
	if w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	if !f.issueOpts[0].EndedByObject {
		t.Fatalf("the issue check was not asked for ended_because: %+v", f.issueOpts[0])
	}
	for _, check := range []string{anomaly.CheckIssues, anomaly.CheckRestarts} {
		g := findingOf(res, check, "Pod/app-1-x")
		if g == nil || g.EndedBecause != "gone" || g.Background != anomaly.BackgroundStopped {
			t.Fatalf("%s of app-1-x: %+v", check, g)
		}
		live := findingOf(res, check, "Pod/web-y")
		if live == nil || live.EndedBecause != "" || live.Background != "" {
			t.Fatalf("%s of web-y: %+v", check, live)
		}
		if indexOfFinding(res, check, "Pod/web-y") > indexOfFinding(res, check, "Pod/app-1-x") {
			t.Fatalf("%s: the gone pod's finding is not after the running pod's", check)
		}
	}
	if res.BackgroundNote == "" {
		t.Fatal("no background_note beside findings with background")
	}

	// the last record ten seconds back: the pod may be new, not gone, as the issue check judges it
	f2 := &endedAnomalies{fakeAnomalies: fakeAnomalies{prometheus: true}, lastApp1x: anomalyNow.Add(-10 * time.Second), listed: []string{"web-y"}}
	h = anomalyHandler(&f2.fakeAnomalies, config.Config{}) // a new handler: the answer of the first is kept for a minute
	h.anomalySrc = f2
	_, res = getAnomalies(h, target, flowReader)
	if g := findingOf(res, anomaly.CheckRestarts, "Pod/app-1-x"); g == nil || g.EndedBecause != "" {
		t.Fatalf("a pod last recorded ten seconds ago: %+v", g)
	}

	// the pod is in the list read: not gone whatever its record
	f3 := &endedAnomalies{fakeAnomalies: fakeAnomalies{prometheus: true}, lastApp1x: anomalyNow.Add(-5 * time.Minute), listed: []string{"web-y", "app-1-x"}}
	h = anomalyHandler(&f3.fakeAnomalies, config.Config{})
	h.anomalySrc = f3
	_, res = getAnomalies(h, target, flowReader)
	if g := findingOf(res, anomaly.CheckRestarts, "Pod/app-1-x"); g == nil || g.EndedBecause != "" {
		t.Fatalf("a pod the list holds: %+v", g)
	}
}

// Without with_ended nothing is asked of the issue check and no finding says ended_because, whatever the other query says.
func TestAnomaliesEnded_WithoutTheParameterTheAnswerIsAsBefore(t *testing.T) {
	f := &endedAnomalies{fakeAnomalies: fakeAnomalies{prometheus: true}, lastApp1x: anomalyNow.Add(-5 * time.Minute), listed: []string{"web-y"}}
	h := anomalyHandler(&f.fakeAnomalies, config.Config{})
	h.anomalySrc = f
	w1, _ := getAnomalies(h, "/api/v1/namespaces/shop/anomalies?with_discovery=true&with_since=true", flowReader)
	if f.issueOpts[0].EndedByObject {
		t.Fatal("asked for ended_because without with_ended")
	}
	if strings.Contains(w1.Body.String(), "ended_because") {
		t.Fatalf("ended_because without with_ended: %s", w1.Body)
	}
	// with_ended without with_discovery: the issue check has no timing to end a row by, so it is not asked
	_, _ = getAnomalies(h, "/api/v1/namespaces/shop/anomalies?with_ended=true&start=2026-11-15T00:00:00Z", flowReader)
	if f.issueOpts[1].EndedByObject {
		t.Fatal("asked for ended_because without with_discovery")
	}
}
