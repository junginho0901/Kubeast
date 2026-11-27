package k8s

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// replicaProm answers query_range as Prometheus does with the series it holds, and keeps what it was asked.
type replicaProm struct {
	series []string // each a matrix result: {"metric":{…},"values":[[t,"v"],…]}
	status int
	mu     sync.Mutex
	asked  []string
}

func (p *replicaProm) serve(w http.ResponseWriter, r *http.Request) {
	p.mu.Lock()
	p.asked = append(p.asked, r.URL.Path+"?"+r.URL.RawQuery)
	p.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	if p.status != 0 {
		w.WriteHeader(p.status)
		_, _ = w.Write([]byte(`{"status":"error","errorType":"execution","error":"query timed out"}`))
		return
	}
	_, _ = fmt.Fprintf(w, `{"status":"success","data":{"resultType":"matrix","result":[%s]}}`, strings.Join(p.series, ","))
}

// replicaSeries is a workload's lowest desired count at each step from start, one value a step.
func replicaSeries(label, name string, start time.Time, step time.Duration, values ...int) string {
	var points []string
	for i, v := range values {
		points = append(points, fmt.Sprintf(`[%d,"%d"]`, start.Add(time.Duration(i)*step).Unix(), v))
	}
	return fmt.Sprintf(`{"metric":{"%s":"%s","namespace":"shop"},"values":[%s]}`, label, name, strings.Join(points, ","))
}

func replicaRead(t *testing.T, prom *replicaProm, namespace string, since, until time.Time) *TimelineChangesResult {
	t.Helper()
	promDiscoveryEnv(t)
	s := (&changesAPI{}).service(t)
	if prom != nil {
		srv := httptest.NewServer(http.HandlerFunc(prom.serve))
		t.Cleanup(srv.Close)
		s.defaultBundle.Load().promExt = &promExternal{baseURL: srv.URL}
	}
	res, err := s.GetTimelineChangesWith(context.Background(), namespace, since, until, TimelineChangesMax, ChangesOptions{Quiet: true})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func replicaRows(res *TimelineChangesResult) []string {
	var out []string
	for _, ch := range res.Changes {
		if ch.What == "replicas" {
			out = append(out, fmt.Sprintf("%s %s %v→%v %s", ch.Kind, ch.Name, ch.From, ch.To, ch.When))
		}
	}
	return out
}

// A Deployment scaled to 0 and back, whose events are gone, is two changes at the steps the counts were first read; a
// StatefulSet scaled down is one; a workload whose count stayed is none. One range query is asked, of the namespace, at
// a step that reads the window in about replicaHistoryPoints steps.
func TestReplicaHistory_AScaleToZeroAndBackIsTwoChanges(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Minute)
	since, until := now.Add(-4*time.Hour), now
	step := replicaHistoryStep(since, until)
	at := func(i int) string { return since.Add(time.Duration(i) * step).Format(time.RFC3339) }
	counts := func(base, from, to, dip int) []int {
		out := make([]int, replicaHistoryPoints)
		for i := range out {
			out[i] = base
			if i >= from && i < to {
				out[i] = dip
			}
		}
		return out
	}
	prom := &replicaProm{series: []string{
		replicaSeries("deployment", "payments", since, step, counts(1, 85, 88, 0)...),
		replicaSeries("deployment", "web", since, step, counts(3, 0, 0, 3)...),
		replicaSeries("statefulset", "db", since, step, counts(3, 100, replicaHistoryPoints, 2)...),
	}}
	res := replicaRead(t, prom, "shop", since, until)
	got := strings.Join(replicaRows(res), "; ")
	want := strings.Join([]string{"StatefulSet db 3→2 " + at(100), "Deployment payments 0→1 " + at(88), "Deployment payments 1→0 " + at(85)}, "; ")
	if got != want {
		t.Fatalf("replica changes\n%s\nwant\n%s", got, want)
	}
	if by := res.Summary["by_source"].(map[string]interface{}); by[replicaHistorySource] != 3 {
		t.Fatalf("by_source %v", by)
	}
	if len(prom.asked) != 1 || !strings.Contains(prom.asked[0], "/api/v1/query_range?") {
		t.Fatalf("asked %v, want one range query", prom.asked)
	}
	q := prom.asked[0]
	for _, part := range []string{"kube_deployment_spec_replicas", "kube_statefulset_replicas", "min_over_time", "namespace%3D%22shop%22", fmt.Sprintf("step=%d", int(step/time.Second))} {
		if !strings.Contains(q, part) {
			t.Errorf("the query %s does not hold %s", q, part)
		}
	}
	for _, ch := range res.Changes {
		if ch.What == "replicas" && (ch.By != "kube-state-metrics" || !strings.Contains(ch.Note, step.String())) {
			t.Fatalf("change %+v does not say where its count came from and at what step", ch)
		}
	}
}

