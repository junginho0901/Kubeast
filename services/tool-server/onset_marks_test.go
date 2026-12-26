package main

import (
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

// The events view's rollouts say what kept failing after each, of their own pods: a readiness failure once at a new
// pod's start is no such thing, a back-off that came twelve times is.
func TestOnsetMarks_EventsViewSaysWhatKeptFailingAfterEachRollout(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	blip := timelineEvent("Pod", "orders-5d78c5b58-kz8st", "Warning", now.Add(-4*time.Minute+2*time.Second))
	blip["reason"] = "Unhealthy"
	loop := timelineEvent("Pod", "web-7d9f4-x2k9p", "Warning", now.Add(-time.Minute))
	loop["reason"], loop["count"], loop["first_seen"] = "BackOff", 12, now.Add(-19*time.Minute).Format(time.RFC3339)
	old := timelineEvent("Pod", "notifier-1", "Warning", now.Add(-30*time.Second))
	old["reason"], old["count"], old["first_seen"] = "BackOff", 30, now.Add(-50*time.Minute).Format(time.RFC3339)
	events := []timelineRow{old, loop, blip}
	rollouts := []timelineRow{
		timelineRollout("Deployment", "orders", 2, now.Add(-4*time.Minute)),
		timelineRollout("Deployment", "catalog", 1, now.Add(-10*time.Minute)),
		timelineRollout("Deployment", "web", 3, now.Add(-20*time.Minute)),
	}
	read := func(value string, args map[string]interface{}, summary map[string]interface{}) map[string]interface{} {
		t.Helper()
		t.Setenv("AI_FAULT_ONSET", value)
		fakeK8sService(t, func(*http.Request) (int, string) { return 200, timelineReply(t, events, rollouts, summary) })
		out, err := handleTimeline(ctxFor("c1"), args, bearer())
		if err != nil {
			t.Fatal(err)
		}
		return decode(t, out)
	}
	after := func(got map[string]interface{}) map[string]interface{} {
		out := map[string]interface{}{}
		for _, r := range got["rollout_history"].([]interface{}) {
			row := r.(map[string]interface{})
			if v, ok := row["symptom_after"]; ok {
				out[row["name"].(string)] = v
			}
		}
		return out
	}
	whole := timelineSummary(3, 3, 3, 3)
	if got := read("", map[string]interface{}{"namespace": "shop"}, whole); len(after(got)) != 0 || got["symptom_after_note"] != nil {
		t.Fatalf("off: %v", got)
	}
	got := read("true", map[string]interface{}{"namespace": "shop"}, whole)
	marks := after(got)
	if len(marks["orders"].([]interface{})) != 0 || len(marks["catalog"].([]interface{})) != 0 {
		t.Fatalf("%v", marks)
	}
	web := marks["web"].([]interface{})
	if len(web) != 1 || web[0] != "Pod/web-7d9f4-x2k9p BackOff ×12 from "+now.Add(-19*time.Minute).Format(time.RFC3339) || got["symptom_after_note"] != symptomAfterNote {
		t.Fatalf("%v %v", marks, got["symptom_after_note"])
	}
	// the list holds the newest 3 of 40 and its oldest is after the orders rollout: nothing can be said of any rollout
	if marks := after(read("true", map[string]interface{}{"namespace": "shop"}, timelineSummary(40, 3, 40, 40))); len(marks) != 0 {
		t.Fatalf("cut: %v", marks)
	}
	// one kind, or Normal events only, say nothing of the rest
	for _, args := range []map[string]interface{}{{"namespace": "shop", "kind": "Deployment"}, {"namespace": "shop", "event_type": "Normal"}} {
		if marks := after(read("true", args, whole)); len(marks) != 0 {
			t.Fatalf("%v: %v", args, marks)
		}
	}
}

// The changes view's changes say which containers restarted after each: a rollout's own pods, anything in the namespace
// for another change; the restarts themselves are not marked, and without the pods source nothing is.
func TestOnsetMarks_ChangesViewSaysWhatRestartedAfterEachChange(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	at := func(d time.Duration) string { return now.Add(-d).Format(time.RFC3339) }
	changes := []map[string]interface{}{
		{"when": at(2 * time.Minute), "kind": "Pod", "name": "orders-5d78c5b58-kz8st", "namespace": "shop", "what": "container restarted", "reason": "Error (exit 1)"},
		{"when": at(5 * time.Minute), "kind": "Deployment", "name": "orders", "namespace": "shop", "what": "rollout"},
		{"when": at(30 * time.Minute), "kind": "ConfigMap", "name": "cfg", "namespace": "shop", "what": "data written"},
		{"when": at(40 * time.Minute), "kind": "Deployment", "name": "web", "namespace": "shop", "what": "rollout"},
		{"when": at(50 * time.Minute), "kind": "ConfigMap", "name": "other", "namespace": "elsewhere", "what": "data written"},
	}
	read := func(skipped map[string]interface{}) map[string]interface{} {
		t.Helper()
		t.Setenv("AI_FAULT_ONSET", "true")
		summary := map[string]interface{}{"changes_total": len(changes), "by_source": map[string]interface{}{"rollouts": 2, "configmaps": 2, "pods": 1}}
		if skipped != nil {
			summary["skipped"] = skipped
		}
		fakeK8sService(t, func(*http.Request) (int, string) {
			out, err := marshalJSON(map[string]interface{}{"changes": changes, "summary": summary})
			if err != nil {
				t.Fatal(err)
			}
			return 200, out
		})
		out, err := handleTimelineChanges(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		return decode(t, out)
	}
	got := read(nil)
	restart := "Pod/orders-5d78c5b58-kz8st container restarted (Error (exit 1)) at " + at(2*time.Minute)
	want := map[string][]string{"orders": {restart}, "cfg": {restart}, "web": {}, "other": {}}
	for _, c := range got["changes"].([]interface{}) {
		row := c.(map[string]interface{})
		name := row["name"].(string)
		marks, ok := row["symptom_after"].([]interface{})
		expected, wanted := want[name]
		if ok != wanted || len(marks) != len(expected) || (len(expected) == 1 && marks[0] != expected[0]) {
			t.Errorf("%s: %v (%v)", name, row["symptom_after"], ok)
		}
	}
	if got["symptom_after_note"] != symptomAfterNote {
		t.Fatalf("%v", got)
	}
	got = read(map[string]interface{}{"pods": "a grant limited to namespaces"})
	if strings.Contains(mustJSON(t, got), "symptom_after") {
		t.Fatalf("pods not read: %v", got)
	}
}

func mustJSON(t *testing.T, v interface{}) string {
	t.Helper()
	out, err := marshalJSON(v)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// A rollout's marks are of its own pods and ReplicaSets by the names its controller gives them: not a sibling's whose
// name starts with its own (cart, cart-api), and a ReplicaSet that cannot make pods counts.
func TestOnsetMarks_ARolloutTakesItsOwnObjectsOnly(t *testing.T) {
	long := strings.Repeat("n", 52)
	for _, c := range []struct {
		kind, workload, objectKind, object string
		own                                bool
	}{
		{"Deployment", "cart", "Pod", "cart-7d9f8b6c5d-x2x4k", true},
		{"Deployment", "cart", "Pod", "cart-api-7d9f8b6c5d-x2x4k", false},
		{"Deployment", "cart", "Pod", "cart-api-0", false},
		{"Deployment", "cart", "Pod", "cart-x2x4k", false},
		{"Deployment", "cart", "ReplicaSet", "cart-7d9f8b6c5d", true},
		{"Deployment", "cart", "ReplicaSet", "cart-api-7d9f8b6c5d", false},
		{"Deployment", long, "Pod", long + "-7d9f8x2x4k", true},
		{"Deployment", long + "nnnnnnnn", "Pod", long + "nnnnnnx2x4k", true},
		{"DaemonSet", "cart", "Pod", "cart-x2x4k", true},
		{"DaemonSet", "cart", "Pod", "cart-api-x2x4k", false},
		{"StatefulSet", "cart", "Pod", "cart-12", true},
		{"StatefulSet", "cart", "Pod", "cart-api-0", false},
		{"Deployment", "cart", "Service", "cart-7d9f8b6c5d", false},
	} {
		s := symptomSignal{namespace: "shop", kind: c.objectKind, name: c.object}
		if got := s.touches(c.kind, c.workload, "shop"); got != c.own {
			t.Errorf("%s %s takes %s %s: %v", c.kind, c.workload, c.objectKind, c.object, got)
		}
	}
}

// The same names judged here and by ai-service (tests/test_owned_names.py reads this file).
func TestOwnsObject_SharedNames(t *testing.T) {
	raw, err := os.ReadFile("testdata/owned_names.cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Kind       string `json:"kind"`
		Workload   string `json:"workload"`
		ObjectKind string `json:"object_kind"`
		Name       string `json:"name"`
		Own        bool   `json:"own"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil || len(cases) < 40 {
		t.Fatalf("%d %v", len(cases), err)
	}
	for _, c := range cases {
		if got := ownsObject(c.Kind, c.Workload, c.ObjectKind, c.Name); got != c.Own {
			t.Errorf("%s %s takes %s %s: %v", c.Kind, c.Workload, c.ObjectKind, c.Name, got)
		}
	}
}
