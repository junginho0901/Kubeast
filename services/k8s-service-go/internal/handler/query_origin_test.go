package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/prometheus/client_golang/prometheus"
)

// originCounts reads the origin counts as the registry serves them, "<screen>/<kind>/<caller>".
func originCounts(t *testing.T) map[string]float64 {
	t.Helper()
	reg := prometheus.NewRegistry()
	reg.MustRegister(queryOriginReads)
	families, err := reg.Gather()
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]float64{}
	for _, f := range families {
		for _, s := range f.GetMetric() {
			l := map[string]string{}
			for _, p := range s.GetLabel() {
				l[p.GetName()] = p.GetValue()
			}
			got[l["screen"]+"/"+l["panel_kind"]+"/"+l["caller"]] = s.GetCounter().GetValue()
		}
	}
	return got
}

func originCount(t *testing.T, screen, kind, caller string) float64 {
	return originCounts(t)[screen+"/"+kind+"/"+caller]
}

// A read says where it comes from and is counted under a name from a fixed list; what the client makes up counts as
// "other", so no person, cluster or query becomes a series.
func TestQueryReadsAreCountedByScreenKindAndCallerOnly(t *testing.T) {
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {})
	serve := func(origin string) {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/prometheus/query_range", nil)
		if origin != "" {
			r.Header.Set(QueryOriginHeader, origin)
		}
		QueryOrigin(ok).ServeHTTP(httptest.NewRecorder(), r)
	}
	before := map[string]float64{
		"panel":   originCount(t, "dashboard", "timeseries", "human"),
		"explore": originCount(t, "explore", "logs", "human"),
		"ai":      originCount(t, "other", "none", "ai"),
		"other":   originCount(t, "other", "other", "human"),
	}
	serve("dashboard/timeseries")
	serve("dashboard/timeseries")
	serve("explore/logs")
	serve("ai")
	serve("user-alice/cluster-prod-7")
	if d := originCount(t, "dashboard", "timeseries", "human") - before["panel"]; d != 2 {
		t.Errorf("dashboard/timeseries counted %v, want 2", d)
	}
	if d := originCount(t, "explore", "logs", "human") - before["explore"]; d != 1 {
		t.Errorf("explore/logs counted %v, want 1", d)
	}
	if d := originCount(t, "other", "none", "ai") - before["ai"]; d != 1 {
		t.Errorf("ai counted %v, want 1", d)
	}
	if d := originCount(t, "other", "other", "human") - before["other"]; d != 1 {
		t.Errorf("a made-up origin counted %v as other, want 1", d)
	}
	if n := len(originCounts(t)); n != len(queryOriginScreens)*len(queryOriginKinds)+1 {
		t.Errorf("%d series: a made-up origin made one", n)
	}
}

// The AI's reads of a server that is not the query pool are counted as caller ai, and only those: a console read
// there is not the pool's.
func TestQueryOriginAICountsOnlyTheAIsReads(t *testing.T) {
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {})
	serve := func(origin string) {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/logsearch/logql", nil)
		if origin != "" {
			r.Header.Set(QueryOriginHeader, origin)
		}
		QueryOriginAI(ok).ServeHTTP(httptest.NewRecorder(), r)
	}
	before := originCounts(t)
	serve("ai")
	serve("ai")
	serve("dashboard/timeseries")
	serve("")
	after := originCounts(t)
	if d := after["other/none/ai"] - before["other/none/ai"]; d != 2 {
		t.Errorf("ai counted %v, want 2", d)
	}
	if d := after["dashboard/timeseries/human"] - before["dashboard/timeseries/human"]; d != 0 {
		t.Errorf("a console read counted %v here, want 0", d)
	}
}
