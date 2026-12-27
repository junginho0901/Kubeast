package main

import (
	"net/http"
	"strings"
	"testing"
)

// The AI's cluster list does not call an unknown status "never checked" alone: with health checks off a checked one reads so too.
func TestTheClusterListNoteSaysUnknownMayBeChecksOff(t *testing.T) {
	fakeAuthService(t, func(r *http.Request) (int, string) { return 200, `{"items":[]}` })
	out, err := handleClustersList(ctxFor("c1"), nil, bearer())
	if err != nil || !strings.Contains(out, "unknown = never checked, or health checks are off") {
		t.Fatalf("%s %v", out, err)
	}
}

// A kept Prometheus that does not answer is not offered in the place of an absent metrics-server.
func TestAPrometheusThatDoesNotAnswerIsNotCalledConnected(t *testing.T) {
	t.Setenv("AI_METRICS_ABSENT_PROMETHEUS", "true")
	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, `{"available":true,"unanswered":true}` })
	fakeKubectl(t, func(args []string) (string, error) { return kubectlErr("error: Metrics API not available") })
	out, err := handleGetNodeMetrics(ctxFor("c1"), nil, bearer())
	if err != nil || strings.Contains(out, "Prometheus is connected") {
		t.Fatalf("%s %v", out, err)
	}
}
