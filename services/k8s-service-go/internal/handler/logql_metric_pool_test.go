package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// metricLoki answers a metric query as Loki does: a matrix on query_range, a vector on query, each with n series
// labelled by namespace; a query holding "|=" (a log query) on query is Loki's 400, and on query_range lines. It keeps
// each request's path, query and time.
type metricLoki struct {
	mu   sync.Mutex
	n    int
	sent []metricAsk
}

type metricAsk struct{ path, query, time, step string }

func (m *metricLoki) asks() []metricAsk {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]metricAsk(nil), m.sent...)
}

func (m *metricLoki) serve(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	m.mu.Lock()
	m.sent = append(m.sent, metricAsk{r.URL.Path, q.Get("query"), q.Get("time"), q.Get("step")})
	m.mu.Unlock()
	logQuery := strings.HasPrefix(strings.TrimSpace(q.Get("query")), "{")
	switch r.URL.Path {
	case "/loki/api/v1/query":
		if logQuery {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte("log queries are not supported as an instant query type"))
			return
		}
		at, _ := strconv.ParseInt(q.Get("time"), 10, 64)
		result := make([]interface{}, 0, m.n)
		for i := 0; i < m.n; i++ {
			result = append(result, map[string]interface{}{
				"metric": map[string]string{"k8s_namespace_name": fmt.Sprintf("ns-%03d", i)},
				"value":  []interface{}{float64(at) / 1e9, strconv.Itoa(i + 1)},
			})
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"status": "success", "data": map[string]interface{}{"resultType": "vector", "result": result}})
	case "/loki/api/v1/query_range":
		if logQuery {
			lokiAnswers("line")(w, r)
			return
		}
		result := make([]interface{}, 0, m.n)
		for i := 0; i < m.n; i++ {
			result = append(result, map[string]interface{}{
				"metric": map[string]string{"k8s_namespace_name": fmt.Sprintf("ns-%03d", i)},
				"values": []interface{}{[]interface{}{1764140000, "1"}, []interface{}{1764140060, "NaN"}, []interface{}{1764140120, "3"}},
			})
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"status": "success", "data": map[string]interface{}{"resultType": "matrix", "result": result}})
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

func newMetricPool(t *testing.T, n int, opts QueryPoolOptions) (*logSearchFixture, *QueryPool, *metricLoki) {
	t.Helper()
	m := &metricLoki{n: n}
	f := newLogQLFixture(t, m.serve)
	if opts.DashboardsURL == "" && (opts.LogReadsPerMinute > 0 || opts.LogAuditWindow > 0) {
		opts.DashboardsURL = newDashboardsService(t).url
	}
	return f, NewQueryPool(f.h, opts), m
}

const metricQuery = `sum by (k8s_namespace_name) (count_over_time({app="web"} |= "error" [5m])) / sum by (k8s_namespace_name) (count_over_time({app="web"}[5m]))`

func metricTarget(q, rest string) string {
	return logqlTarget("/api/v1/logsearch/logql", q, "&start=2026-12-04T00:00:00Z&end=2026-12-04T01:00:00Z"+rest)
}

func readLogResult(t *testing.T, w *httptest.ResponseRecorder) logsearch.Result {
	t.Helper()
	var res logsearch.Result
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatalf("answer %s: %v", w.Body, err)
	}
	return res
}

// A LogQL metric query of a dashboard's numeric panel, read over the range on the pool by a grant held to namespaces:
// every selector of it, both sides of the division, gets the grant's namespace matcher (=~ for two) beside its own,
// and the answer is the series Loki answered, a point a step, a NaN step without a point.
func TestALogQLMetricRangeReadOfAGrantHeldToNamespacesReadsOnlyItsNamespaces(t *testing.T) {
	_, pool, m := newMetricPool(t, 2, QueryPoolOptions{NamespaceScope: true})
	w := poolLog(pool.LogQLSearch, metricTarget(metricQuery, "&step=60"), logsHeldToAppsWeb)
	if w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	asks := m.asks()
	if len(asks) != 1 || asks[0].path != "/loki/api/v1/query_range" || asks[0].step != "60" {
		t.Fatalf("asked %+v", asks)
	}
	// both sides of the division name the same selector: one distinct selector, written twice, each with the matcher
	selectors, err := logsearch.Selectors(asks[0].query)
	if err != nil || len(selectors) != 1 || strings.Count(asks[0].query, `k8s_namespace_name=~"apps|web"`) != 2 {
		t.Fatalf("sent %q: %v %v", asks[0].query, selectors, err)
	}
	for _, s := range selectors {
		if !strings.HasPrefix(s, `{k8s_cluster_name="kubeast", k8s_namespace_name=~"apps|web", app="web"`) {
			t.Fatalf("a selector without the grant's namespaces: %q", s)
		}
	}
	res := readLogResult(t, w)
	if res.ResultType != "matrix" || len(res.Series) != 2 || len(res.Series[0].Points) != 2 || res.Series[0].Metric["k8s_namespace_name"] != "ns-000" {
		t.Fatalf("answer %s", w.Body)
	}
}

