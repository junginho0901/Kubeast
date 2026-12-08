package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/anomaly"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
)

// The narrowing's log checks on VictoriaLogs, against a stand-in that answers the three window reads.
type vlFixture struct {
	h     *Handler
	audit *memAudit
	mu    sync.Mutex
	reqs  []*http.Request
	// the rows of each read; failing answers the status given instead
	totals, shapes, counts string
	failing                int
}

func newVLFixture(t *testing.T) *vlFixture {
	t.Helper()
	f := &vlFixture{audit: &memAudit{}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.reqs = append(f.reqs, r)
		totals, shapes, counts, failing := f.totals, f.shapes, f.counts, f.failing
		f.mu.Unlock()
		if failing != 0 {
			http.Error(w, "store down", failing)
			return
		}
		q := r.URL.Query().Get("query")
		switch {
		case strings.Contains(q, "collapse_nums"):
			_, _ = w.Write([]byte(shapes))
		case strings.Contains(q, `stats by ("k8s.container.name")`):
			_, _ = w.Write([]byte(counts))
		default:
			_, _ = w.Write([]byte(totals))
		}
	}))
	t.Cleanup(srv.Close)
	s, err := logsearch.New(logsearch.Config{
		Enabled: true, Backend: "victorialogs", URL: srv.URL,
		Labels:       logsearch.Labels{Cluster: "k8s.cluster.name", Namespace: "k8s.namespace.name", Pod: "k8s.pod.name", Container: "k8s.container.name"},
		Clusters:     map[string]string{"self": "kubeast"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxLines: 100, Timeout: time.Second, PerUserPerMinute: 20,
	})
	if err != nil {
		t.Fatal(err)
	}
	f.h = &Handler{cfg: config.Config{AnomalyRankEnabled: true}, auditStore: f.audit, anomalySrc: &fakeAnomalies{}, anomalyNow: func() time.Time { return anomalyNow }}
	f.h.SetLogSearch(s)
	f.h.logSearchCanI = func(context.Context, string) (bool, error) { return true, nil }
	return f
}

func (f *vlFixture) get(t *testing.T) anomaly.Result {
	t.Helper()
	w := httptest.NewRecorder()
	f.h.GetNamespaceAnomalies(w, logSearchRequestAs("/api/v1/namespaces/shop/anomalies", "self", "shop", podReader))
	if w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	var res anomaly.Result
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	return res
}

func (f *vlFixture) requests() []*http.Request {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]*http.Request{}, f.reqs...)
}

const (
	vlTotals       = `{"prev":"120","now":"340"}` + "\n"
	vlShapesNew    = `{"_msg":"level=error msg=\"dial tcp <N>.<N>.<N>.<N>:<N>: connection refused\"","now":"12","prev":"0","first":"2026-11-15T00:50:00Z"}` + "\n"
	vlCountsSteady = `{"k8s.container.name":"app","now":"9","prev":"2"}` + "\n" + `{"k8s.container.name":"sidecar","now":"5","prev":"4"}` + "\n"
)

