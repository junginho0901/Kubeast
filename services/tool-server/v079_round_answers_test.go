package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// The v0.7.9 switches tool-server reads or passes on, each unset: what the chart renders with them set off.
var v079ToolServerSwitches = []string{
	"AI_TIMELINE_CHANGES", "ALERT_INVESTIGATION_ENABLED", "ALERT_INVESTIGATION_CHANGES_FIRST", "CALL_GRAPH_ENABLED",
	"ANOMALY_RANK_ENABLED", "AI_TOOL_RESULT_DETAILS", "AI_TOOL_RESULTS_JSON", "LOG_SEARCH_QUERY_MAX_BYTES", "REDACTION_NUMBERED",
	"AI_CAUSE_MODE", "AI_LOG_READ_WHOLE", "AI_SERVICE_KNOWLEDGE",
}

// What k8s-service and kubectl answer the round, fixed.
const (
	roundTimelineAnswer = `{"namespace":"shop","window":{"since":"2026-11-15T00:00:00Z","until":"2026-11-15T04:00:00Z"},` +
		`"summary":{"events_total":2,"rollouts_total":1},"events_shown":1,"events_matching":2,"events_note":"newest 1 of 2",` +
		`"events":[{"type":"Warning","reason":"BackOff","object":"Pod/web-1","message":"Back-off restarting failed container app",` +
		`"first_timestamp":"2026-11-15T03:50:00Z","last_timestamp":"2026-11-15T03:58:00Z","count":7}],` +
		`"rollouts":[{"kind":"Deployment","name":"web","revision":4,"created":"2026-11-15T03:40:00Z"}]}`
	roundGraphAnswer = `{"summary":{"nodes":2,"edges":1,"by_kind":{"Deployment":1,"Service":1}},` +
		`"nodes":[{"id":"Deployment/shop/web","kind":"Deployment","name":"web","namespace":"shop","health":"warn"},` +
		`{"id":"Service/shop/web","kind":"Service","name":"web","namespace":"shop","health":"ok"}],` +
		`"edges":[{"source":"Service/shop/web","target":"Deployment/shop/web","type":"selector"}]}`
	// cut by k8s-service (1 of 3 series), which AI_TOOL_RESULT_DETAILS would say in a cut field
	roundLogQLAnswer = `{"resultType":"matrix","series":[{"metric":{"pod":"web-1"},"values":[[1763178000,"12"],[1763178300,"30"]]}],` +
		`"seriesTotal":3,"truncated":true,"effectiveQuery":"sum by (pod) (count_over_time({namespace=\"shop\"} |= \"error\" [5m]))"}`
)

// sha256 of each answer, masked as it leaves tool-server, and of what tool-server asked k8s-service, as main d58cf599
// gives them; logs_query and asked have what a query that picks error lines by their words says and reads since, with
// no switch.
var v078RoundAnswers = map[string]string{
	"timeline":                "f926c99f44753357f21d03080289e1a471565aa3cb37f2dbe6de675af3a317ab",
	"timeline without window": "f926c99f44753357f21d03080289e1a471565aa3cb37f2dbe6de675af3a317ab",
	"resource_graph":          "23a16d58c646f67889f593db831813209aee99430c63c89ade55773039174e2a",
	"logs_query":              "c2caac222bce32908c64dbeb6ecc8128b8a11d6b68cb44e7a58f8fe47a761776",
	"metrics_query":           "50e1e0f2e6300ff82c27600dd4f61cd6f180c9f3210601d4f242ae53794dd489",
	"k8s_get_pod_logs":        "353698581b52736c100e9d05ff58e48c8625fb6b4e2b6a8fd88cb6d9072e9798",
	"asked":                   "abef9bcafd926e3f982f0cc8a0c7e4b927932c1b56fe0078bf7c87401d3a2d6a",
}

