package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/prometheus/prometheus/promql/parser"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/signallinks"
)

// exemplarStore answers GET /api/v1/query_exemplars as Prometheus does: the exemplars of every series one of the
// query's selectors selects (storeSeries, three each, between 1200 and 1800), whatever functions hold the selectors;
// it keeps every request, waits delay before each answer and, with huge, answers one exemplar of a 9 MiB label.
type exemplarStore struct {
	mu    sync.Mutex
	sent  []*url.URL
	delay time.Duration
	huge  bool
}

// exemplarTrace is the trace ID of exemplar k of series i: 32 hex digits, never twice.
func exemplarTrace(i, k int) string { return fmt.Sprintf("%032x", 1000+i*10+k) }

func newExemplarStore(t *testing.T) (*exemplarStore, string) {
	t.Helper()
	s := &exemplarStore{}
	srv := httptest.NewServer(http.HandlerFunc(s.serve))
	t.Cleanup(srv.Close)
	return s, srv.URL
}

func (s *exemplarStore) requests() []*url.URL {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]*url.URL(nil), s.sent...)
}

func (s *exemplarStore) serve(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	s.sent = append(s.sent, r.URL)
	delay, huge := s.delay, s.huge
	s.mu.Unlock()
	time.Sleep(delay)
	w.Header().Set("Content-Type", "application/json")
	switch r.URL.Path {
	case "/-/healthy":
		_, _ = w.Write([]byte("ok"))
	case "/api/v1/query_exemplars":
		expr, err := storeParser.ParseExpr(r.URL.Query().Get("query"))
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]string{"status": "error", "error": err.Error()})
			return
		}
		seen := map[int]bool{}
		parser.Inspect(expr, func(n parser.Node, _ []parser.Node) error {
			if vs, ok := n.(*parser.VectorSelector); ok {
				for _, i := range storeSelects(vs.LabelMatchers) {
					seen[i] = true
				}
			}
			return nil
		})
		idx := make([]int, 0, len(seen))
		for i := range seen {
			idx = append(idx, i)
		}
		sort.Ints(idx)
		data := []map[string]interface{}{}
		for _, i := range idx {
			var ex []map[string]interface{}
			for k := 0; k < 3; k++ {
				ex = append(ex, map[string]interface{}{
					"labels":    map[string]string{"trace_id": exemplarTrace(i, k)},
					"value":     strconv.FormatFloat(storeSeries[i].value+float64(k), 'f', -1, 64),
					"timestamp": 1210.5 + float64(i) + float64(k*200),
				})
			}
			data = append(data, map[string]interface{}{"seriesLabels": storeSeries[i].labels, "exemplars": ex})
		}
		if huge {
			data = []map[string]interface{}{{"seriesLabels": map[string]string{"__name__": "x"}, "exemplars": []map[string]interface{}{
				{"labels": map[string]string{"note": strings.Repeat("x", 9<<20)}, "value": "1", "timestamp": 1300},
			}}}
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"status": "success", "data": data})
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

