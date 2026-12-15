package main

import (
	"net/http"
	"strings"
	"testing"
)

// with_ended is asked of the issue check only with AI_ISSUES_ENDED_BY_OBJECT and AI_CAUSE_DISCOVERY both on, and a row's
// ended_because comes through to the model as k8s-service gave it; off, the query and the answer are as they were.
func TestIssuesEnded_AskedOnlyWithBothSwitches(t *testing.T) {
	row := `{"id":"Pod/shop/api-1","kind":"Pod","name":"api-1","namespace":"shop","reason":"BackOff","severity":"warning","ended_because":"gone","timing":{"still":"no"}}`
	for _, c := range []struct {
		discovery, ended string
		asked            bool
	}{
		{"true", "true", true}, {"true", "", false}, {"", "true", false}, {"", "", false},
	} {
		t.Setenv("AI_CAUSE_DISCOVERY", c.discovery)
		t.Setenv("AI_ISSUES_ENDED_BY_OBJECT", c.ended)
		seen := fakeK8sService(t, func(r *http.Request) (int, string) {
			return 200, `{` + issuesWindow + `,"issues":[` + row + `]}`
		})
		out, err := handleIssues(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		if got := strings.Contains((*seen)[0].URL.RawQuery, "with_ended=true"); got != c.asked {
			t.Fatalf("discovery %q ended %q: asked %s", c.discovery, c.ended, (*seen)[0].URL.RawQuery)
		}
		if !strings.Contains(out, `"ended_because":"gone"`) {
			t.Fatalf("answer %s", out)
		}
	}
}