func TestVictoriaLogsAnomaliesReadThreeTimesAndGiveTheRestBack(t *testing.T) {
	f := newVLFixture(t)
	f.totals, f.shapes, f.counts = vlTotals, vlShapesNew, vlCountsSteady
	res := f.get(t)
	found := map[string]anomaly.Finding{}
	for _, finding := range res.Findings {
		found[finding.Check+":"+finding.Target] = finding
	}
	shape := found[anomaly.CheckErrorLogShapes+`:level=error msg="dial tcp <N>.<N>.<N>.<N>:<N>: connection refused"`]
	if !shape.New || shape.Now == nil || *shape.Now != 12 {
		t.Fatalf("the new error shape: %+v in %+v (not run %+v)", shape, res.Findings, res.NotRun)
	}
	if c := found[anomaly.CheckErrorLogCounts+":container app"]; c.Verdict != anomaly.VerdictAnomalous || c.Ratio == nil || *c.Ratio != 4.5 {
		t.Fatalf("error lines of app: %+v", res.Findings)
	}
	if res.StoreQueries != 3 {
		t.Fatalf("%d store queries: three taken, the spare given back", res.StoreQueries)
	}
	reqs := f.requests()
	if len(reqs) != 3 {
		t.Fatalf("%d reads", len(reqs))
	}
	for _, r := range reqs {
		q := r.URL.Query()
		if r.URL.Path != "/select/logsql/query" || q.Get("extra_stream_filters") != `_stream:{"k8s.cluster.name"="kubeast","k8s.namespace.name"="shop"}` ||
			q.Get("start") != "2026-11-14T23:30:00Z" || q.Get("end") != "2026-11-15T01:30:00Z" {
			t.Errorf("%s %v", r.URL.Path, q)
		}
		if strings.Contains(q.Get("query"), "index/stats") {
			t.Errorf("an index read: %v", q)
		}
	}
	// the one row of the store: the queries as sent, no estimated bytes, never a line
	if len(f.audit.rows) != 1 || f.audit.rows[0].Action != "k8s.pod.logs.logql" {
		t.Fatalf("rows %+v", f.audit.rows)
	}
	var after map[string]interface{}
	_ = json.Unmarshal(f.audit.rows[0].After, &after)
	if _, ok := after["estimated_bytes"]; ok || len(after["effective"].([]interface{})) != 3 || strings.Contains(string(f.audit.rows[0].After), "connection refused") && !strings.Contains(string(f.audit.rows[0].After), "extra_stream_filters") {
		t.Errorf("after %v", after)
	}
}

func TestVictoriaLogsAnomaliesNotRunWords(t *testing.T) {
	for _, c := range []struct {
		name                   string
		totals, shapes, counts string
		want                   string
	}{
		{"no line at all", `{"prev":"0","now":"0"}` + "\n", "", "", "the log store (VictoriaLogs) holds no line for this namespace (or workload) in the window or the one before"},
		{"lines before, none now", `{"prev":"80","now":"0"}` + "\n", "", "", "the log store (VictoriaLogs) holds lines for this namespace in the window before and none in the window"},
		{"lines now, none before", `{"prev":"0","now":"80"}` + "\n", "", "", "the log store (VictoriaLogs) holds no line for the window before, so the shapes are not compared"},
	} {
		t.Run(c.name, func(t *testing.T) {
			f := newVLFixture(t)
			f.totals, f.shapes, f.counts = c.totals, c.shapes, c.counts
			res := f.get(t)
			if got := notRunOf(res)[anomaly.CheckErrorLogShapes]; got != c.want {
				t.Errorf("shapes not run: %q, want %q", got, c.want)
			}
			if strings.Contains(strings.Join(func() []string {
				var all []string
				for _, n := range res.NotRun {
					all = append(all, n.Reason)
				}
				return all
			}(), "|"), "pattern ingester") {
				t.Errorf("Loki's words in %+v", res.NotRun)
			}
		})
	}
}

func TestVictoriaLogsAnomaliesReadFailure(t *testing.T) {
	f := newVLFixture(t)
	f.failing = http.StatusServiceUnavailable
	res := f.get(t)
	for _, check := range anomaly.LogChecks {
		if got := notRunOf(res)[check]; !strings.HasPrefix(got, "the log store: ") || !strings.Contains(got, "503") {
			t.Errorf("%s: %q", check, got)
		}
	}
	if res.StoreQueries != 3 {
		t.Errorf("%d store queries", res.StoreQueries)
	}
}

// the marker row that says a window holds lines has no pattern: it is no finding and only tells LinesIn
func TestEmptyPatternIsNotErrorShape(t *testing.T) {
	win := anomaly.Window{Start: anomalyNow.Add(-time.Hour), End: anomalyNow}
	r := anomaly.FromPatterns([]anomaly.PatternSample{{Pattern: "", Samples: [][2]int64{{win.Start.Unix(), 500}, {win.Before().Start.Unix(), 400}}}}, win)
	if r.NotRun != "" || len(r.Findings) != 0 {
		t.Fatalf("%+v", r)
	}
	if !anomaly.LinesIn([]anomaly.PatternSample{{Samples: [][2]int64{{win.Start.Unix(), 1}}}}, win) {
		t.Fatal("LinesIn reads the marker")
	}
	_ = fmt.Sprint
}