// exemplarPool is a handler on cluster c1 whose metrics come from an exemplarStore (a shared store, no cluster label),
// its Prometheus answers kept a minute as the chart keeps them, and the pool on it with links and the scope as given.
func exemplarPool(t *testing.T, links signallinks.Config, scope bool) (*Handler, *QueryPool, *exemplarStore, *memAudit) {
	t.Helper()
	store, addr := newExemplarStore(t)
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_URL", addr)
	t.Setenv("PROMETHEUS_SERVICE", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_NAMESPACE_LABEL", "")
	api := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(api.Close)
	blob := fmt.Sprintf("apiVersion: v1\nkind: Config\nclusters:\n- name: test\n  cluster:\n    server: %s\ncontexts:\n- name: test\n  context:\n    cluster: test\n    user: test\ncurrent-context: test\nusers:\n- name: test\n  user:\n    token: fake-token\n", api.URL)
	svc, err := k8s.NewService(context.Background(), metricsRegistry{blob: blob}, false, nil, k8s.ServiceOptions{BreakerFails: metricsBreakerFails, QueryCacheTTL: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	rows := &memAudit{}
	h := &Handler{svc: svc, auditStore: rows}
	return h, NewQueryPool(h, QueryPoolOptions{NamespaceScope: scope, SignalLinks: links}), store, rows
}

var linksOn = signallinks.Config{Mode: signallinks.ModeAuto}

const exemplarRange = "&start=1200&end=1800&step=60"

type exemplarRead struct {
	Available  *bool  `json:"available"`
	Off        string `json:"off"`
	Read       int    `json:"read"`
	More       int    `json:"more"`
	Namespaces []string
	Results    []struct {
		Metric    map[string]string `json:"metric"`
		Exemplars []exemplarPoint   `json:"exemplars"`
	} `json:"results"`
}

func readExemplars(t *testing.T, w *httptest.ResponseRecorder) exemplarRead {
	t.Helper()
	var a exemplarRead
	if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil {
		t.Fatalf("%d %s: %v", w.Code, w.Body, err)
	}
	return a
}

func exemplarsOf(q string) string {
	return "/api/v1/prometheus/query_exemplars?query=" + url.QueryEscape(q) + exemplarRange
}

// The exemplars are read only where the cluster's signal links are on and the kind is not turned off: off, the answer
// says why, the store is asked nothing and the person's minute is not taken. k8s-service's own route, which the
// gateway reaches with the pool off and which has no signal links, answers off the same way.
func TestExemplarsAreReadOnlyWhereTheClustersSignalLinksAreOn(t *testing.T) {
	t.Setenv("QUERY_POOL_PER_PERSON_PER_MINUTE", "1")
	for name, c := range map[string]struct {
		links signallinks.Config
		off   string
	}{
		"mode off":            {signallinks.Config{Mode: signallinks.ModeOff}, "signal links are off"},
		"this cluster off":    {signallinks.Config{Mode: signallinks.ModeAuto, Clusters: map[string]string{"c1": signallinks.ModeOff}}, "signal links are off"},
		"the kind turned off": {signallinks.Config{Mode: signallinks.ModeManual, Kinds: map[string]bool{signallinks.KindExemplarToTrace: false}}, "kinds.exemplarToTrace"},
	} {
		t.Run(name, func(t *testing.T) {
			_, pool, store, _ := exemplarPool(t, c.links, false)
			for i := 0; i < 3; i++ {
				w := asReader(pool.PrometheusQueryExemplars, exemplarsOf("http_requests_total"), wholeReader)
				a := readExemplars(t, w)
				if w.Code != http.StatusOK || !strings.Contains(a.Off, c.off) || len(a.Results) != 0 || a.Available != nil {
					t.Fatalf("read %d: %d %s", i+1, w.Code, w.Body)
				}
			}
			if n := len(store.requests()); n != 0 {
				t.Fatalf("the store was asked %d times", n)
			}
		})
	}
	h, pool, store, _ := exemplarPool(t, signallinks.Config{Mode: signallinks.ModeAuto, Clusters: map[string]string{"c2": signallinks.ModeOff}}, false)
	w := asReader(h.PrometheusQueryExemplars, exemplarsOf("http_requests_total"), wholeReader)
	if a := readExemplars(t, w); w.Code != http.StatusOK || !strings.Contains(a.Off, "query pool") || len(store.requests()) != 0 {
		t.Fatalf("the console's route: %d %s", w.Code, w.Body)
	}
	// cluster c2 is off: its answers take none of the person's one read of the minute, which c1's read then takes
	for i := 0; i < 3; i++ {
		w = httptest.NewRecorder()
		pool.PrometheusQueryExemplars(w, logSearchRequestAs(exemplarsOf("http_requests_total"), "c2", "", wholeReader))
		if a := readExemplars(t, w); w.Code != http.StatusOK || a.Off == "" {
			t.Fatalf("c2 off, read %d: %d %s", i+1, w.Code, w.Body)
		}
	}
	if w := asReader(pool.PrometheusQueryExemplars, exemplarsOf("http_requests_total"), wholeReader); w.Code != http.StatusOK || readExemplars(t, w).Read != 9 {
		t.Fatalf("on: %d %s", w.Code, w.Body)
	}
	w = asReader(pool.PrometheusQueryExemplars, exemplarsOf("up"), wholeReader)
	if w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") == "" || !strings.Contains(w.Body.String(), "too many dashboard queries") {
		t.Fatalf("a second read in the minute: %d %s", w.Code, w.Body)
	}
	if n := len(store.requests()); n != 1 {
		t.Fatalf("the store was asked %d times, want the one read", n)
	}
}

// A read answers each series' exemplars with their value, time, labels and trace ID, the series in the order of their
// labels; it is sent with the range it was asked for, leaves no audit row, and the same read by the same person within
// the cache's minute asks the store once.
func TestAnExemplarReadAnswersEachPointWithItsTrace(t *testing.T) {
	_, pool, store, rows := exemplarPool(t, linksOn, false)
	w := asReader(pool.PrometheusQueryExemplars, exemplarsOf(`http_requests_total`), wholeReader)
	a := readExemplars(t, w)
	if w.Code != http.StatusOK || a.Available == nil || !*a.Available || a.Read != 9 || a.More != 0 || len(a.Results) != 3 {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	for i, s := range a.Results {
		if s.Metric["namespace"] != []string{"a", "b", "c"}[i] || len(s.Exemplars) != 3 {
			t.Fatalf("series %d: %+v", i, s)
		}
		for k, p := range s.Exemplars {
			if p.TraceID != exemplarTrace(i, k) || p.Labels["trace_id"] != p.TraceID || p.V != storeSeries[i].value+float64(k) || p.T != 1210.5+float64(i)+float64(k*200) {
				t.Fatalf("series %d point %d: %+v", i, k, p)
			}
		}
	}
	asReader(pool.PrometheusQueryExemplars, exemplarsOf(`http_requests_total`), wholeReader)
	sent := store.requests()
	if len(sent) != 1 || sent[0].Query().Get("start") != "1200" || sent[0].Query().Get("end") != "1800" || sent[0].Query().Get("query") != "http_requests_total" {
		t.Fatalf("the store was sent %v", sent)
	}
	if len(rows.rows) != 0 {
		t.Fatalf("audit rows %+v: a Prometheus read leaves none", rows.rows)
	}
}

// A grant held to namespace a reads only a's exemplars, whatever the query tries: each request the store was sent holds
// namespace="a" in each of its selectors, and every series answered is a's, with a's trace IDs. Without the pool's
// namespace scope such a grant is refused, the store asked nothing; a dashboard namespace outside the grant is a 403.
func TestAGrantLimitedToNamespacesReadsOnlyItsOwnExemplars(t *testing.T) {
	_, pool, store, _ := exemplarPool(t, linksOn, true)
	for _, q := range wideningPanels {
		w := asReader(pool.PrometheusQueryExemplars, exemplarsOf(q), scopedReader)
		if w.Code == http.StatusBadRequest || w.Code == http.StatusBadGateway {
			continue // a query the scope cannot be written into, refused before the store
		}
		a := readExemplars(t, w)
		if w.Code != http.StatusOK || strings.Join(a.Namespaces, ",") != "a" {
			t.Fatalf("%s: %d %s", q, w.Code, w.Body)
		}
		for _, s := range a.Results {
			if s.Metric["namespace"] != "a" {
				t.Fatalf("%s: a series outside the grant: %v", q, s.Metric)
			}
			for _, p := range s.Exemplars {
				if p.TraceID != exemplarTrace(0, 0) && p.TraceID != exemplarTrace(0, 1) && p.TraceID != exemplarTrace(0, 2) {
					t.Fatalf("%s: a trace of another namespace: %+v", q, p)
				}
			}
		}
	}
	sent := store.requests()
	if len(sent) == 0 {
		t.Fatal("the store was asked nothing: the check above checked nothing")
	}
	for _, u := range sent {
		if u.Path != "/api/v1/query_exemplars" || !heldTo(t, u.Query().Get("query"), "namespace", "a", false) {
			t.Fatalf("the store was sent %s %s without namespace=\"a\" in a selector", u.Path, u.Query().Get("query"))
		}
	}

	w := asReader(pool.PrometheusQueryExemplars, exemplarsOf("http_requests_total")+"&namespaces=b", scopedReader)
	if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "outside your grant") {
		t.Fatalf("a dashboard namespace outside the grant: %d %s", w.Code, w.Body)
	}
	_, off, offStore, _ := exemplarPool(t, linksOn, false)
	w = asReader(off.PrometheusQueryExemplars, exemplarsOf("http_requests_total"), scopedReader)
	if w.Code != http.StatusForbidden || len(offStore.requests()) != 0 {
		t.Fatalf("the scope off: %d %s, store asked %d times", w.Code, w.Body, len(offStore.requests()))
	}
}

// What a read refuses before the store: no query, a range not in whole seconds, no step, a step under a second, an end
// before its start and more steps than Prometheus answers, each a 400 in the range route's words.
func TestAnExemplarReadTakesTheRangeOfTheSeriesRead(t *testing.T) {
	_, pool, store, _ := exemplarPool(t, linksOn, false)
	for target, words := range map[string]string{
		"/api/v1/prometheus/query_exemplars?start=1&end=2&step=1":                 "query parameter required",
		"/api/v1/prometheus/query_exemplars?query=up&start=1.5&end=2&step=1":      "whole seconds",
		"/api/v1/prometheus/query_exemplars?query=up&start=1&end=2":               "step is required",
		"/api/v1/prometheus/query_exemplars?query=up&start=1&end=2&step=0":        "1 second or more",
		"/api/v1/prometheus/query_exemplars?query=up&start=20&end=2&step=1":       "before start",
		"/api/v1/prometheus/query_exemplars?query=up&start=0&end=12000000&step=1": "Prometheus takes at most",
	} {
		w := asReader(pool.PrometheusQueryExemplars, target, wholeReader)
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), words) {
			t.Errorf("%s: %d %s", target, w.Code, w.Body)
		}
	}
	if n := len(store.requests()); n != 0 {
		t.Fatalf("the store was asked %d times", n)
	}
}

