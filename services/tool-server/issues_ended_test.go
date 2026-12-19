package main

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

// anomaly_rank and the timeline's events view ask for with_ended only with ai.endedAcrossTools, ai.issuesEndedByObject and
// ai.causeDiscovery all on, and a finding's ended_because comes through as k8s-service gave it; the changes view never asks.
func TestEndedAcrossTools_AskedOnlyWithAllThreeSwitches(t *testing.T) {
	finding := `{"check":"restarts","target":"Pod/app-1-x","verdict":"anomalous","summary":"6 restarts","ended_because":"gone","background":"stopped"}`
	for _, c := range []struct {
		discovery, ended, across string
		asked                    bool
	}{
		{"true", "true", "true", true}, {"true", "true", "", false}, {"true", "", "true", false}, {"", "true", "true", false}, {"", "", "", false},
	} {
		t.Setenv("AI_CAUSE_DISCOVERY", c.discovery)
		t.Setenv("AI_ISSUES_ENDED_BY_OBJECT", c.ended)
		t.Setenv("AI_ENDED_ACROSS_TOOLS", c.across)
		seen := fakeK8sService(t, func(r *http.Request) (int, string) { return 200, anomalyReply([]string{finding}) })
		out, err := handleAnomalyRank(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		if got := strings.Contains((*seen)[0].URL.RawQuery, "with_ended=true"); got != c.asked {
			t.Fatalf("anomaly_rank %+v: asked %s", c, (*seen)[0].URL.RawQuery)
		}
		if !strings.Contains(out, `"ended_because":"gone"`) {
			t.Fatalf("answer %s", out)
		}
		seen = fakeK8sService(t, func(r *http.Request) (int, string) {
			return 200, timelineReply(t, []timelineRow{timelineEvent("Pod", "app-1-x", "Warning", time.Now().Add(-time.Hour))}, nil, timelineSummary(1, 1, 1, 1))
		})
		if _, err := handleTimeline(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer()); err != nil {
			t.Fatal(err)
		}
		if got := strings.Contains((*seen)[0].URL.RawQuery, "with_ended=true"); got != c.asked {
			t.Fatalf("timeline %+v: asked %s", c, (*seen)[0].URL.RawQuery)
		}
		seen = fakeK8sService(t, func(r *http.Request) (int, string) {
			return 200, `{"summary":{"changes_total":0,"by_source":{}},"changes":[]}`
		})
		_, _ = handleTimeline(ctxFor("c1"), map[string]interface{}{"namespace": "shop", "view": "changes"}, bearer())
		if len(*seen) > 0 && strings.Contains((*seen)[0].URL.RawQuery, "with_ended") {
			t.Fatalf("the changes view asked: %s", (*seen)[0].URL.RawQuery)
		}
	}
}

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

// anomaly_rank asks for with_peaks only with AI_ANOMALY_WORKLOAD_PEAKS on.
func TestAnomalyWorkloadPeaks_AskedOnlyWithItsSwitch(t *testing.T) {
	for _, c := range []struct {
		env   string
		asked bool
	}{{"true", true}, {"false", false}, {"", false}} {
		t.Setenv("AI_ANOMALY_WORKLOAD_PEAKS", c.env)
		seen := fakeK8sService(t, func(r *http.Request) (int, string) { return 200, anomalyReply(nil) })
		if _, err := handleAnomalyRank(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer()); err != nil {
			t.Fatal(err)
		}
		if got := strings.Contains((*seen)[0].URL.RawQuery, "with_peaks=true"); got != c.asked {
			t.Fatalf("%q: asked %s", c.env, (*seen)[0].URL.RawQuery)
		}
	}
}
