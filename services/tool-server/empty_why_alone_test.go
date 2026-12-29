package main

import (
	"strings"
	"testing"
)

// "Each value is there on its own" is a claim about the matchers. It is made only where nothing else in the query, or in
// the time the store was asked over, could have left the answer empty.
func TestValuesAloneAreNotSaidWhereSomethingElseCanLeaveNothing(t *testing.T) {
	const said = "there on its own"
	for _, c := range []struct {
		first, one, second, two, metric, other, word string
	}{
		{"namespace", "shop", "app", "web", "kube_pod_status_phase", "pod", "timeout"},
		{"tenant", "주문-kr", "component", "relay", "queue_messages_ready", "shard", "지연"},
	} {
		labels := map[string][]string{c.first: {c.one}, c.second: {c.two}, c.other: {c.two + "-1"}}
		selector := "{" + c.first + `="` + c.one + `",` + c.second + `="` + c.two + `"`
		why := func(t *testing.T, tool ToolHandler, args map[string]interface{}) string {
			out, err := tool(ctxFor("c1"), args, bearer())
			if err != nil {
				t.Fatal(err)
			}
			text, _ := decode(t, out)["empty_why"].(string)
			if text == "" || strings.Contains(text, "failed") {
				t.Fatalf("empty_why %q", text)
			}
			return text
		}

		for _, log := range []struct {
			name, backend string
			args          map[string]interface{}
		}{
			{"a word in VictoriaLogs", "victorialogs", map[string]interface{}{"logql": selector + "} " + c.word}},
			{"a day in Loki", "loki", map[string]interface{}{"logql": selector + "}", "since": "24h"}},
		} {
			whyOn(t)
			t.Setenv("LOG_SEARCH_BACKEND", log.backend)
			labelStore(t, labels)
			if got := why(t, handleLokiQuery, log.args); strings.Contains(got, said) {
				t.Errorf("%s, %s: %q", c.first, log.name, got)
			}
		}

		for _, negated := range []string{c.other + `!~"` + c.two + `-.*"`, c.other + `!="` + c.two + `-1"`} {
			whyOn(t)
			labelStore(t, labels)
			if got := why(t, handlePrometheusQuery, map[string]interface{}{"promql": c.metric + selector + "," + negated + "}"}); strings.Contains(got, said) {
				t.Errorf("%s: %q", negated, got)
			}
		}

		// two = matchers and nothing else: then it is said, also when a value holds the letters of a negation
		for _, held := range []string{c.two, "a!=b"} {
			whyOn(t)
			labelStore(t, map[string][]string{c.first: {c.one}, c.second: {held}})
			query := c.metric + "{" + c.first + `="` + c.one + `",` + c.second + `="` + held + `"}`
			if got := why(t, handlePrometheusQuery, map[string]interface{}{"promql": query}); !strings.Contains(got, said) {
				t.Errorf("%s: %q", query, got)
			}
		}
	}
}