// With every v0.7.9 switch off, what tool-server answers the tools of test_v079_switches_off.py's round, over a fixed
// k8s-service and kubectl, masked with REDACTION_PII on as it leaves tool-server, and what it asks k8s-service for
// them, are main's (0.7.8's), held as sha256: a switch's change to a handler or to the masking that reaches the model
// with the switch off shows here.
//
// The arguments are the round's with windows no clock moves, so two are not the ones the Python pin's dispatch sends:
// timeline reads since_time "6h" (the Python round a fixed RFC3339 time, whose hours grow with the clock) and logs_query
// a fixed since_time/until_time (the Python round since "1h"). Beside the round, a timeline call without a window and
// an empty instant metrics_query reach the answers AI_TOOL_RESULT_DETAILS gives a default_window and an empty_reason.
func TestWithEveryV079SwitchOffTheRoundsAnswersAreV078s(t *testing.T) {
	for _, name := range v079ToolServerSwitches {
		t.Setenv(name, "")
	}
	t.Setenv("REDACTION_ENABLED", "")
	t.Setenv("REDACTION_DISABLE", "")
	t.Setenv("REDACTION_PII", "true") // a 0.7.8 switch: the masking a tool's answer gets with it on
	was := redactOpts
	redactOpts = redact.FromEnv()
	t.Cleanup(func() { redactOpts = was })
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		switch {
		case strings.Contains(r.URL.Path, "/timeline"):
			return 200, roundTimelineAnswer
		case strings.Contains(r.URL.Path, "/resource-graph"):
			return 200, roundGraphAnswer
		case strings.Contains(r.URL.Path, "/logsearch/logql"):
			return 200, roundLogQLAnswer
		case strings.HasSuffix(r.URL.Path, "/prometheus/query"):
			return 200, `{"available":true,"results":[]}`
		}
		return 404, `{"detail":"not served by the stand-in"}`
	})
	logs := []string{"2026-11-15T03:58:01Z ERROR java.lang.OutOfMemoryError: Java heap space",
		"2026-11-15T03:58:02Z WARN paging ann@example.com at 010-1234-5678", "2026-11-15T03:58:03Z INFO shutting down"}
	kubeletLogs(t, logs)
	// the whole log read's runner prints the same lines, so with AI_LOG_READ_WHOLE set k8s_get_pod_logs would answer the
	// whole read's text: the switch's place in v079ToolServerSwitches is what keeps the round's answer the tail read's
	servedLines := kubectlLinesExec
	kubectlLinesExec = func(ctx context.Context, _ []string, line func([]byte, int) bool) ([]byte, error) {
		for _, l := range logs {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if !line([]byte(l), len(l)+1) {
				break
			}
		}
		return nil, nil
	}
	t.Cleanup(func() { kubectlLinesExec = servedLines })
	for _, c := range []struct {
		tool    string
		handler func(context.Context, map[string]interface{}, http.Header) (string, error)
		args    args
	}{
		// windows a clock does not move: a relative start for timeline, a fixed one for LogQL
		{"timeline", handleTimeline, args{"namespace": "shop", "since_time": "6h"}},
		{"timeline without window", handleTimeline, args{"namespace": "shop"}},
		{"resource_graph", handleResourceGraph, args{"namespace": "shop"}},
		{"logs_query", handleLokiQuery, args{"logql": `sum by (pod) (count_over_time({namespace="shop"} |= "error" [5m]))`, "namespace": "shop",
			"since_time": "2026-11-15T03:00:00Z", "until_time": "2026-11-15T04:00:00Z", "step": 300}},
		{"metrics_query", handlePrometheusQuery, args{"promql": `kube_pod_container_status_restarts_total{namespace="shop"}`}},
		{"k8s_get_pod_logs", handleGetPodLogs, args{"namespace": "shop", "pod_name": "web-1", "tail_lines": 20, "container": "app"}},
	} {
		out, err := c.handler(ctxFor("c1"), c.args, bearer())
		if err != nil {
			out = "error: " + err.Error()
		}
		out, _ = redactToolOutput(out)
		out = beforeRename.Replace(out)
		if got := roundSHA(out); got != v078RoundAnswers[c.tool] {
			t.Errorf("%s answers %s, 0.7.8 %s:\n%s", c.tool, got, v078RoundAnswers[c.tool], out)
		}
	}
	var asked []string
	for _, r := range *seen {
		q := r.URL.Query()
		keys := make([]string, 0, len(q))
		for k := range q {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		var parts []string
		for _, k := range keys {
			parts = append(parts, fmt.Sprintf("%s=%s", k, strings.Join(q[k], ",")))
		}
		asked = append(asked, r.Method+" "+r.URL.Path+"?"+strings.Join(parts, "&"))
	}
	if got := roundSHA(strings.Join(asked, "\n")); got != v078RoundAnswers["asked"] {
		t.Errorf("asked k8s-service %s, 0.7.8 %s:\n%s", got, v078RoundAnswers["asked"], strings.Join(asked, "\n"))
	}
}

func roundSHA(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}
