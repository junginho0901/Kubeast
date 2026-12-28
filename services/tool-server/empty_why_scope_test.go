package main

import (
	"net/http"
	"strings"
	"testing"
)

// A grant limited to namespaces reads those namespaces only, so an empty count is not said as the store's: what is
// outside them, or has no namespace label, is not seen.
func TestEmptyWhy_ALimitedGrantIsNotToldTheStoreHasNoSeries(t *testing.T) {
	t.Setenv("AI_EMPTY_RESULT_WHY", "true")
	t.Setenv("AI_EMPTY_RESULT_WHY_READ", "true")
	for _, c := range []struct{ count, want string }{
		{`{"available":true,"results":[]}`, "does not say whether the metric is scraped"},
		{`{"available":true,"results":[{"metric":{},"value":4}]}`, "shop-a) the query reads 4 series named node_load1"},
	} {
		fakeK8sService(t, func(r *http.Request) (int, string) {
			if strings.HasSuffix(r.URL.Path, "/metrics") {
				return 200, `{"metrics":[]}`
			}
			return promReply(r, c.count)
		})
		out, err := handlePrometheusQuery(ctxFor("c1", "shop-a"), map[string]interface{}{"promql": `node_load1{instance="x"}`}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		why, _ := decode(t, out)["empty_why"].(string)
		if !strings.Contains(why, c.want) {
			t.Fatalf("no %q in %s", c.want, why)
		}
		for _, untrue := range []string{"store holds no series", "it is not scraped now", " in the store", "may not run the exporter"} {
			if strings.Contains(out, untrue) {
				t.Fatalf("%q said to a limited grant: %s", untrue, out)
			}
		}
	}
}

// offset and @ stand between a selector and the comparison after it; the comparison still filters.
func TestEmptyWhy_AComparisonAfterOffsetOrAtFilters(t *testing.T) {
	t.Setenv("AI_EMPTY_RESULT_WHY", "true")
	count := `{"available":true,"results":[{"metric":{},"value":3}]}`
	for _, c := range []struct {
		promql string
		filter bool
	}{
		{`a{j="x"} offset 5m > b{j="x"}`, true},
		{`a{j="x"} offset -1h30m != b{j="x"}`, true},
		{`a{j="x"} @ 1609746000 > b{j="x"}`, true},
		{`a{j="x"} @ end() offset 5m <= b{j="x"}`, true},
		{`sum(a{j="x"}) > b{j="x"} offset 5m`, true},
		{`sum(a{j="x"} offset 5m)`, false},
		{`a{j="offset 5m > b"} offset 5m`, false},
	} {
		fakeK8sService(t, func(r *http.Request) (int, string) { return promReply(r, count) })
		out, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": c.promql}, bearer())
		if err != nil || strings.Contains(out, "filtered every series out") != c.filter || strings.Contains(out, "an empty answer is the answer") != c.filter {
			t.Fatalf("%s: %v %s", c.promql, err, out)
		}
	}
}
