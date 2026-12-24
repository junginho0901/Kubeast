package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// The console's logsearch/logql reads ?instant=true only while the dashboards module is on: with it off the query is
// read over the range as in 0.8.4 and the audit row has no instant.
func TestTheConsolesLogQLReadsInstantOnlyWithTheModuleOn(t *testing.T) {
	for _, c := range []struct {
		on   bool
		path string
	}{{false, "/loki/api/v1/query_range"}, {true, "/loki/api/v1/query"}} {
		f, _, m := newMetricPool(t, 2, QueryPoolOptions{})
		if c.on {
			f.h.SetModulesOn("dashboards")
		}
		w := httptest.NewRecorder()
		f.h.LogQLSearchAll(w, logSearchRequestAs(metricTarget(metricQuery, "&instant=true&step=60"), "self", "", podReader))
		if w.Code != http.StatusOK {
			t.Fatalf("module on=%v: %d %s", c.on, w.Code, w.Body)
		}
		asks := m.asks()
		if len(asks) != 1 || asks[0].path != c.path {
			t.Fatalf("module on=%v: asked %+v, want %s", c.on, asks, c.path)
		}
		if res := readLogResult(t, w); (res.ResultType == "vector") != c.on {
			t.Fatalf("module on=%v: resultType %q", c.on, res.ResultType)
		}
	}
}
