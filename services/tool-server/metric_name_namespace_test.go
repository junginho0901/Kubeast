package main

import (
	"net/http"
	"strings"
	"testing"
)

// A word is searched so that names holding its singular and its plural are both found.
func TestEitherNumberIsPartOfBothForms(t *testing.T) {
	for _, pair := range [][2]string{{"restart", "restarts"}, {"policy", "policies"}, {"query", "queries"}, {"status", "statuses"},
		{"process", "processes"}, {"byte", "bytes"}, {"batch", "batches"}, {"pod", "pods"}, {"key", "keys"}, {"job", "jobs"}} {
		for _, asked := range pair {
			found := eitherNumber(asked)
			for _, name := range pair {
				if !strings.Contains("app_"+name+"_total", found) {
					t.Errorf("%s searches %q, which %s does not hold", asked, found, name)
				}
			}
		}
	}
	// a last s alone comes off down to three letters; any other ending stays where fewer than four would be left
	for _, word := range []string{"tls", "dns", "cpu", "class", "redis", "결제", "series", "uses", "access", "process", "gas"} {
		if got := eitherNumber(word); got != word {
			t.Errorf("%s: %s", word, got)
		}
	}
}

// The namespace of the call goes to the read of the names, and the answer says how many of the listed ones it has.
func TestMetricsNamesAsksForTheNamespacesNamesFirst(t *testing.T) {
	t.Setenv("AI_METRIC_NAME_PARTS", "true")
	for _, c := range []struct{ namespace, pattern, searched, parts string }{
		{"shop", "pod_restarts", "pod_restart", "pod,restart"},
		{"billing-prod", "latencies", "latenc", ""},
	} {
		seen := fakeK8sService(t, func(*http.Request) (int, string) {
			return 200, `{"available":true,"metrics":[{"name":"a"}],"total":1,"truncated":false,"namespace_names":1}`
		})
		out, err := handlePrometheusMetrics(ctxFor("c1"), map[string]interface{}{"namespace": c.namespace, "pattern": c.pattern}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		q := (*seen)[0].URL.Query()
		m := decode(t, out)
		if q.Get("namespace") != c.namespace || q.Get("pattern") != c.searched || q.Get("parts") != c.parts || q.Get("spread") != "1" || q.Get("prefer") != c.pattern ||
			m["namespace"] != c.namespace || m["namespace_names"] != float64(1) || m["pattern"] != c.pattern {
			t.Errorf("%v: %s", q, out)
		}
	}
}
