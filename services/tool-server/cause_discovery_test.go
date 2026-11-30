package main

import (
	"context"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

// wiringRow is the issue check's MixedBackends row, which k8s-service gives only to a call with with_discovery.
const wiringRow = `,{"id":"Service/shop/frontend/MixedBackends","kind":"Service","name":"frontend","namespace":"shop","reason":"MixedBackends","severity":"warning","message":"its selector route=front matches the pods of 2 apps"}`

// The answers of issues and anomaly_rank as k8s-service gives them, and what each asks it, with AI_CAUSE_DISCOVERY at value.
func discoveryAnswers(t *testing.T, value string) (map[string]string, map[string]string) {
	t.Helper()
	t.Setenv("AI_CAUSE_DISCOVERY", value)
	asked, answers := map[string]string{}, map[string]string{}
	for tool, handler := range map[string]func(context.Context, map[string]interface{}, http.Header) (string, error){"issues": handleIssues, "anomaly_rank": handleAnomalyRank} {
		seen := fakeK8sService(t, func(r *http.Request) (int, string) {
			on := r.URL.Query().Get("with_discovery") == "true"
			if strings.HasSuffix(r.URL.Path, "/anomalies") {
				findings := []string{`{"check":"issues","target":"Pod/web-1","verdict":"anomalous","summary":"critical now: CrashLoopBackOff"}`}
				if on {
					findings = append(findings, `{"check":"issues","target":"Service/frontend","verdict":"anomalous","summary":"warning now: MixedBackends its selector route=front matches the pods of 2 apps"}`)
				}
				return 200, anomalyReply(findings)
			}
			row := ""
			if on {
				row = wiringRow
			}
			return 200, `{` + issuesWindow + `,"issues":[{"id":"Pod/shop/web-1","kind":"Pod","name":"web-1","namespace":"shop","reason":"CrashLoopBackOff","severity":"critical"}` + row + `]}`
		})
		out, err := handler(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		answers[tool], asked[tool] = out, (*seen)[0].URL.RawQuery
	}
	return answers, asked
}

// Off, neither tool asks for the wiring and the answers are the bytes they were, whatever off is written as.
func TestCauseDiscovery_OffNothingIsAskedAndTheAnswersAreAsBefore(t *testing.T) {
	want, asked := discoveryAnswers(t, "")
	for tool := range want {
		if strings.Contains(asked[tool], "with_discovery") || strings.Contains(want[tool], "wiring_note") {
			t.Fatalf("%s asked %s: %s", tool, asked[tool], want[tool])
		}
	}
	for _, value := range []string{"false", "0", "no", "t"} {
		got, gotAsked := discoveryAnswers(t, value)
		for tool := range want {
			if got[tool] != want[tool] || gotAsked[tool] != asked[tool] {
				t.Errorf("%q %s: %s asked %s", value, tool, got[tool], gotAsked[tool])
			}
		}
	}
}

// On, both ask for it, and an answer holding a wiring row says what it means near its start.
func TestCauseDiscovery_OnBothAskAndAWiringRowIsExplained(t *testing.T) {
	off, offAsked := discoveryAnswers(t, "")
	for _, value := range []string{"true", "1", "on", " yes "} {
		on, asked := discoveryAnswers(t, value)
		for tool := range off {
			q, _ := url.ParseQuery(asked[tool])
			// issues names the namespace too, for changed_near; anomaly_rank has it in its path
			if q.Get("with_discovery") != "true" || (tool == "issues") != (q.Get("namespace") == "shop") {
				t.Errorf("%q %s asked %s", value, tool, asked[tool])
			}
			q.Del("with_discovery")
			q.Del("namespace")
			if offQ, _ := url.ParseQuery(offAsked[tool]); q.Encode() != offQ.Encode() {
				t.Errorf("%q %s asked %s, off %s", value, tool, asked[tool], offAsked[tool])
			}
			m := decode(t, on[tool])
			if m["wiring_note"] != issuesWiringNote {
				t.Errorf("%q %s: %s", value, tool, on[tool])
			}
		}
		if i := strings.Index(on["issues"], `"wiring_note"`); i < 0 || i > strings.Index(on["issues"], `"counts"`) {
			t.Errorf("%q: the note is not ahead of the rows: %s", value, on["issues"])
		}
	}
	// a row with changed_near says what that is, near the start
	t.Setenv("AI_CAUSE_DISCOVERY", "true")
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{` + issuesWindow + `,"issues":[{"id":"Pod/shop/web-1","kind":"Pod","name":"web-1","namespace":"shop","reason":"CrashLoopBackOff","severity":"critical",` +
			`"changed_near":[{"when":"2026-10-14T23:00:00Z","kind":"ConfigMap","name":"web","what":"written","relation":"config","from_start":"1m0s before"}]}]}`
	})
	out, err := handleIssues(ctxFor("c1"), map[string]interface{}{"namespace": "shop"}, bearer())
	if err != nil || decode(t, out)["changes_note"] != issuesChangesNote || strings.Index(out, `"changes_note"`) > strings.Index(out, `"counts"`) {
		t.Errorf("changed_near: %v %s", err, out)
	}
	// a row of another kind or reason is no wiring row
	result := map[string]interface{}{}
	noteWiring(result, []map[string]interface{}{{"kind": "Service", "reason": "NoReadyEndpoints"}, {"kind": "Pod", "reason": "MixedBackends"}})
	if len(result) != 0 {
		t.Errorf("noted %v", result)
	}
}
