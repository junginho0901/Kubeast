package logsearch

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestVictoriaLogsSaysWhatItsAnswerLeavesOut(t *testing.T) {
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("VL-Partial-Response", "true")
		if r.URL.Path == "/select/logsql/stats_query_range" {
			_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"matrix","result":[]}}`))
			return
		}
		_, _ = w.Write([]byte(lineJSON(time.Date(2026, 12, 8, 1, 0, 0, 0, time.UTC), "a") + `{"user":"u1"}` + "\n" + `{"user":"u2"}` + "\n"))
	})
	s := v.searcher(t, nil)
	end := time.Date(2026, 12, 8, 2, 0, 0, 0, time.UTC)
	res, err := s.Query(context.Background(), QueryRequest{Cluster: "self", Query: "* | uniq by (user)", Start: end.Add(-2 * time.Hour), End: end, Limit: 10})
	if err != nil || len(res.Lines) != 1 || len(res.Warnings) != 2 || !strings.Contains(res.Warnings[0], "part of the data") || !strings.HasPrefix(res.Warnings[1], "2 rows") {
		t.Fatalf("%d lines, %q, %v", len(res.Lines), res.Warnings, err)
	}
	res, err = s.Query(context.Background(), QueryRequest{Cluster: "self", Query: "* | stats count()", Start: end.Add(-24 * time.Hour), End: end, Limit: 10, Metric: true, Step: time.Second})
	if err != nil || len(res.Warnings) != 1 {
		t.Fatalf("stats: %q %v", res.Warnings, err)
	}
	reqs := v.requests()
	// 86400 s over at most 11 000 steps
	if got := reqs[len(reqs)-1].URL.Query().Get("step"); got != "8s" {
		t.Fatalf("step %q", got)
	}
}

func TestLokiWarningsAreKept(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"status":"success","warnings":["` + strings.Repeat("x", 500) + `","2","3","4","5","6"],"data":{"resultType":"streams","result":[]}}`))
	}))
	defer srv.Close()
	s, err := New(testConfig(srv.URL))
	if err != nil {
		t.Fatal(err)
	}
	res, err := s.Query(context.Background(), QueryRequest{Cluster: "self", Query: `{a="b"}`, Start: time.Now().Add(-time.Hour), End: time.Now(), Limit: 10})
	if err != nil || len(res.Warnings) != maxWarnings || len([]rune(res.Warnings[0])) > maxWarningRunes+1 {
		t.Fatalf("%d warnings, %v", len(res.Warnings), err)
	}
}

// A store that cannot say whether its answer is whole is not taken as whole.
func TestAnUnknownPartialResponseIsSaid(t *testing.T) {
	for value, want := range map[string]int{"": 0, "false": 0, "true": 1, "unknown": 1} {
		h := http.Header{}
		h.Set("VL-Partial-Response", value)
		if got := vlPartial(&http.Response{Header: h}); len(got) != want {
			t.Errorf("%q: %q", value, got)
		}
	}
}