// Without a namespace, outside a grant's namespaces or without a Prometheus nothing is asked and summary says why; a
// query Prometheus fails is not_read; an answer with no series says so. None of them is a zero.
func TestReplicaHistory_WhatWasNotReadIsSaidNotCountedAsNone(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Minute)
	since, until := now.Add(-time.Hour), now
	summaryOf := func(res *TimelineChangesResult, part string) string {
		m, _ := res.Summary[part].(map[string]string)
		return m[replicaHistorySource]
	}
	prom := &replicaProm{}
	res := replicaRead(t, prom, "", since, until)
	if !strings.Contains(summaryOf(res, "skipped"), "named namespace") || len(prom.asked) != 0 {
		t.Errorf("every namespace: skipped %q, asked %v", summaryOf(res, "skipped"), prom.asked)
	}
	res = replicaRead(t, nil, "shop", since, until)
	if !strings.Contains(summaryOf(res, "notes"), "no Prometheus") {
		t.Errorf("no Prometheus: notes %v", res.Summary["notes"])
	}
	res = replicaRead(t, &replicaProm{status: http.StatusServiceUnavailable}, "shop", since, until)
	if summaryOf(res, "not_read") == "" {
		t.Errorf("a failed query: not_read %v", res.Summary["not_read"])
	}
	res = replicaRead(t, &replicaProm{}, "shop", since, until)
	if !strings.Contains(summaryOf(res, "notes"), "no kube_deployment_spec_replicas") {
		t.Errorf("no series: notes %v", res.Summary["notes"])
	}
	for _, r := range []*TimelineChangesResult{res} {
		if by := r.Summary["by_source"].(map[string]interface{}); by[replicaHistorySource] != nil {
			t.Errorf("by_source %v, want null for what was not read", by)
		}
	}
}

// A workload whose count moved more than replicaHistoryRowsMax times lists the newest and counts them all.
func TestReplicaHistory_AWorkloadThatMovesOftenListsTheNewestAndCountsAll(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Minute)
	since, until := now.Add(-time.Hour), now
	step := replicaHistoryStep(since, until)
	var values []int
	for i := 0; i < 11; i++ {
		values = append(values, 2+i%2) // 10 changes
	}
	res := replicaRead(t, &replicaProm{series: []string{replicaSeries("deployment", "worker", until.Add(-11*step), step, values...)}}, "shop", since, until)
	rows := replicaRows(res)
	if len(rows) != replicaHistoryRowsMax || res.Summary["changes_total"] != 10 {
		t.Fatalf("rows %v, changes_total %v, want %d listed of 10", rows, res.Summary["changes_total"], replicaHistoryRowsMax)
	}
	last := res.Changes[len(res.Changes)-1]
	if !strings.Contains(last.Note, "10 count changes") {
		t.Fatalf("the oldest listed row's note %q", last.Note)
	}
}

// The step reads the window in about replicaHistoryPoints steps, never under replicaHistoryMinStep.
func TestReplicaHistory_TheStepFollowsTheWindow(t *testing.T) {
	now := time.Now()
	for window, want := range map[time.Duration]time.Duration{
		10 * time.Minute: replicaHistoryMinStep, time.Hour: replicaHistoryMinStep, 4 * time.Hour: 2 * time.Minute, 90 * 24 * time.Hour: 18 * time.Hour,
	} {
		if got := replicaHistoryStep(now.Add(-window), now); got != want {
			t.Errorf("window %s: step %s, want %s", window, got, want)
		}
	}
}