// A store answer past the byte cap is refused as too broad before it is decoded, and a store slower than the read's
// time ends the read with a 504; neither is kept, so the next read asks again.
func TestAnExemplarReadEndsAtItsCapsOfBytesAndTime(t *testing.T) {
	_, pool, store, _ := exemplarPool(t, linksOn, false)
	store.huge = true
	w := asReader(pool.PrometheusQueryExemplars, exemplarsOf("http_requests_total"), wholeReader)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "past 8 MiB") {
		t.Fatalf("a 9 MiB answer: %d %.300s", w.Code, w.Body)
	}
	store.mu.Lock()
	store.huge, store.delay = false, 400*time.Millisecond
	store.mu.Unlock()
	was := exemplarReadTimeout
	exemplarReadTimeout = 100 * time.Millisecond
	t.Cleanup(func() { exemplarReadTimeout = was })
	w = asReader(pool.PrometheusQueryExemplars, exemplarsOf("http_requests_total"), wholeReader)
	if w.Code != http.StatusGatewayTimeout {
		t.Fatalf("a store slower than the read's time: %d %s", w.Code, w.Body)
	}
	if n := len(store.requests()); n != 2 {
		t.Fatalf("the store was asked %d times, want each read once", n)
	}
}

// The answer keeps one exemplar a step of each series, the highest; past exemplarsPerSeries steps one a wider slot, so a
// series keeps at most exemplarsPerSeries; and exemplarsMax in all, the series in the order of their labels, saying how
// many it left out. NaN and infinities are left out, and a trace ID is read from the first trace label there is, only
// when it is 16 or 32 hex digits, lower-cased.
func TestTheExemplarAnswerKeepsOneAStepAndItsCaps(t *testing.T) {
	ex := func(t float64, v float64, trace string) k8s.PrometheusExemplar {
		return k8s.PrometheusExemplar{T: t, V: v, Labels: map[string]string{"trace_id": trace}}
	}
	one := exemplarAnswer([]k8s.PrometheusExemplarSeries{{Metric: map[string]string{"a": "1"}, Exemplars: []k8s.PrometheusExemplar{
		ex(1201, 3, "aa"), ex(1210, 9, "bb"), ex(1250, 9, "cc"), ex(1270, math.NaN(), "dd"), ex(1275, math.Inf(1), "ee"), ex(1280, 1, "ff"),
	}}}, 1200, 1800, 60)
	pts := one["results"].([]map[string]interface{})[0]["exemplars"].([]exemplarPoint)
	if len(pts) != 2 || pts[0].T != 1210 || pts[1].T != 1280 || one["read"] != 6 || one["more"] != nil {
		t.Fatalf("one a step, the highest and the earliest of equal ones: %+v %v", pts, one)
	}

	var long []k8s.PrometheusExemplar
	for i := 0; i < 5000; i++ {
		long = append(long, ex(float64(i*10), float64(i%7), ""))
	}
	wide := exemplarAnswer([]k8s.PrometheusExemplarSeries{{Metric: map[string]string{}, Exemplars: long}}, 0, 50000, 10)
	if n := len(wide["results"].([]map[string]interface{})[0]["exemplars"].([]exemplarPoint)); n > exemplarsPerSeries || n < exemplarsPerSeries-1 {
		t.Fatalf("5 000 steps keep %d points, want at most %d", n, exemplarsPerSeries)
	}

	var many []k8s.PrometheusExemplarSeries
	for s := 0; s < 300; s++ {
		var e []k8s.PrometheusExemplar
		for k := 0; k < 10; k++ {
			e = append(e, ex(float64(1200+k*60), 1, ""))
		}
		many = append(many, k8s.PrometheusExemplarSeries{Metric: map[string]string{"pod": fmt.Sprintf("p-%03d", 299-s)}, Exemplars: e})
	}
	capped := exemplarAnswer(many, 1200, 1800, 60)
	results := capped["results"].([]map[string]interface{})
	kept := 0
	for _, r := range results {
		kept += len(r["exemplars"].([]exemplarPoint))
	}
	if kept != exemplarsMax || capped["more"] != 3000-exemplarsMax || capped["read"] != 3000 {
		t.Fatalf("kept %d more %v read %v, want %d of 3000", kept, capped["more"], capped["read"], exemplarsMax)
	}
	if first := results[0]["metric"].(map[string]string)["pod"]; first != "p-000" {
		t.Fatalf("the series are kept in the order of their labels, the first is %s", first)
	}

	for labels, want := range map[string]string{
		`{"trace_id":"0123456789ABCDEF0123456789abcdef"}`: "0123456789abcdef0123456789abcdef",
		`{"traceID":"0123456789abcdef"}`:                  "0123456789abcdef",
		`{"trace_id":"EpTxMJ40fUus7aGY"}`:                 "",
		`{"trace_id":"","traceId":"aaaaaaaaaaaaaaaa"}`:    "aaaaaaaaaaaaaaaa",
		`{"span_id":"aaaaaaaaaaaaaaaa"}`:                  "",
	} {
		var m map[string]string
		_ = json.Unmarshal([]byte(labels), &m)
		if got := traceIDOf(m); got != want {
			t.Errorf("%s: trace ID %q, want %q", labels, got, want)
		}
	}
}
