package main

import (
	"net/http"
	"testing"
)

// Which of the cluster's trace stores a trace tool reads is passed to k8s-service on every read it makes.
func TestATraceToolReadsTheStoreNamed(t *testing.T) {
	for _, tool := range []string{"traces_search", "traces_get", "traces_tags", "traces_metrics", "traces_compare"} {
		seen := fakeK8sService(t, func(*http.Request) (int, string) { return 200, `{}` })
		a := map[string]interface{}{"source": "second", "traceql": "{}", "trace_id": "ab12"}
		if _, err := buildToolRegistry()[tool].Handler(ctxFor("c1"), a, bearer()); err != nil {
			t.Fatalf("%s: %v", tool, err)
		}
		if len(*seen) == 0 {
			t.Fatalf("%s: no read", tool)
		}
		for _, r := range *seen {
			if got := r.URL.Query().Get("source"); got != "second" {
				t.Errorf("%s %s: source %q", tool, r.URL.Path, got)
			}
		}
	}
}