// The same query read at one time (?instant=true, an instant panel) goes to Loki's query at the range's end, held to
// the grant's namespaces the same way, and answers each series' one sample (resultType vector).
func TestALogQLMetricInstantReadIsHeldTheSameWay(t *testing.T) {
	f, pool, m := newMetricPool(t, 3, QueryPoolOptions{NamespaceScope: true})
	w := poolLog(pool.LogQLSearch, metricTarget(metricQuery, "&instant=true&step=60"), logsHeldToAppsWeb)
	if w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	asks := m.asks()
	end, _ := time.Parse(time.RFC3339, "2026-12-04T01:00:00Z")
	if len(asks) != 1 || asks[0].path != "/loki/api/v1/query" || asks[0].time != strconv.FormatInt(end.UnixNano(), 10) {
		t.Fatalf("asked %+v", asks)
	}
	if strings.Count(asks[0].query, `k8s_namespace_name=~"apps|web"`) != 2 {
		t.Fatalf("sent %q", asks[0].query)
	}
	res := readLogResult(t, w)
	if res.ResultType != "vector" || len(res.Series) != 3 || len(res.Series[2].Points) != 1 || res.Series[2].Points[0].V != 3 || res.Series[2].Points[0].T != float64(end.Unix()) {
		t.Fatalf("answer %s", w.Body)
	}
	row := f.store.rows[len(f.store.rows)-1]
	var after map[string]interface{}
	_ = json.Unmarshal(row.After, &after)
	if row.Action != "k8s.pod.logs.logql" || row.Result != audit.ResultSuccess || after["kind"] != "metric" || after["instant"] != true || after["series"] != float64(3) {
		t.Fatalf("row %s %s", row.Action, row.After)
	}
}

// Ways out of the matcher a query might try: a selector of every namespace, the namespace label not equal, the
// namespace matcher given as a regex of everything, an empty selector and a selector inside a function of another.
// Each is sent with the grant's matcher in every selector, so Loki ANDs it with the query's own.
func TestALogQLMetricQueryCannotReadPastTheGrantsNamespaces(t *testing.T) {
	for _, q := range []string{
		`sum(count_over_time({k8s_namespace_name=~".+"}[5m]))`,
		`sum(rate({k8s_namespace_name!="web"}[1m]))`,
		`count_over_time({k8s_namespace_name=~"secret-team|apps"}[5m]) or vector(0)`,
		`sum(count_over_time({}[5m]))`,
		`topk(3, sum by (k8s_namespace_name) (rate({app="x"} | json [1m])))`,
		`label_replace(rate({app="x"}[1m]), "k8s_namespace_name", "web", "", "")`,
	} {
		// a pool a query: the log search's own minute (5 reads) stays out of the way
		_, pool, m := newMetricPool(t, 1, QueryPoolOptions{NamespaceScope: true})
		before := len(m.asks())
		for _, instant := range []string{"", "&instant=true"} {
			w := poolLog(pool.LogQLSearch, metricTarget(q, "&step=60"+instant), logsOnlySecretAndApps)
			asks := m.asks()
			if len(asks) == before {
				// refused before the store: nothing read past the grant
				if w.Code == http.StatusOK {
					t.Fatalf("%s: 200 without a read", q)
				}
				continue
			}
			selectors, err := logsearch.Selectors(asks[len(asks)-1].query)
			if err != nil || len(selectors) == 0 {
				t.Fatalf("%s: sent %q (%v)", q, asks[len(asks)-1].query, err)
			}
			for _, s := range selectors {
				if !strings.HasPrefix(s, `{k8s_cluster_name="kubeast", k8s_namespace_name="apps"`) {
					t.Fatalf("%s%s: a selector without the grant's namespace: %q", q, instant, s)
				}
			}
			before = len(asks)
		}
	}
}

