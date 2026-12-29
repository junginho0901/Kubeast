package main

import (
	"net/http"
	"strings"
	"testing"
)

// A period given with since is read as a range, as one given with since_time or until_time is: an instant value would be
// read as the value of the period.
func TestPrometheusQuery_SinceAloneReadsTheWindow(t *testing.T) {
	for _, c := range []struct {
		args map[string]interface{}
		path string
	}{
		{map[string]interface{}{"promql": "up", "since": "24h"}, "/prometheus/query_range"},
		{map[string]interface{}{"promql": "up", "since": "90m", "range": false}, "/prometheus/query_range"},
		{map[string]interface{}{"promql": "up"}, "/prometheus/query"},
	} {
		seen := fakeK8sService(t, func(*http.Request) (int, string) {
			return 200, `{"available":true,"results":[{"metric":{},"points":[[1700000000,"1"]]}]}`
		})
		out, err := handlePrometheusQuery(ctxFor("c1"), c.args, bearer())
		if err != nil {
			t.Fatal(err)
		}
		if got := (*seen)[0].URL.Path; !strings.HasSuffix(got, c.path) {
			t.Fatalf("%v: read %s, want %s: %s", c.args, got, c.path, out)
		}
	}
}
