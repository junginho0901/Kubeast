package logsearch

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"
)

// A stats query read at one time goes to stats_query with time at the end of the window and the scope as
// extra_stream_filters, and its answer is a vector, a series a sample; a grant limited to namespaces reaches the
// store as those namespaces, not as every namespace.
func TestVictoriaLogsReadsAStatsQueryAtOneTimeInTheGrantsNamespaces(t *testing.T) {
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[{"metric":{"k8s.pod.name":"web-0"},"value":[1796695200,"7"]}]}}`))
	})
	s := v.searcher(t, nil)
	end := time.Date(2026, 12, 8, 2, 0, 0, 0, time.UTC)
	res, err := s.Query(context.Background(), QueryRequest{Cluster: "self", Namespaces: []string{"web", "apps"}, Query: "error | stats by (k8s.pod.name) count()", Start: end.Add(-time.Hour), End: end, Limit: 5, Metric: true, Instant: true})
	if err != nil || res.ResultType != "vector" || len(res.Series) != 1 || res.Series[0].Points[0].V != 7 {
		t.Fatalf("%+v %v", res, err)
	}
	r := v.requests()[0]
	q := r.URL.Query()
	if r.URL.Path != "/select/logsql/stats_query" || q.Get("time") != "2026-12-08T02:00:00Z" {
		t.Errorf("%s time %q", r.URL.Path, q.Get("time"))
	}
	f := q.Get("extra_stream_filters")
	if !strings.Contains(f, "apps|web") || strings.Contains(f, ".+") {
		t.Errorf("scope %q", f)
	}
}

// A log query read at one time is refused before anything is sent, with the way a read at one time is written.
func TestVictoriaLogsRefusesALogQueryAtOneTime(t *testing.T) {
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {})
	s := v.searcher(t, nil)
	now := time.Now()
	_, err := s.Query(context.Background(), QueryRequest{Cluster: "self", Query: "error", Start: now.Add(-time.Hour), End: now, Limit: 5, Metric: true, Instant: true})
	if !errors.Is(err, ErrNotMetricQuery) || !strings.Contains(err.Error(), "stats query") {
		t.Fatalf("%v", err)
	}
	if n := len(v.requests()); n != 0 {
		t.Errorf("%d requests", n)
	}
}
