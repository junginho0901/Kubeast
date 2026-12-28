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
		{`a @ end() > b{j="x"}`, true},
		{`a{j="x"} or a @ start()>5`, true},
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

// The second read's sentences are about the grant's namespaces too, with no read more than for the whole cluster.
func TestEmptyWhy_ALimitedGrantsSelectorSentencesNameItsNamespaces(t *testing.T) {
	t.Setenv("AI_EMPTY_RESULT_WHY", "true")
	t.Setenv("AI_EMPTY_RESULT_WHY_READ", "true")
	for _, c := range []struct {
		promql string
		want   []string
	}{
		{`m{route="/a"}`, []string{"in those namespaces: route is not a label of the series of m in those namespaces (their labels: pod)"}},
		{`m{pod="b"}`, []string{"in those namespaces, although", "or what matches is outside those namespaces and is not seen; labels of m in them: pod", "or what matches is outside them"}},
	} {
		reads := map[string]int{}
		for who, ctx := range map[string][]string{"limited": {"shop-a"}, "whole": nil} {
			seen := fakeK8sService(t, func(r *http.Request) (int, string) {
				if strings.HasSuffix(r.URL.Path, "/labels") {
					return 200, `{"names":["pod"]}`
				}
				if strings.Contains(r.URL.Query().Get("query"), "__name__") {
					return 200, `{"available":true,"results":[{"metric":{},"value":2}]}`
				}
				return 200, `{"available":true,"results":[]}`
			})
			out, err := handlePrometheusQuery(ctxFor("c1", ctx...), map[string]interface{}{"promql": c.promql}, bearer())
			if err != nil {
				t.Fatal(err)
			}
			reads[who] = len(*seen)
			why, _ := decode(t, out)["empty_why"].(string)
			for _, want := range c.want {
				if strings.Contains(why, want) != (who == "limited") {
					t.Fatalf("%s %s: %q in %s", who, c.promql, want, why)
				}
			}
		}
		if reads["limited"] != reads["whole"] {
			t.Fatalf("%s: reads %v", c.promql, reads)
		}
	}
}
