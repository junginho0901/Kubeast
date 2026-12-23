package main

import (
	"net/http"
	"strings"
	"testing"
)

// k8s-service tells a native histogram answer it cut: samples_total (samples left out), histogram_cut (buckets merged or
// histograms left out). Each makes the tool's answer truncated with a hint, whatever else the answer holds.
func TestPrometheusQueryMarksACutNativeHistogramAnswerTruncated(t *testing.T) {
	cases := map[string]string{
		"samples":          `{"metric":{},"points":[],"samples_total":480,"histograms":[{"t":1,"buckets":[]}]}`,
		"buckets":          `{"metric":{},"value":null,"histogram_cut":true,"histogram":{"t":1,"buckets_total":40,"buckets":[]}}`,
		"left out":         `{"metric":{},"value":null,"histogram_cut":true,"histogram_dropped":true}`,
		"buckets in range": `{"metric":{},"points":[],"histogram_cut":true,"histograms":[{"t":1,"buckets_total":40,"buckets":[]}]}`,
	}
	for name, item := range cases {
		fakeK8sService(t, func(r *http.Request) (int, string) {
			return 200, `{"available":true,"results":[` + item + `]}`
		})
		out, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": "own_hist_" + name}, bearer())
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		m := decode(t, out)
		hint, _ := m["hint"].(string)
		if m["truncated"] != true || hint == "" {
			t.Errorf("%s: truncated=%v hint=%q", name, m["truncated"], hint)
		}
		if name != "samples" && !strings.Contains(hint, "histogram_quantile") {
			t.Errorf("%s: the hint says how to ask again: %q", name, hint)
		}
	}
}

// An answer nothing was cut from is not marked.
func TestPrometheusQueryLeavesAWholeNativeHistogramAnswerUnmarked(t *testing.T) {
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"available":true,"results":[{"metric":{},"value":null,"histogram":{"t":1,"buckets":[]}}]}`
	})
	out, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": "own_hist_whole"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if m := decode(t, out); m["truncated"] != nil {
		t.Errorf("%v", m["truncated"])
	}
}
