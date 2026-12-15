package main

import (
	"net/http"
	"strings"
	"testing"
)

const scopeRoute = `{"silences":[` +
	`{"id":"s1","state":"active","matchers":[],"startsAt":"2026-11-07T00:00:00Z","endsAt":"2026-11-07T02:00:00Z","scope":"all"},` +
	`{"id":"s2","state":"active","matchers":[],"startsAt":"2026-11-07T00:00:00Z","endsAt":"2026-11-07T02:00:00Z","scope":"pattern"},` +
	`{"id":"s3","state":"active","matchers":[],"startsAt":"2026-11-07T00:00:00Z","endsAt":"2026-11-07T02:00:00Z","scope":"cluster"}]}`

// With AI_SILENCE_SCOPE_ALL a silence of scope all or pattern (k8s-service lists a pattern only when this cluster's label
// value meets it) is this cluster's, each row says applies_here; off, the counts and the answer are as they were.
func TestSilenceScopeAll_CountsAllAsThisCluster(t *testing.T) {
	fakeK8sService(t, func(*http.Request) (int, string) { return 200, scopeRoute })
	t.Setenv("AI_SILENCE_SCOPE_ALL", "")
	off, err := handleAlertsList(ctxFor("c1"), args{"silences": true}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, off)
	if m["this_cluster"] != float64(1) || m["other_scopes"] != float64(2) || strings.Contains(off, "applies_here") {
		t.Fatalf("off: %s", off)
	}
	t.Setenv("AI_SILENCE_SCOPE_ALL", "true")
	on, err := handleAlertsList(ctxFor("c1"), args{"silences": true}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m = decode(t, on)
	if m["this_cluster"] != float64(3) || m["other_scopes"] != float64(0) || m["total"] != float64(3) {
		t.Fatalf("on: %s", on)
	}
	rows, _ := m["silences"].([]interface{})
	want := map[string]interface{}{"s1": true, "s2": true, "s3": true}
	for _, r := range rows {
		row := r.(map[string]interface{})
		if row["applies_here"] != want[row["id"].(string)] {
			t.Fatalf("row %v", row)
		}
	}
}
