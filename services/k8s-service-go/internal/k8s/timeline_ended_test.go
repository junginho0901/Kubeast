package k8s

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
)

func timelineEvents(t *testing.T, events []corev1.Event) *TimelineResult {
	t.Helper()
	res := &TimelineResult{}
	for i := range events {
		res.Events = append(res.Events, timelineEventRow(&events[i]))
	}
	return res
}

func endedOf(res *TimelineResult, name string) []string {
	var out []string
	for _, e := range res.Events {
		if object, _ := e["involved_object"].(map[string]interface{}); object["name"] == name {
			v, _ := e["ended_because"].(string)
			out = append(out, v)
		}
	}
	return out
}

// An event row about a pod the namespace's list does not hold, older than a minute, says gone; a pod the list holds, an
// event ten seconds old and a row about another kind do not; ten FailedCreate rows of a replaced ReplicaSet all say
// superseded; the newest ReplicaSet and a ReplicaSet list the caller may not read say nothing.
func TestTimelineEnded_RowsOfObjectsThatAreOver(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	web := startedPod("web-y", now.Add(-time.Hour))
	events := []corev1.Event{
		podEvent("app-1-x", "BackOff", "back-off", now.Add(-8*time.Minute), now.Add(-5*time.Minute), 3),
		podEvent("web-y", "Unhealthy", "probe failed", now.Add(-8*time.Minute), now.Add(-5*time.Minute), 3),
		podEvent("app-2-z", "BackOff", "back-off", now.Add(-time.Minute), now.Add(-10*time.Second), 1),
	}
	for i := 0; i < 10; i++ {
		events = append(events, setEvent("web-old", "FailedCreate", now.Add(-time.Duration(i+1)*time.Minute)))
	}
	events = append(events, setEvent("web-new", "FailedCreate", now.Add(-2*time.Minute)))
	sets := []appsv1.ReplicaSet{replicaSet("web-old", "web", "1", 1), replicaSet("web-new", "web", "2", 1)}
	s := endedAPI(t, []corev1.Pod{web}, events, sets, false)

	res := timelineEvents(t, events)
	original := append([]map[string]interface{}(nil), res.Events...)
	s.MarkTimelineEnded(context.Background(), res, now)
	if got := endedOf(res, "app-1-x"); len(got) != 1 || got[0] != EndedGone {
		t.Fatalf("app-1-x: %v", got)
	}
	for _, name := range []string{"web-y", "app-2-z", "web-new"} {
		if got := endedOf(res, name); got[0] != "" {
			t.Fatalf("%s: %v", name, got)
		}
	}
	old := endedOf(res, "web-old")
	if len(old) != 10 {
		t.Fatalf("web-old rows %d", len(old))
	}
	for _, v := range old {
		if v != EndedSuperseded {
			t.Fatalf("web-old: %v", old)
		}
	}
	// the rows another answer may share are never written to
	for i, e := range original {
		if _, ok := e["ended_because"]; ok {
			t.Fatalf("row %d of the shared list was changed", i)
		}
	}

	// the ReplicaSet list refused: no ReplicaSet row is marked, the pod rows are
	refused := endedAPI(t, []corev1.Pod{web}, events, sets, true)
	res = timelineEvents(t, events)
	refused.MarkTimelineEnded(context.Background(), res, now)
	for _, v := range endedOf(res, "web-old") {
		if v != "" {
			t.Fatalf("ReplicaSet list refused: %v", v)
		}
	}
	if got := endedOf(res, "app-1-x"); got[0] != EndedGone {
		t.Fatalf("app-1-x with the ReplicaSets refused: %v", got)
	}

	// nothing marked: the answer's bytes are those of the read
	quiet := timelineEvents(t, events[:2])
	before, _ := json.Marshal(quiet)
	endedAPI(t, []corev1.Pod{web, startedPod("app-1-x", now.Add(-time.Hour))}, events[:2], nil, false).MarkTimelineEnded(context.Background(), quiet, now)
	after, _ := json.Marshal(quiet)
	if string(before) != string(after) {
		t.Fatalf("an unmarked answer changed: %s %s", before, after)
	}
}
