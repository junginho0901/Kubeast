package main

import (
	"context"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// Attributes of other scopes were not checked, so the list is not said to hold every attribute of the query.
func TestAnEmptyTraceSearchClaimsOnlyWhatWasChecked(t *testing.T) {
	fakeK8sService(t, func(*http.Request) (int, string) { return 200, `{"scopes":{"resource":["service.name"]}}` })
	why := tracesMoreWhy(ctxFor("c1"), bearer(), "", `{ resource.service.name = "a" && event.name = "x" }`, url.Values{})
	if strings.Contains(why, "Every attribute") || !strings.Contains(why, "resource. and span.") {
		t.Fatal(why)
	}
}

// A search for a value the answer hides finds no line whatever the log holds, and says so.
func TestAGrepForAHiddenValueSaysSo(t *testing.T) {
	saved := redactOpts
	t.Cleanup(func() { redactOpts = saved })
	redactOpts = redact.Options{Enabled: true, PII: true, Disabled: map[string]bool{}}
	lines := background(50, logDay, 1e9, serviceLine)
	lines[10].text = "INFO login jane.doe@example.com token=ghp_0123456789abcdefghijklmnopqrstuvwxyz"
	const email, secret = "jane.doe@example.com", "ghp_0123456789abcdefghijklmnopqrstuvwxyz"
	// the whole read searches lines with credentials masked alone, the tail read with personal data masked too
	for _, c := range []struct{ whole, grep string }{{"true", secret}, {"false", secret}, {"false", email}} {
		t.Setenv("AI_LOG_READ_WHOLE", c.whole)
		onePod(lines).serve(t)
		if c.whole == "false" {
			fakeKubectl(t, func([]string) (string, error) { return lines[10].text + "\n", nil })
		}
		out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "grep": c.grep})
		if !strings.Contains(out, "0 of") || !strings.Contains(out, "hides") {
			t.Errorf("%v: %s", c, out)
		}
	}
}

// A pod with a default-container annotation: its runs are that container's, and an init container has runs too.
func TestTheRunsOfTheDefaultAndOfAnInitContainer(t *testing.T) {
	fakeKubectl(t, func([]string) (string, error) {
		return `{"items":[{"metadata":{"name":"web-1","annotations":{"kubectl.kubernetes.io/default-container":"app"}},"status":{
"containerStatuses":[{"name":"app","state":{"running":{"startedAt":"2026-12-01T00:00:00Z"}}},{"name":"proxy","state":{"running":{"startedAt":"2026-12-01T00:00:00Z"}}}],
"initContainerStatuses":[{"name":"setup","state":{"terminated":{"exitCode":1,"reason":"Error","startedAt":"2026-12-01T00:00:00Z","finishedAt":"2026-12-01T00:00:01Z"}}}]}}]}`, nil
	})
	r := &wholeLogRead{ask: wholeLogAsk{namespace: "shop", pod: "web-1"}}
	r.readRuns(context.Background(), http.Header{})
	if r.readContainer != "app" || len(r.runsOf("")) != 1 || len(r.runsOf("setup")) != 1 {
		t.Fatalf("%q %v", r.readContainer, r.runs)
	}
}
