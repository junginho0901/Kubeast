package main

import (
	"net/http"
	"strings"
	"testing"
)

// The changes view asks for with_limit_effect only with AI_CHANGE_LIMIT_EFFECT on; the answer's limit_effect comes through as
// k8s-service gave it, and symptom_after_note says what it is only then, with or without ai.faultOnset's own note.
func TestChangeLimitEffect_AskedOnlyWhenOnAndSaidInTheNote(t *testing.T) {
	reply := `{"summary":{"changes_total":1,"by_source":{"rollouts":1}},"changes":[{"when":"2026-12-15T01:00:00Z","kind":"Deployment","name":"web","namespace":"shop","what":"rollout",` +
		`"changed":[{"field":"resources","container":"web"}],"limit_effect":{"window":"1h0m0s","after":{"replica_set":"web-2","read":"a to b","cpu_throttled":0.3},"before":{"replica_set":"web-1","read":"c to a","cpu_throttled":0.02}}}]}`
	for _, c := range []struct {
		on, onset string
	}{{"true", ""}, {"true", "true"}, {"", ""}, {"", "true"}} {
		t.Setenv("AI_CHANGE_LIMIT_EFFECT", c.on)
		t.Setenv("AI_FAULT_ONSET", c.onset)
		seen := fakeK8sService(t, func(r *http.Request) (int, string) { return 200, reply })
		out, err := handleTimeline(ctxFor("c1"), map[string]interface{}{"view": "changes", "namespace": "shop"}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		if got := strings.Contains((*seen)[0].URL.RawQuery, "with_limit_effect=true"); got != (c.on == "true") {
			t.Fatalf("%+v: asked %s", c, (*seen)[0].URL.RawQuery)
		}
		if !strings.Contains(out, `"cpu_throttled":0.3`) {
			t.Fatalf("limit_effect lost: %s", out)
		}
		note := strings.Contains(out, limitEffectNote)
		if note != (c.on == "true") {
			t.Fatalf("%+v: note %v in %s", c, note, out)
		}
	}
}
