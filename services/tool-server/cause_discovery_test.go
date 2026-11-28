package main

import (
	"context"
	"net/http"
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
			if got := strings.Replace(strings.Replace(asked[tool], "&with_discovery=true", "", 1), "with_discovery=true", "", 1); got != offAsked[tool] || got == asked[tool] {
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
	// a row of another kind or reason is no wiring row
	t.Setenv("AI_CAUSE_DISCOVERY", "true")
	result := map[string]interface{}{}
	noteWiring(result, []map[string]interface{}{{"kind": "Service", "reason": "NoReadyEndpoints"}, {"kind": "Pod", "reason": "MixedBackends"}})
	if len(result) != 0 {
		t.Errorf("noted %v", result)
	}
}
