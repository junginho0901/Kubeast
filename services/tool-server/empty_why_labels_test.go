package main

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

// The label offered for one that is not there is the one the written name means: a word more than was written counts
// against a name, and a slip of one letter counts for it.
func TestTheClosestLabelName(t *testing.T) {
	names := strings.Fields("app_version container container_id exported_namespace image namespace node node_ip pod pod_id_hash pod_ip service service_port uid")
	for _, c := range [][2]string{
		{"pod_name", "pod"}, {"container_name", "container"}, {"node_name", "node"}, {"service_name", "service"},
		{"k8s_namespace_name", "namespace"}, {"kubernetes_namespace", "namespace"}, {"pod_ipp", "pod_ip"}, {"pdo_ip", "pod_ip"},
		{"namespce", "namespace"}, {"conatiner", "container"},
	} {
		said := wrongLabels([]labelMatcher{{c[0], "=", "x"}}, names, false, func(string) ([]string, bool, bool) { return []string{"y"}, false, true })
		if want := " The closest label to " + c[0] + " is " + c[1] + ","; !strings.HasPrefix(said, want) {
			t.Errorf("%s: %q, want %s", c[0], said, c[1])
		}
	}
	// nothing shared and no slip: no name is offered
	if said := wrongLabels([]labelMatcher{{"tier", "=", "x"}}, names, false, nil); said != "" {
		t.Errorf("%q", said)
	}
}

// The values of the labels of a range query are read over its window, not the last hour.
func TestWrongValuesAreReadInTheWindowOfTheQuery(t *testing.T) {
	t.Setenv("AI_EMPTY_RESULT_WHY", "true")
	t.Setenv("AI_EMPTY_RESULT_WHY_READ", "true")
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/prometheus/labels") {
			if r.URL.Query().Get("label") == "" {
				return 200, `{"available":true,"names":["pod"]}`
			}
			return 200, `{"available":true,"values":["web-old-1"]}`
		}
		if strings.HasPrefix(r.URL.Query().Get("query"), "count({__name__=") {
			return 200, `{"available":true,"results":[{"metric":{},"value":3}]}`
		}
		return 200, `{"available":true,"results":[]}`
	})
	_, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": `kube_pod_info{pod="web-old-1"}`, "since_time": "2026-11-12T00:00:00Z", "until_time": "2026-11-13T00:00:00Z"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	labelReads := 0
	for _, r := range *seen {
		if strings.HasSuffix(r.URL.Path, "/prometheus/labels") && r.URL.Query().Get("label") == "pod" {
			labelReads++
			if r.URL.Query().Get("start") != "1794441600" || r.URL.Query().Get("end") != "1794528000" {
				t.Errorf("%s", r.URL.RawQuery)
			}
		}
	}
	if labelReads == 0 {
		t.Error("no value read")
	}
}

// All the further reads of one empty answer have one limit together.
func TestTheReadsOfAnEmptyAnswerEndTogether(t *testing.T) {
	t.Setenv("AI_EMPTY_RESULT_WHY", "true")
	t.Setenv("AI_EMPTY_RESULT_WHY_READ", "true")
	was := whyEmptyTimeout
	whyEmptyTimeout = 250 * time.Millisecond
	t.Cleanup(func() { whyEmptyTimeout = was })
	fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasPrefix(r.URL.Query().Get("query"), "count(") {
			time.Sleep(150 * time.Millisecond)
			if !strings.HasPrefix(r.URL.Query().Get("query"), "count({__name__=") {
				return 200, `{"available":true,"results":[]}`
			}
			return 200, `{"available":true,"results":[{"metric":{},"value":3}]}`
		}
		if strings.HasSuffix(r.URL.Path, "/prometheus/labels") {
			time.Sleep(150 * time.Millisecond)
			return 200, `{"available":true,"names":["job","pod"],"values":["c"]}`
		}
		return 200, `{"available":true,"results":[]}`
	})
	began := time.Now()
	if _, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": `up{job="a",pod="b"}`}, bearer()); err != nil {
		t.Fatal(err)
	}
	if took := time.Since(began); took > 450*time.Millisecond {
		t.Errorf("took %s", took)
	}
}