// A grant held to secret-team (whose pod logs the cluster refuses) and apps: apps alone is read.
var logsOnlySecretAndApps = logsWithSecret

// With the pool's scope off, a grant held to namespaces is refused the metric read with the console's words, and
// nothing is read; a grant of the whole cluster reads it as on the console route, byte for byte.
func TestWithTheScopeOffALogQLMetricReadIsTheConsoles(t *testing.T) {
	_, pool, m := newMetricPool(t, 1, QueryPoolOptions{})
	w := poolLog(pool.LogQLSearch, metricTarget(metricQuery, "&step=60"), logsHeldToAppsWeb)
	if w.Code != http.StatusForbidden || len(m.asks()) != 0 {
		t.Fatalf("%d %s, %d reads", w.Code, w.Body, len(m.asks()))
	}
	for _, rest := range []string{"&step=60", "&instant=true"} {
		fp, pool, _ := newMetricPool(t, 2, QueryPoolOptions{})
		fc, _, _ := newMetricPool(t, 2, QueryPoolOptions{})
		fc.h.SetModulesOn("dashboards") // the console reads ?instant= only with the module on
		got, was := poolLog(pool.LogQLSearch, metricTarget(metricQuery, rest), logqlUser), poolLog(fc.h.LogQLSearchAll, metricTarget(metricQuery, rest), logqlUser)
		if got.Code != http.StatusOK || got.Body.String() != was.Body.String() || string(fp.store.rows[0].After) != string(fc.store.rows[0].After) {
			t.Fatalf("%s: pool %d %s row %s, console %d %s row %s", rest, got.Code, got.Body, fp.store.rows[0].After, was.Code, was.Body, fc.store.rows[0].After)
		}
	}
}

// A log query read at one time is refused (400) in the store's words and leaves a failure row; a metric answer keeps
// the log store's 100 series and counts the rest.
func TestALogQueryReadAtOneTimeIsRefusedAndAMetricAnswerIsCut(t *testing.T) {
	f, pool, _ := newMetricPool(t, 150, QueryPoolOptions{NamespaceScope: true})
	w := poolLog(pool.LogQLSearch, metricTarget(`{app="web"} |= "x"`, "&instant=true"), logsHeldToAppsWeb)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("a log query at one time: %d %s", w.Code, w.Body)
	}
	if row := f.store.rows[len(f.store.rows)-1]; row.Result != audit.ResultFailure {
		t.Fatalf("row %+v", row)
	}
	for _, rest := range []string{"&step=60", "&instant=true"} {
		w = poolLog(pool.LogQLSearch, metricTarget(metricQuery, rest), logsHeldToAppsWeb)
		res := readLogResult(t, w)
		if w.Code != http.StatusOK || len(res.Series) != logsearch.MaxSeries || res.SeriesTotal != 150 || !res.Truncated {
			t.Fatalf("%s: %d series of %d, truncated %v", rest, len(res.Series), res.SeriesTotal, res.Truncated)
		}
	}
}

// A metric read made for a dashboard the person may read takes the pool's log minute and its row is folded as a log
// read's: the range read and the read at one time of the same query are two reads, each one row a window.
func TestALogQLMetricReadForADashboardTakesThePoolsMinuteAndFoldsItsRows(t *testing.T) {
	f, pool, _ := newMetricPool(t, 1, QueryPoolOptions{LogReadsPerMinute: 4, LogAuditWindow: 5 * time.Minute})
	rows := len(f.store.rows)
	for i := 0; i < 2; i++ {
		for _, rest := range []string{"&step=60&dashboard=d1", "&instant=true&dashboard=d1"} {
			if w := poolLog(pool.LogQLSearch, metricTarget(metricQuery, rest), logqlUser); w.Code != http.StatusOK {
				t.Fatalf("read %d%s: %d %s", i+1, rest, w.Code, w.Body)
			}
		}
	}
	if n := len(f.store.rows) - rows; n != 2 {
		t.Fatalf("%d rows for two reads of two kinds, want 2", n)
	}
	w := poolLog(pool.LogQLSearch, metricTarget(metricQuery, "&step=60&dashboard=d1"), logqlUser)
	if w.Code != http.StatusTooManyRequests || !strings.Contains(w.Body.String(), "4 a minute for each person") || w.Header().Get("Retry-After") == "" {
		t.Fatalf("5th read: %d %s", w.Code, w.Body)
	}
}
