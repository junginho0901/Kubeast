package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A trace of four resources: spans of the namespaces apps, web and billing on this cluster, and one of another
// cluster; the apps span has an attribute of 5 000 bytes.
var poolTrace = `{"trace":{"resourceSpans":[
	{"resource":{"attributes":[{"key":"k8s.cluster.name","value":{"stringValue":"kubeast"}},{"key":"k8s.namespace.name","value":{"stringValue":"apps"}},{"key":"k8s.pod.name","value":{"stringValue":"cart-7d9f-abc12"}},{"key":"service.name","value":{"stringValue":"cart"}}]},
	 "scopeSpans":[{"spans":[{"spanId":"AAAAAAAAAAE=","name":"GET /cart","kind":"SPAN_KIND_SERVER","startTimeUnixNano":"1760443200000000000","endTimeUnixNano":"1760443200250000000",
	   "attributes":[{"key":"http.request.body","value":{"stringValue":"` + strings.Repeat("b", 5000) + `"}}],"status":{}}]}]},
	{"resource":{"attributes":[{"key":"k8s.cluster.name","value":{"stringValue":"kubeast"}},{"key":"k8s.namespace.name","value":{"stringValue":"web"}},{"key":"service.name","value":{"stringValue":"front"}}]},
	 "scopeSpans":[{"spans":[{"spanId":"AAAAAAAAAAI=","parentSpanId":"AAAAAAAAAAE=","name":"render","startTimeUnixNano":"1760443200010000000","endTimeUnixNano":"1760443200020000000","status":{}}]}]},
	{"resource":{"attributes":[{"key":"k8s.cluster.name","value":{"stringValue":"kubeast"}},{"key":"k8s.namespace.name","value":{"stringValue":"billing"}}]},
	 "scopeSpans":[{"spans":[{"spanId":"AAAAAAAAAAM=","name":"charge","startTimeUnixNano":"1","endTimeUnixNano":"2"}]}]},
	{"resource":{"attributes":[{"key":"k8s.cluster.name","value":{"stringValue":"prod"}},{"key":"k8s.namespace.name","value":{"stringValue":"apps"}}]},
	 "scopeSpans":[{"spans":[{"spanId":"AAAAAAAAAAQ=","name":"gateway","startTimeUnixNano":"1","endTimeUnixNano":"2"}]}]}]}}`

// poolTempo answers Tempo's search, metrics and trace by ID; metrics answers with metricsStatus and metricsBody.
type poolTempo struct {
	metricsStatus int
	metricsBody   string
}

