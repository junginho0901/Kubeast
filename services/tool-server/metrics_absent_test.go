package main

import (
	"net/http"
	"regexp"
	"strings"
	"testing"
)

// With AI_METRICS_ABSENT_PROMETHEUS on and a Prometheus that answers, a cluster without metrics-server says where to read
// usage; with none (or a refusal) the words are those of before; off, they are the bytes of before and nothing is asked.
func TestMetricsAbsent_NamesPrometheusOnlyWhenOnAndConnected(t *testing.T) {
	const before = "This cluster has no metrics-server, so CPU/memory usage is not available. Use k8s_describe_resource (requests, limits, restarts) and k8s_get_events instead, and say that usage figures are unavailable here."
	for _, c := range []struct {
		name, on string
		status   int
		body     string
		want     string
		asked    bool
	}{
		{"on, connected", "true", 200, `{"available":true,"source":"external"}`, metricsAbsentWithPrometheus, true},
		{"on, none", "true", 200, `{"available":false,"source":"none"}`, before, true},
		{"on, refused", "true", 403, `{"detail":"no"}`, before, true},
		{"off, connected", "", 200, `{"available":true}`, before, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Setenv("AI_METRICS_ABSENT_PROMETHEUS", c.on)
			seen := fakeK8sService(t, func(r *http.Request) (int, string) { return c.status, c.body })
			fakeKubectl(t, func(args []string) (string, error) { return kubectlErr("error: Metrics API not available") })
			out, err := handleGetNodeMetrics(ctxFor("c1"), nil, bearer())
			if err != nil {
				t.Fatal(err)
			}
			m := decode(t, out)
			if m["alternative"] != c.want {
				t.Fatalf("alternative %q, want %q", m["alternative"], c.want)
			}
			if asked := len(*seen) > 0; asked != c.asked {
				t.Fatalf("asked %v: %v", asked, *seen)
			}
		})
	}
	// a grant limited to namespaces is refused prometheus_query unless the scoped reads are on: the words do not send it there
	for _, scoped := range []string{"", "true"} {
		t.Setenv("AI_METRICS_ABSENT_PROMETHEUS", "true")
		t.Setenv(promNamespaceScopedReadsEnv, scoped)
		fakeK8sService(t, func(r *http.Request) (int, string) { return 200, `{"available":true}` })
		fakeKubectl(t, func(args []string) (string, error) { return kubectlErr("error: Metrics API not available") })
		out, err := handleGetNodeMetrics(ctxFor("c1", "shop"), nil, bearer())
		if err != nil {
			t.Fatal(err)
		}
		if got := decode(t, out)["alternative"] == metricsAbsentWithPrometheus; got != (scoped == "true") {
			t.Fatalf("a limited grant with scoped reads %q: %s", scoped, out)
		}
	}
	for _, words := range []string{metricsAbsentWithPrometheus} {
		if regexp.MustCompile(`\b[0-9]+\b`).MatchString(words) || strings.Contains(words, "container_") || strings.Contains(words, "_total") {
			t.Fatalf("the new words hold a number or a metric name: %s", words)
		}
	}
}