func (p poolTempo) serve(w http.ResponseWriter, r *http.Request) {
	switch {
	case strings.HasSuffix(r.URL.Path, "/api/search"):
		_, _ = w.Write([]byte(`{"traces":[{"traceID":"f92f3577b34da6a3ce929d0e0e4736","rootServiceName":"billing-root","rootTraceName":"POST /pay","durationMs":9000,
			"spanSets":[{"matched":1,"spans":[{"spanID":"f067aa0ba902b7","name":"GET /cart","startTimeUnixNano":"1760443200000000000","durationNanos":"1500000000",
			"attributes":[{"key":"service.name","value":{"stringValue":"cart"}}]}]}]}]}`))
	case strings.HasSuffix(r.URL.Path, "/api/metrics/query_range"):
		if p.metricsStatus != 0 && p.metricsStatus != http.StatusOK {
			w.WriteHeader(p.metricsStatus)
			_, _ = w.Write([]byte(p.metricsBody))
			return
		}
		_, _ = w.Write([]byte(`{"series":[{"labels":[{"key":"resource.service.name","value":{"stringValue":"cart"}}],"samples":[{"timestampMs":"1760443200000","value":2.5}]}]}`))
	case strings.Contains(r.URL.Path, "/api/v2/traces/"):
		_, _ = w.Write([]byte(poolTrace))
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

func newPoolTraces(t *testing.T, tempo poolTempo, opts QueryPoolOptions) (*traceFixture, *QueryPool) {
	t.Helper()
	f := newTraceFixture(t, tempo.serve)
	if opts.DashboardsURL == "" && (opts.LogReadsPerMinute > 0 || opts.LogAuditWindow > 0) {
		opts.DashboardsURL = newDashboardsService(t).url
	}
	return f, NewQueryPool(f.h, opts)
}

func poolTraceRead(serve http.HandlerFunc, target string, p auth.TokenPayload) *httptest.ResponseRecorder {
	return poolLog(serve, target, p)
}

// The scope a grant held to apps and web gets in every filter on the pool.
const appsWeb = `resource.k8s.cluster.name = "kubeast" && (resource.k8s.namespace.name = "apps" || resource.k8s.namespace.name = "web")`

// A grant held to namespaces searches the spans of its namespaces only on the pool, whatever its query says: each
// filter asks one of them after the query's own condition, and a query that would read past them is refused before
// the store.
func TestAGrantHeldToNamespacesSearchesOnlyItsNamespacesOnThePool(t *testing.T) {
	for _, c := range []struct{ raw, want string }{
		{`{}`, `{ ` + appsWeb + ` }`},
		{`{ resource.k8s.namespace.name != "apps" }`, `{ ( resource.k8s.namespace.name != "apps" ) && ` + appsWeb + ` }`},
		{`{ status = error || resource.k8s.namespace.name = "billing" }`, `{ ( status = error || resource.k8s.namespace.name = "billing" ) && ` + appsWeb + ` }`},
		{`{ .a = 1 } && { resource.k8s.namespace.name = "billing" }`, `{ ( .a = 1 ) && ` + appsWeb + ` } && { ( resource.k8s.namespace.name = "billing" ) && ` + appsWeb + ` }`},
		{`{ .a = 1 } >> { .b = 2 }`, `{ ( .a = 1 ) && ` + appsWeb + ` } >> { ( .b = 2 ) && ` + appsWeb + ` }`},
		{`{ rootServiceName = "billing-root" }`, ""},
		{`{ parent.resource.k8s.namespace.name = "billing" }`, ""},
		{`{ { .a = 1 } }`, ""},
		{`{ resource.k8s.namespace.name = "web" ) || ( resource.k8s.cluster.name = "prod" }`, ""},
	} {
		raw, want := c.raw, c.want
		f, pool := newPoolTraces(t, poolTempo{}, QueryPoolOptions{NamespaceScope: true})
		w := poolTraceRead(pool.TraceSearch, traceTarget("/api/v1/traces/search", raw)+"&since=30m", logsHeldToAppsWeb)
		if want == "" {
			if w.Code != http.StatusBadRequest || len(f.requests) != 0 {
				t.Errorf("%s: %d %s, %d sent; want 400 and nothing sent", raw, w.Code, w.Body, len(f.requests))
			}
			continue
		}
		if w.Code != http.StatusOK || len(f.requests) != 1 || f.requests[0].URL.Query().Get("q") != want {
			t.Errorf("%s: %d %s\nsent %v\nwant %s", raw, w.Code, w.Body, f.requests, want)
			continue
		}
		if strings.Contains(w.Body.String(), "billing-root") || strings.Contains(w.Body.String(), "9000") {
			t.Errorf("%s: the trace's root reached the reader: %s", raw, w.Body)
		}
		row, after := f.lastRow(t)
		if row.Namespace != "apps,web" || after["kind"] != "search" || after["effective"] != want {
			t.Errorf("%s: row %s %v", raw, row.Namespace, after)
		}
		if !strings.Contains(w.Body.String(), `"namespaces":["apps","web"]`) {
			t.Errorf("%s: the answer does not name the namespaces searched: %s", raw, w.Body)
		}
	}
}

// A grant held to namespaces reads a trace by ID on the pool as the spans of its namespaces the cluster lets it read
// pod logs in: the others are counted (hidden), never sent, and a long attribute is cut.
func TestAGrantHeldToNamespacesReadsOnlyItsSpansOfATrace(t *testing.T) {
	f, pool := newPoolTraces(t, poolTempo{}, QueryPoolOptions{NamespaceScope: true})
	w := poolTraceRead(pool.TraceByID, "/api/v1/traces/trace?id=4bf92f3577b34da6a3ce929d0e0e4736", logsHeldToAppsWeb)
	if w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	var res traces.TraceResult
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	names := []string{}
	for _, sp := range res.Spans {
		names = append(names, sp.Namespace+"/"+sp.Name)
	}
	if strings.Join(names, ",") != "apps/GET /cart,web/render" || res.Total != 4 || res.Hidden != 2 {
		t.Fatalf("spans %v total %d hidden %d", names, res.Total, res.Hidden)
	}
	if strings.Contains(w.Body.String(), "charge") || strings.Contains(w.Body.String(), "gateway") {
		t.Fatalf("a span outside the grant: %s", w.Body)
	}
	// a span carries its resource's pod (the span links' pod), and none where the resource names none
	if res.Spans[0].Pod != "cart-7d9f-abc12" || res.Spans[1].Pod != "" {
		t.Fatalf("pods %q %q", res.Spans[0].Pod, res.Spans[1].Pod)
	}
	body := res.Spans[0].Attributes["http.request.body"]
	if len(body) > poolTraceValueBytes+len("…") || !strings.HasSuffix(body, "…") || res.AttributesCut != 1 {
		t.Fatalf("attribute of %d bytes, cut %d", len(body), res.AttributesCut)
	}
	row, after := f.lastRow(t)
	if row.Action != "k8s.traces.query" || row.Namespace != "apps,web" || after["kind"] != "trace" || after["hidden"] != float64(2) || after["attributes_cut"] != float64(1) {
		t.Fatalf("row %s %v", row.Namespace, after)
	}
	// secret-team's pod logs are refused: apps alone, as an equality
	f2, pool2 := newPoolTraces(t, poolTempo{}, QueryPoolOptions{NamespaceScope: true})
	w = poolTraceRead(pool2.TraceByID, "/api/v1/traces/trace?id=4bf92f3577b34da6a3ce929d0e0e4736", logsWithSecret)
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil || len(res.Spans) != 1 || res.Spans[0].Namespace != "apps" {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	_ = f2
	// a grant whose namespaces the cluster refuses every pod log: 403, its row, nothing read
	f3, pool3 := newPoolTraces(t, poolTempo{}, QueryPoolOptions{NamespaceScope: true})
	w = poolTraceRead(pool3.TraceByID, "/api/v1/traces/trace?id=4bf92f3577b34da6a3ce929d0e0e4736", logsOnlySecret)
	if w.Code != http.StatusForbidden || len(f3.requests) != 0 || len(f3.store.rows) != 1 || f3.store.rows[0].Result != audit.ResultFailure {
		t.Fatalf("%d %s, %d sent, rows %d", w.Code, w.Body, len(f3.requests), len(f3.store.rows))
	}
}

// TraceQL metrics on the pool: held to the grant's namespaces as a search is; a Tempo that serves none says so.
func TestTraceQLMetricsOnThePool(t *testing.T) {
	f, pool := newPoolTraces(t, poolTempo{}, QueryPoolOptions{NamespaceScope: true})
	w := poolTraceRead(pool.TraceMetrics, traceTarget("/api/v1/traces/metrics", `{ status = error } | rate() by (resource.service.name)`)+"&since=1h&step=60", logsHeldToAppsWeb)
	if w.Code != http.StatusOK || f.requests[0].URL.Query().Get("q") != `{ ( status = error ) && `+appsWeb+` } | rate() by (resource.service.name)` || f.requests[0].URL.Query().Get("step") != "60s" {
		t.Fatalf("%d %s sent %v", w.Code, w.Body, f.requests[0].URL.Query())
	}
	var res traces.MetricsResult
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil || len(res.Series) != 1 || res.Series[0].Points[0].V != 2.5 || res.Series[0].Metric["resource.service.name"] != "cart" {
		t.Fatalf("%s (%v)", w.Body, err)
	}
	for _, tempo := range []poolTempo{{metricsStatus: http.StatusNotFound, metricsBody: "404 page not found"}, {metricsStatus: http.StatusInternalServerError, metricsBody: "localblocks processor not found"}} {
		_, pool := newPoolTraces(t, tempo, QueryPoolOptions{NamespaceScope: true})
		w := poolTraceRead(pool.TraceMetrics, traceTarget("/api/v1/traces/metrics", `{} | rate()`)+"&since=1h", logqlUser)
		if w.Code != http.StatusNotFound || !strings.Contains(w.Body.String(), "this Tempo does not serve TraceQL metrics") {
			t.Errorf("%d: %d %s", tempo.metricsStatus, w.Code, w.Body)
		}
		// the console's route answers as it did
		fc, _ := newPoolTraces(t, tempo, QueryPoolOptions{})
		w = poolTraceRead(fc.h.TraceMetricsAll, traceTarget("/api/v1/traces/metrics", `{} | rate()`)+"&since=1h", logqlUser)
		if strings.Contains(w.Body.String(), "does not serve TraceQL metrics") {
			t.Errorf("the console's words changed: %s", w.Body)
		}
	}
}

// With the pool's scope off, a grant held to namespaces is refused every trace read with the console's words and
// nothing is read; a grant of the whole cluster reads as on the console's routes, byte for byte and row for row.
func TestWithTheScopeOffThePoolsTraceReadsAreTheConsoles(t *testing.T) {
	for _, c := range []struct {
		target string
		pool   func(*QueryPool) http.HandlerFunc
		was    func(*Handler) http.HandlerFunc
	}{
		{traceTarget("/api/v1/traces/search", `{ status = error }`) + "&since=30m", func(p *QueryPool) http.HandlerFunc { return p.TraceSearch }, func(h *Handler) http.HandlerFunc { return h.TraceSearchAll }},
		{traceTarget("/api/v1/traces/metrics", `{} | rate()`) + "&since=30m", func(p *QueryPool) http.HandlerFunc { return p.TraceMetrics }, func(h *Handler) http.HandlerFunc { return h.TraceMetricsAll }},
	} {
		f, pool := newPoolTraces(t, poolTempo{}, QueryPoolOptions{})
		if w := poolTraceRead(c.pool(pool), c.target, logsHeldToAppsWeb); w.Code != http.StatusForbidden || len(f.requests) != 0 {
			t.Fatalf("%s: %d %s, %d sent", c.target, w.Code, w.Body, len(f.requests))
		}
		fp, pool := newPoolTraces(t, poolTempo{}, QueryPoolOptions{})
		fc, _ := newPoolTraces(t, poolTempo{}, QueryPoolOptions{})
		got, was := poolTraceRead(c.pool(pool), c.target, logqlUser), poolTraceRead(c.was(fc.h), c.target, logqlUser)
		if got.Code != http.StatusOK || got.Body.String() != was.Body.String() || string(fp.store.rows[0].After) != string(fc.store.rows[0].After) || fp.store.rows[0].Namespace != fc.store.rows[0].Namespace {
			t.Fatalf("%s: pool %d %s %s, console %d %s %s", c.target, got.Code, got.Body, fp.store.rows[0].After, was.Code, was.Body, fc.store.rows[0].After)
		}
	}
	// the trace by ID with its ID in the query is the console's read of the same trace
	fq, _ := newPoolTraces(t, poolTempo{}, QueryPoolOptions{})
	fp, _ := newPoolTraces(t, poolTempo{}, QueryPoolOptions{})
	byQuery := poolTraceRead(fq.h.TraceGetByQuery, "/api/v1/traces/trace?id=4bf92f3577b34da6a3ce929d0e0e4736", logqlUser)
	byPath := fp.serve(fp.h.TraceGetAll, withTraceID(logSearchRequestAs("/api/v1/traces/trace/4bf92f3577b34da6a3ce929d0e0e4736", "self", "", logqlUser), "4bf92f3577b34da6a3ce929d0e0e4736"))
	if byQuery.Code != http.StatusOK || byQuery.Body.String() != byPath.Body.String() || string(fq.store.rows[0].After) != string(fp.store.rows[0].After) {
		t.Fatalf("by query %d %s, by path %d %s", byQuery.Code, byQuery.Body, byPath.Code, byPath.Body)
	}
	if w := poolTraceRead(fq.h.TraceGetByQuery, "/api/v1/traces/trace?id=not-hex", logqlUser); w.Code != http.StatusBadRequest {
		t.Fatalf("a bad id: %d %s", w.Code, w.Body)
	}
}

// A trace read made for a dashboard the person may read takes the pool's log minute and folds its rows, each kind a
// read of its own; with no dashboard it takes the trace store's minute and writes a row a read.
func TestATraceReadForADashboardTakesThePoolsMinuteAndFoldsItsRows(t *testing.T) {
	f, pool := newPoolTraces(t, poolTempo{}, QueryPoolOptions{LogReadsPerMinute: 6, LogAuditWindow: 5 * time.Minute})
	targets := []string{
		traceTarget("/api/v1/traces/search", `{ status = error }`) + "&since=30m&dashboard=d1",
		traceTarget("/api/v1/traces/metrics", `{} | rate()`) + "&since=30m&dashboard=d1",
		"/api/v1/traces/trace?id=4bf92f3577b34da6a3ce929d0e0e4736&dashboard=d1",
	}
	serve := []http.HandlerFunc{pool.TraceSearch, pool.TraceMetrics, pool.TraceByID}
	for round := 0; round < 2; round++ {
		for i, target := range targets {
			if w := poolTraceRead(serve[i], target, logqlUser); w.Code != http.StatusOK {
				t.Fatalf("round %d %s: %d %s", round, target, w.Code, w.Body)
			}
		}
	}
	if len(f.store.rows) != 3 {
		t.Fatalf("%d rows for two rounds of three reads, want 3", len(f.store.rows))
	}
	if w := poolTraceRead(pool.TraceSearch, targets[0], logqlUser); w.Code != http.StatusTooManyRequests || !strings.Contains(w.Body.String(), "6 a minute for each person") {
		t.Fatalf("7th read: %d %s", w.Code, w.Body)
	}
	// no dashboard: the trace store's minute (5) and a row a read
	f2, pool2 := newPoolTraces(t, poolTempo{}, QueryPoolOptions{LogReadsPerMinute: 60, LogAuditWindow: 5 * time.Minute})
	for i := 0; i < 5; i++ {
		poolTraceRead(pool2.TraceSearch, traceTarget("/api/v1/traces/search", `{}`)+"&since=30m", logqlUser)
	}
	if w := poolTraceRead(pool2.TraceSearch, traceTarget("/api/v1/traces/search", `{}`)+"&since=30m", logqlUser); w.Code != http.StatusTooManyRequests || len(f2.store.rows) != 6 {
		t.Fatalf("6th read without a dashboard: %d %s, rows %d", w.Code, w.Body, len(f2.store.rows))
	}
}
