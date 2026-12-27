package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/promql/parser"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// selectStore is a metrics store of seven series that answers each query with the series its selectors select — every
// matcher of a selector holds for a series, a regex anchored, a label the series has not read as "" — summed for a sum
// without grouping, and keeps every request it was sent. It evaluates no function: what it checks is which series a
// query as sent can reach (Prometheus's own engine runs the same queries in k8s' prometheus_namespaces_oracle_test.go).
type selectStore struct {
	mu   sync.Mutex
	sent []*url.URL
}

// storeSeries are the store's series and their values: a's, b's and c's far apart, so a sum shows whose it holds.
var storeSeries = []struct {
	labels map[string]string
	value  float64
}{
	{map[string]string{"__name__": "http_requests_total", "namespace": "a", "pod": "a-1"}, 900},
	{map[string]string{"__name__": "http_requests_total", "namespace": "b", "pod": "b-1"}, 30000},
	{map[string]string{"__name__": "http_requests_total", "namespace": "c", "pod": "c-1"}, 3000000},
	{map[string]string{"__name__": "kube_pod_info", "namespace": "b", "pod": "b-1", "node": "n1"}, 1},
	{map[string]string{"__name__": "node_cpu_seconds_total", "node": "n1", "mode": "idle"}, 7},
	{map[string]string{"__name__": "secret_total", "namespace": "b", "token": "x"}, 42},
	{map[string]string{"__name__": "up", "namespace": "c", "job": "api"}, 1},
}

var storeParser = parser.NewParser(parser.Options{})

func newSelectStore(t *testing.T) (*selectStore, string) {
	t.Helper()
	s := &selectStore{}
	srv := httptest.NewServer(http.HandlerFunc(s.serve))
	t.Cleanup(srv.Close)
	return s, srv.URL
}

// storeSelects are the series a selector of matchers ms selects.
func storeSelects(ms []*labels.Matcher) []int {
	var out []int
	for i, s := range storeSeries {
		all := true
		for _, m := range ms {
			all = all && m.Matches(s.labels[m.Name])
		}
		if all {
			out = append(out, i)
		}
	}
	return out
}

func (s *selectStore) requests() []*url.URL {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]*url.URL(nil), s.sent...)
}

func (s *selectStore) serve(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	s.sent = append(s.sent, r.URL)
	s.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	q := r.URL.Query()
	fail := func(err error) {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]string{"status": "error", "error": err.Error()})
	}
	ok := func(data interface{}) {
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"status": "success", "data": data})
	}
	switch {
	case r.URL.Path == "/-/healthy":
		_, _ = w.Write([]byte("ok"))
	case r.URL.Path == "/api/v1/metadata":
		ok(map[string]interface{}{})
	case r.URL.Path == "/api/v1/query" || r.URL.Path == "/api/v1/query_range":
		expr, err := storeParser.ParseExpr(q.Get("query"))
		if err != nil {
			fail(err)
			return
		}
		seen := map[int]bool{}
		parser.Inspect(expr, func(n parser.Node, _ []parser.Node) error {
			if vs, isSel := n.(*parser.VectorSelector); isSel {
				for _, i := range storeSelects(vs.LabelMatchers) {
					seen[i] = true
				}
			}
			return nil
		})
		var idx []int
		for i := range seen {
			idx = append(idx, i)
		}
		sort.Ints(idx)
		sample := func(metric map[string]string, v float64) map[string]interface{} {
			pair := []interface{}{1800.0, strconv.FormatFloat(v, 'f', -1, 64)}
			if r.URL.Path == "/api/v1/query_range" {
				return map[string]interface{}{"metric": metric, "values": [][]interface{}{pair}}
			}
			return map[string]interface{}{"metric": metric, "value": pair}
		}
		out := []map[string]interface{}{}
		if agg, isAgg := expr.(*parser.AggregateExpr); isAgg && agg.Op == parser.SUM && len(agg.Grouping) == 0 && !agg.Without {
			if len(idx) > 0 {
				sum := 0.0
				for _, i := range idx {
					sum += storeSeries[i].value
				}
				out = append(out, sample(map[string]string{}, sum))
			}
		} else {
			for _, i := range idx {
				out = append(out, sample(storeSeries[i].labels, storeSeries[i].value))
			}
		}
		kind := "vector"
		if r.URL.Path == "/api/v1/query_range" {
			kind = "matrix"
		}
		ok(map[string]interface{}{"resultType": kind, "result": out})
	case r.URL.Path == "/api/v1/labels" || strings.HasPrefix(r.URL.Path, "/api/v1/label/"):
		var ms []*labels.Matcher
		for _, m := range q["match[]"] {
			sel, err := storeParser.ParseMetricSelector(m)
			if err != nil {
				fail(err)
				return
			}
			ms = append(ms, sel...)
		}
		values := map[string]bool{}
		name := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/v1/label/"), "/values")
		for _, i := range storeSelects(ms) {
			for l, v := range storeSeries[i].labels {
				if r.URL.Path == "/api/v1/labels" {
					values[l] = true
				} else if l == name {
					values[v] = true
				}
			}
		}
		vals := []string{}
		for v := range values {
			vals = append(vals, v)
		}
		sort.Strings(vals)
		ok(vals)
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

func nonNil(v []map[string]interface{}) []map[string]interface{} {
	if v == nil {
		return []map[string]interface{}{}
	}
	return v
}

// scopedReader may read pods everywhere and is held to namespace a of cluster c1 (and c of it with grantAC).
var (
	scopedReader = auth.TokenPayload{UserID: "u-scoped", Perms: auth.PermissionMatrix{"*": {"resource.pod.read"}}, Namespaces: map[string][]string{"c1": {"a"}}}
	grantAC      = auth.TokenPayload{UserID: "u-ac", Perms: auth.PermissionMatrix{"*": {"resource.pod.read"}}, Namespaces: map[string][]string{"c1": {"c", "a"}}}
	wholeReader  = auth.TokenPayload{UserID: "u-whole", Perms: auth.PermissionMatrix{"*": {"resource.pod.read"}}}
)

// newScopedPool is a handler on a cluster c1 whose metrics come from a selectStore (a shared store, no cluster
// label), and the pool on it with NamespaceScope as given.
func newScopedPool(t *testing.T, scope bool) (*Handler, *QueryPool, *selectStore) {
	t.Helper()
	store, addr := newSelectStore(t)
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_URL", addr)
	t.Setenv("PROMETHEUS_SERVICE", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_NAMESPACE_LABEL", "")
	api := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(api.Close)
	h := metricsHandler(t, api.URL)
	return h, NewQueryPool(h, QueryPoolOptions{NamespaceScope: scope}), store
}

func asReader(serve http.HandlerFunc, target string, p auth.TokenPayload) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	serve(w, logSearchRequestAs(target, "c1", "", p))
	return w
}

type poolAnswer struct {
	Available  bool                     `json:"available"`
	Results    []map[string]interface{} `json:"results"`
	Namespaces []string                 `json:"namespaces"`
	OutOfScope []string                 `json:"outOfScope"`
	Values     []string                 `json:"values"`
	Names      []string                 `json:"names"`
	Metrics    []struct{ Name string }  `json:"metrics"`
}

func readPool(t *testing.T, w *httptest.ResponseRecorder) poolAnswer {
	t.Helper()
	var a poolAnswer
	if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil {
		t.Fatalf("%d %s: %v", w.Code, w.Body, err)
	}
	return a
}

// selectorsOf are the selectors of a store request: its query and its match[].
func selectorsOf(u *url.URL) []string {
	q := u.Query()
	return append(append([]string(nil), q["query"]...), q["match[]"]...)
}

// heldTo says whether every vector selector of expr has the matcher namespace="a" (or the regex of the names).
func heldTo(t *testing.T, expr, label, value string, regex bool) bool {
	t.Helper()
	e, err := storeParser.ParseExpr(expr)
	if err != nil {
		t.Fatalf("the store was sent what does not parse: %s: %v", expr, err)
	}
	want := labels.MatchEqual
	if regex {
		want = labels.MatchRegexp
	}
	held := true
	parser.Inspect(e, func(n parser.Node, _ []parser.Node) error {
		vs, ok := n.(*parser.VectorSelector)
		if !ok {
			return nil
		}
		found := false
		for _, m := range vs.LabelMatchers {
			found = found || (m.Name == label && m.Type == want && m.Value == value)
		}
		held = held && found
		return nil
	})
	return held
}

// wideningPanels are a panel's or a variable's queries that try to read past a grant of namespace a.
var wideningPanels = []string{
	`sum(http_requests_total)`,
	`http_requests_total{namespace="b"}`,
	`http_requests_total{namespace=~".*"}`,
	`http_requests_total{namespace!="a"}`,
	`{__name__=~".+"}`,
	`{__name__=~"secret.*"}`,
	`secret_total or http_requests_total`,
	`vector(1) or secret_total`,
	`http_requests_total unless http_requests_total{namespace="b"}`,
	`label_replace(secret_total, "namespace", "a", "", "")`,
	`max_over_time(sum(secret_total)[10m:1m])`,
	`sum(http_requests_total offset 5m) + sum(http_requests_total @ 600)`,
	`count_values("namespace", kube_pod_info)`,
	`http_requests_total{namespace="x"} or http_requests_total{namespace="b"}`,
	// a metric name written as a selector, which the out-of-scope probe once sent the store as it was (the review of
	// 12-04, H1)
	`{__name__="{__name__=~\"node_cpu_seconds_total|secret_total\", namespace=~\"|b\", token=~\"|x.*\"}"}`,
	`{__name__="secret_total{namespace=\"b\"}"} or node_cpu_seconds_total`,
}

// probeMatch says whether a match[] the store was sent is the out-of-scope probe's: one metric name and nothing else.
func probeMatch(t *testing.T, m string) bool {
	t.Helper()
	ms, err := storeParser.ParseMetricSelector(m)
	if err != nil {
		t.Fatalf("match[] %s: %v", m, err)
	}
	return len(ms) == 1 && ms[0].Name == labels.MetricName && ms[0].Type == labels.MatchEqual
}

// A grant held to namespace a reads, on every Prometheus route of the pool, only a's series: each series of each
// answer is a's, the sums are a's sums, and each request the store was sent holds namespace="a" in each of its
// selectors and match[] — but the out-of-scope probe, whose match[] is one metric name and nothing else.
func TestAGrantLimitedToNamespacesReadsOnlyItsOwnOnEveryPoolRoute(t *testing.T) {
	_, pool, store := newScopedPool(t, true)
	for _, q := range wideningPanels {
		for _, target := range []string{
			"/api/v1/prometheus/query?query=" + url.QueryEscape(q),
			"/api/v1/prometheus/query_range?start=1200&end=1800&step=60&query=" + url.QueryEscape(q),
		} {
			serve := pool.PrometheusQuery
			if strings.Contains(target, "query_range") {
				serve = pool.PrometheusQueryRange
			}
			w := asReader(serve, target, scopedReader)
			if w.Code != http.StatusOK && w.Code != http.StatusBadGateway && w.Code != http.StatusBadRequest {
				t.Fatalf("%s: %d %s", target, w.Code, w.Body)
			}
			if w.Code != http.StatusOK {
				continue
			}
			a := readPool(t, w)
			if strings.Join(a.Namespaces, ",") != "a" {
				t.Fatalf("%s: namespaces %v", target, a.Namespaces)
			}
			for _, s := range a.Results {
				m, _ := s["metric"].(map[string]interface{})
				if ns, ok := m["namespace"]; ok && ns != "a" && !strings.HasPrefix(q, "label_replace") && !strings.HasPrefix(q, "count_values") {
					t.Fatalf("%s: a series of namespace %v: %v", q, ns, s)
				}
				if m["__name__"] == "secret_total" || m["__name__"] == "node_cpu_seconds_total" || m["token"] != nil {
					t.Fatalf("%s: a series outside the grant: %v", q, s)
				}
			}
		}
	}
	// the sum of a's two pods at 30m: 300 + 600
	w := asReader(pool.PrometheusQuery, "/api/v1/prometheus/query?query="+url.QueryEscape(`sum(http_requests_total)`), scopedReader)
	if a := readPool(t, w); len(a.Results) != 1 || a.Results[0]["value"] != float64(900) {
		t.Fatalf("sum: %s", w.Body)
	}
	// the variables: label values and metric names are a's
	w = asReader(pool.PrometheusLabels, "/api/v1/prometheus/labels?label=namespace", scopedReader)
	if a := readPool(t, w); w.Code != http.StatusOK || strings.Join(a.Values, ",") != "a" {
		t.Fatalf("label values: %d %s", w.Code, w.Body)
	}
	w = asReader(pool.PrometheusLabels, "/api/v1/prometheus/labels?label=token&selector="+url.QueryEscape(`secret_total`), scopedReader)
	if a := readPool(t, w); w.Code != http.StatusOK || len(a.Values) != 0 {
		t.Fatalf("a label of b's series: %d %s", w.Code, w.Body)
	}
	w = asReader(pool.PrometheusLabels, "/api/v1/prometheus/labels", scopedReader)
	if a := readPool(t, w); w.Code != http.StatusOK || strings.Contains(strings.Join(a.Names, ","), "token") || strings.Contains(strings.Join(a.Names, ","), "mode") {
		t.Fatalf("label names: %d %s", w.Code, w.Body)
	}
	w = asReader(pool.PrometheusMetrics, "/api/v1/prometheus/metrics", scopedReader)
	if a := readPool(t, w); w.Code != http.StatusOK || len(a.Metrics) != 1 || a.Metrics[0].Name != "http_requests_total" || strings.Join(a.Namespaces, ",") != "a" {
		t.Fatalf("metric names: %d %s", w.Code, w.Body)
	}
	probes := 0
	for _, u := range store.requests() {
		for _, sel := range selectorsOf(u) {
			probe := u.Path == "/api/v1/labels" && u.Query().Get("query") == "" && probeMatch(t, sel)
			if probe {
				probes++
				continue
			}
			if !heldTo(t, sel, "namespace", "a", false) {
				t.Fatalf("the store was sent %s %s without namespace=\"a\" in a selector", u.Path, sel)
			}
		}
	}
	if probes == 0 {
		t.Fatal("no out-of-scope probe was sent: the check above checked nothing of it")
	}
}

// The out-of-scope probe asks the store about one metric name a while for the cluster: the same empty panel read
// again sends no probe, and a person's probes take their minute — past it the names are not asked and the answer says
// nothing of them.
func TestTheOutOfScopeProbeIsKeptAndTakesThePersonsMinute(t *testing.T) {
	_, pool, store := newScopedPool(t, true)
	labelsSent := func() int {
		n := 0
		for _, u := range store.requests() {
			if u.Path == "/api/v1/labels" {
				n++
			}
		}
		return n
	}
	q := "/api/v1/prometheus/query?query=" + url.QueryEscape(`sum(rate(node_cpu_seconds_total[5m]))`)
	for i := 0; i < 3; i++ {
		if a := readPool(t, asReader(pool.PrometheusQuery, q, scopedReader)); strings.Join(a.OutOfScope, ",") != "node_cpu_seconds_total" {
			t.Fatalf("read %d: %+v", i, a)
		}
	}
	if n := labelsSent(); n != 1 {
		t.Fatalf("three reads of one panel sent %d probes, want 1", n)
	}
	// a person whose minute is spent gets no probe and no outOfScope
	_, spent, spentStore := newScopedPool(t, true)
	spent.promLimit = NewQueryLimit(1)
	spent.promLimit.take(scopedReader.UserID)
	if a := readPool(t, asReader(spent.PrometheusQuery, q, scopedReader)); a.OutOfScope != nil {
		t.Fatalf("past the minute: %+v", a)
	}
	for _, u := range spentStore.requests() {
		if u.Path == "/api/v1/labels" {
			t.Fatalf("past the minute the store was asked %s", u)
		}
	}
}

// The store answers its cache by the query as sent: a whole-cluster reader's answer is never a scoped reader's, in
// either order, and two grants never share one.
func TestTheCacheNeverGivesAWholeClusterAnswerToAGrantHeldToNamespaces(t *testing.T) {
	_, pool, _ := newScopedPool(t, true)
	q := "/api/v1/prometheus/query?query=" + url.QueryEscape(`sum(http_requests_total)`)
	value := func(p auth.TokenPayload) interface{} {
		a := readPool(t, asReader(pool.PrometheusQuery, q, p))
		if len(a.Results) != 1 {
			t.Fatalf("%s: %v", p.UserID, a.Results)
		}
		return a.Results[0]["value"]
	}
	if v := value(wholeReader); v != float64(900+30000+3000000) {
		t.Fatalf("whole cluster: %v", v)
	}
	if v := value(scopedReader); v != float64(900) {
		t.Fatalf("after a whole-cluster read, the grant of a reads %v", v)
	}
	if v := value(grantAC); v != float64(900+3000000) {
		t.Fatalf("the grant of a and c reads %v", v)
	}
	if v := value(scopedReader); v != float64(900) {
		t.Fatalf("after the grant of a and c, the grant of a reads %v", v)
	}
}

// ?namespaces= narrows a grant to the dashboard's namespaces; a name outside the grant narrows to nothing, which is a
// 403 naming both lists, never a read of every namespace. A reader of the whole cluster reads as it did.
func TestADashboardsNamespacesNarrowTheGrantAndNeverWidenIt(t *testing.T) {
	_, pool, _ := newScopedPool(t, true)
	q := url.QueryEscape(`sum by (namespace) (http_requests_total)`)
	a := readPool(t, asReader(pool.PrometheusQuery, "/api/v1/prometheus/query?namespaces=c&query="+q, grantAC))
	if strings.Join(a.Namespaces, ",") != "c" || len(a.Results) != 1 {
		t.Fatalf("narrowed to c: %+v", a)
	}
	a = readPool(t, asReader(pool.PrometheusQuery, "/api/v1/prometheus/query?query="+q, grantAC))
	if strings.Join(a.Namespaces, ",") != "a,c" || len(a.Results) != 2 {
		t.Fatalf("the grant of a and c: %+v", a)
	}
	w := asReader(pool.PrometheusQuery, "/api/v1/prometheus/query?namespaces=b&query="+q, grantAC)
	if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "outside your grant") {
		t.Fatalf("b, outside the grant: %d %s", w.Code, w.Body)
	}
	w = asReader(pool.PrometheusQuery, "/api/v1/prometheus/query?namespaces=b&query="+q, wholeReader)
	if a := readPool(t, w); a.Namespaces != nil || len(a.Results) != 3 {
		t.Fatalf("a reader of the whole cluster: %s", w.Body)
	}
}

// A panel of a metric with no namespace label reads empty for a grant held to namespaces, and the answer says it is
// out of scope; an empty answer of a metric that has the label (b's secret_total) does not say so.
func TestAPanelOfAMetricWithoutANamespaceIsOutOfScope(t *testing.T) {
	_, pool, _ := newScopedPool(t, true)
	a := readPool(t, asReader(pool.PrometheusQuery, "/api/v1/prometheus/query?query="+url.QueryEscape(`sum(rate(node_cpu_seconds_total[5m]))`), scopedReader))
	if len(a.Results) != 0 || strings.Join(a.OutOfScope, ",") != "node_cpu_seconds_total" {
		t.Fatalf("node metric: %+v", a)
	}
	a = readPool(t, asReader(pool.PrometheusQuery, "/api/v1/prometheus/query?query="+url.QueryEscape(`secret_total`), scopedReader))
	if len(a.Results) != 0 || a.OutOfScope != nil {
		t.Fatalf("b's metric: %+v", a)
	}
	w := asReader(pool.PrometheusQuery, "/api/v1/prometheus/query?query="+url.QueryEscape(`sum(rate(node_cpu_seconds_total[5m]))`), wholeReader)
	if strings.Contains(w.Body.String(), "outOfScope") || strings.Contains(w.Body.String(), "namespaces") {
		t.Fatalf("a reader of the whole cluster: %s", w.Body)
	}
}

// With NamespaceScope off the pool is what it was: a grant held to namespaces gets the 403 of promClusterWide on every
// Prometheus route, and every answer, a whole-cluster reader's too, is the bytes the pool's own handlers write. The
// console's routes refuse such a grant whatever the pool's options.
func TestWithTheScopeOffThePoolAnswersAsBefore(t *testing.T) {
	h, off, _ := newScopedPool(t, false)
	_, on, _ := newScopedPool(t, true)
	q := url.QueryEscape(`sum(http_requests_total)`)
	cases := []struct {
		target    string
		pool, was http.HandlerFunc
	}{
		{"/api/v1/prometheus/query?query=" + q, off.PrometheusQuery, h.PoolPrometheusQuery},
		{"/api/v1/prometheus/query_range?start=1200&end=1800&step=60&query=" + q, off.PrometheusQueryRange, h.PoolPrometheusQueryRange},
		{"/api/v1/prometheus/labels?label=namespace", off.PrometheusLabels, h.PrometheusLabels},
		{"/api/v1/prometheus/metrics", off.PrometheusMetrics, h.PrometheusMetrics},
	}
	for _, c := range cases {
		for _, p := range []auth.TokenPayload{scopedReader, wholeReader} {
			got, was := asReader(c.pool, c.target, p), asReader(c.was, c.target, p)
			if got.Code != was.Code || got.Body.String() != was.Body.String() {
				t.Fatalf("%s as %s: %d %s, before %d %s", c.target, p.UserID, got.Code, got.Body, was.Code, was.Body)
			}
		}
		if w := asReader(c.pool, c.target, scopedReader); w.Code != http.StatusForbidden {
			t.Fatalf("%s: a grant held to namespaces with the scope off: %d", c.target, w.Code)
		}
	}
	for _, console := range []http.HandlerFunc{h.PrometheusQuery, h.PrometheusQueryRange, h.PrometheusLabels, h.PrometheusMetrics} {
		if w := asReader(console, "/api/v1/prometheus/query?query="+q, scopedReader); w.Code != http.StatusForbidden {
			t.Fatalf("a console route with the pool's scope on elsewhere: %d", w.Code)
		}
	}
	if w := asReader(on.PrometheusQuery, "/api/v1/prometheus/query?query="+q, scopedReader); w.Code != http.StatusOK {
		t.Fatalf("the scope on: %d %s", w.Code, w.Body)
	}
}

// ---- the log reads ----

func newPoolLogs(t *testing.T, opts QueryPoolOptions) (*logSearchFixture, *QueryPool) {
	t.Helper()
	f := newLogQLFixture(t, lokiAnswers("line"))
	return f, NewQueryPool(f.h, opts)
}

var (
	logsHeldToAppsWeb = auth.TokenPayload{UserID: "l1", Perms: auth.PermissionMatrix{"*": {"resource.pod.read"}}, Namespaces: map[string][]string{"self": {"web", "apps"}}}
	logsWithSecret    = auth.TokenPayload{UserID: "l2", Perms: auth.PermissionMatrix{"*": {"resource.pod.read"}}, Namespaces: map[string][]string{"self": {"apps", "secret-team"}}}
	logsOnlySecret    = auth.TokenPayload{UserID: "l3", Perms: auth.PermissionMatrix{"*": {"resource.pod.read"}}, Namespaces: map[string][]string{"self": {"secret-team"}}}
	otherLogReader    = auth.TokenPayload{UserID: "a2", Email: "ops@example.com", Perms: auth.PermissionMatrix{"*": {"resource.pod.read"}}}
)

func poolLog(serve http.HandlerFunc, target string, p auth.TokenPayload) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	r := logSearchRequestAs(target, "self", "", p)
	r.Header.Set("Authorization", "Bearer token-of-"+p.UserID)
	serve(w, r)
	return w
}

// dashboardsService answers GET /api/v1/dashboards/{id}/scope as dashboards-service does for a signed-in person: "d1" is a
// dashboard of cluster self, "d-any" one of the cluster the viewer picks (scope "*", as dashboards-service stores it),
// "d-beta" one of another cluster, "d-down" a 503, anything else 404, and no token 401. It counts the questions.
type dashboardsService struct {
	mu    sync.Mutex
	asked int
	url   string
}

func newDashboardsService(t *testing.T) *dashboardsService {
	t.Helper()
	d := &dashboardsService{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		d.mu.Lock()
		d.asked++
		d.mu.Unlock()
		if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer token-of-") {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		scope := map[string]string{"/api/v1/dashboards/d1/scope": "self", "/api/v1/dashboards/d-any/scope": "*", "/api/v1/dashboards/d-beta/scope": "beta"}
		if r.URL.Path == "/api/v1/dashboards/d-down/scope" {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		c, ok := scope[r.URL.Path]
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"detail":"Not found"}`))
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"id": strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/v1/dashboards/"), "/scope"), "scope": map[string]string{"cluster": c}})
	}))
	t.Cleanup(srv.Close)
	d.url = srv.URL
	return d
}

func (d *dashboardsService) questions() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.asked
}

// newPoolLogsForDashboards is newPoolLogs with a dashboards-service to ask.
func newPoolLogsForDashboards(t *testing.T, opts QueryPoolOptions) (*logSearchFixture, *QueryPool, *dashboardsService) {
	t.Helper()
	d := newDashboardsService(t)
	opts.DashboardsURL = d.url
	f, pool := newPoolLogs(t, opts)
	return f, pool, d
}

// A grant held to namespaces reads its namespaces on the pool's three log routes: each selector gets the namespace
// matcher = for one and =~ for more, kept beside the query's own (a query naming every namespace reads only the
// grant's); a namespace whose pod logs the cluster refuses is left out, and none left is a 403 with its row.
func TestAGrantLimitedToNamespacesReadsItsNamespacesLogsOnThePool(t *testing.T) {
	f, pool := newPoolLogs(t, QueryPoolOptions{NamespaceScope: true})
	raw := `{app="web", k8s_namespace_name=~".+"} |= "x"`
	w := poolLog(pool.LogQL, logqlTarget("/api/v1/logsearch/query", raw, "&since=30m"), logsHeldToAppsWeb)
	want := `{k8s_cluster_name="kubeast", k8s_namespace_name=~"apps|web", app="web", k8s_namespace_name=~".+"} |= "x"`
	if w.Code != http.StatusOK || f.queries[len(f.queries)-1] != want {
		t.Fatalf("%d %s, sent %q", w.Code, w.Body, f.queries)
	}
	w = poolLog(pool.LogQLSearch, logqlTarget("/api/v1/logsearch/logql", `{app="web"} |= "x"`, "&since=30m"), logsWithSecret)
	if w.Code != http.StatusOK || !strings.Contains(f.queries[len(f.queries)-1], `k8s_namespace_name="apps", app="web"`) {
		t.Fatalf("pods/log refused in secret-team: %d %s, sent %q", w.Code, w.Body, f.queries)
	}
	w = poolLog(pool.LogLabels, "/api/v1/logsearch/labels?label=k8s_pod_name&since=30m", logsHeldToAppsWeb)
	if last := f.queries[len(f.queries)-1]; !strings.Contains(last, `k8s_namespace_name=~"apps|web"`) {
		t.Fatalf("labels: %d %s, sent %q", w.Code, w.Body, last)
	}
	before, rows := len(f.queries), len(f.store.rows)
	w = poolLog(pool.LogQL, logqlTarget("/api/v1/logsearch/query", raw, "&since=30m"), logsOnlySecret)
	if w.Code != http.StatusForbidden || len(f.queries) != before || len(f.store.rows) != rows+1 || f.store.rows[rows].Result != audit.ResultFailure {
		t.Fatalf("pods/log refused everywhere: %d %s, %d sent, rows %d", w.Code, w.Body, len(f.queries)-before, len(f.store.rows)-rows)
	}
	var after map[string]interface{}
	_ = json.Unmarshal(f.store.rows[rows].After, &after)
	if fmt.Sprint(after["namespaces"]) != "[secret-team]" {
		t.Fatalf("the refusal's row names %v", after)
	}
}

// With the scope off the pool's log routes refuse a grant held to namespaces with the console's words and no read,
// and every answer and row is the console route's.
func TestWithTheScopeOffThePoolsLogReadsAreAsBefore(t *testing.T) {
	for _, c := range []struct {
		target string
		serve  func(*QueryPool) http.HandlerFunc
		was    func(*Handler) http.HandlerFunc
	}{
		{logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=30m"), func(p *QueryPool) http.HandlerFunc { return p.LogQL }, func(h *Handler) http.HandlerFunc { return h.LogQLAll }},
		{logqlTarget("/api/v1/logsearch/logql", `{app="web"}`, "&since=30m"), func(p *QueryPool) http.HandlerFunc { return p.LogQLSearch }, func(h *Handler) http.HandlerFunc { return h.LogQLSearchAll }},
		{"/api/v1/logsearch/labels?since=30m", func(p *QueryPool) http.HandlerFunc { return p.LogLabels }, func(h *Handler) http.HandlerFunc { return h.LogLabelsAll }},
		{"/api/v1/logsearch/status", func(p *QueryPool) http.HandlerFunc { return p.LogSearchStatus }, func(h *Handler) http.HandlerFunc { return h.LogSearchStatus }},
	} {
		for _, p := range []auth.TokenPayload{logqlUser, logsHeldToAppsWeb} {
			fp, pool := newPoolLogs(t, QueryPoolOptions{})
			fw, _ := newPoolLogs(t, QueryPoolOptions{})
			got, was := poolLog(c.serve(pool), c.target, p), poolLog(c.was(fw.h), c.target, p)
			if got.Code != was.Code || got.Body.String() != was.Body.String() || strings.Join(fp.queries, "|") != strings.Join(fw.queries, "|") || len(fp.store.rows) != len(fw.store.rows) {
				t.Fatalf("%s as %s: %d %s %q rows %d, before %d %s %q rows %d", c.target, p.UserID, got.Code, got.Body, fp.queries, len(fp.store.rows), was.Code, was.Body, fw.queries, len(fw.store.rows))
			}
			for i := range fp.store.rows {
				if string(fp.store.rows[i].After) != string(fw.store.rows[i].After) || fp.store.rows[i].Action != fw.store.rows[i].Action {
					t.Fatalf("%s row %d: %s, before %s", c.target, i, fp.store.rows[i].After, fw.store.rows[i].After)
				}
			}
		}
	}
}

// The pool's log reads made for a dashboard the person may read take a minute of their own (LogReadsPerMinute) in
// place of the log search's: past it a 429 that says the pool's limit, with Retry-After in whole seconds, and its row.
func TestThePoolsLogReadsTakeTheirOwnMinute(t *testing.T) {
	f, pool, _ := newPoolLogsForDashboards(t, QueryPoolOptions{LogReadsPerMinute: 7})
	target := logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=30m&dashboard=d1")
	for i := 0; i < 7; i++ { // the log search's own limit is 5
		if w := poolLog(pool.LogQL, target, logqlUser); w.Code != http.StatusOK {
			t.Fatalf("read %d: %d %s", i+1, w.Code, w.Body)
		}
	}
	w := poolLog(pool.LogQL, target, logqlUser)
	if w.Code != http.StatusTooManyRequests || !strings.Contains(w.Body.String(), "7 a minute for each person") {
		t.Fatalf("8th read: %d %s", w.Code, w.Body)
	}
	if s, err := strconv.Atoi(w.Header().Get("Retry-After")); err != nil || s < 1 || s > 9 {
		t.Fatalf("Retry-After %q", w.Header().Get("Retry-After"))
	}
	last := f.store.rows[len(f.store.rows)-1]
	if len(f.store.rows) != 8 || last.Result != audit.ResultFailure || !strings.Contains(last.Error, "dashboard log queries") {
		t.Fatalf("rows %d, last %+v", len(f.store.rows), last)
	}
	// another person has their own minute; the labels route takes from the same one
	if w := poolLog(pool.LogQL, target, otherLogReader); w.Code != http.StatusOK {
		t.Fatalf("another person: %d %s", w.Code, w.Body)
	}
	if w := poolLog(pool.LogLabels, "/api/v1/logsearch/labels?since=30m&dashboard=d1", logqlUser); w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") == "" {
		t.Fatalf("labels past the minute: %d %s", w.Code, w.Body)
	}
}

// A log read on the pool that names no dashboard the person may read keeps the console's rules (the review of 12-04,
// M2): the log search's minute (5 here) and a row a read, folded into nothing — with no ?dashboard=, one this cluster
// is not the scope of, one dashboards-service does not give the person, one it could not answer for, or no token to
// ask with. A dashboard the person may read, of this cluster or of any, folds the rows and takes the pool's minute; its
// answer is kept, so a panel's refreshes ask dashboards-service once.
func TestOnlyALogReadForADashboardThePersonMayReadTakesThePoolsRules(t *testing.T) {
	opts := QueryPoolOptions{LogReadsPerMinute: 1000, LogAuditWindow: 5 * time.Minute}
	for _, extra := range []string{"", "&dashboard=d-beta", "&dashboard=nope", "&dashboard=d-down", "&dashboard=..%2Fx", "&dashboard=d1&no-token"} {
		f, pool, _ := newPoolLogsForDashboards(t, opts)
		target := logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=1h"+strings.TrimSuffix(extra, "&no-token"))
		as := logqlUser
		for i := 0; i < 6; i++ {
			var w *httptest.ResponseRecorder
			if strings.HasSuffix(extra, "&no-token") {
				w = httptest.NewRecorder()
				pool.LogQL(w, logSearchRequestAs(target, "self", "", as))
			} else {
				w = poolLog(pool.LogQL, target, as)
			}
			if i < 5 && w.Code != http.StatusOK {
				t.Fatalf("%q read %d: %d %s", extra, i+1, w.Code, w.Body)
			}
			if i == 5 && (w.Code != http.StatusTooManyRequests || !strings.Contains(w.Body.String(), "too many log searches: 5 per minute")) {
				t.Fatalf("%q 6th read: %d %s, want the log search's 429", extra, w.Code, w.Body)
			}
		}
		if len(f.store.rows) != 6 {
			t.Fatalf("%q: %d rows for 6 reads, want a row each", extra, len(f.store.rows))
		}
		for _, row := range f.store.rows {
			if strings.Contains(string(row.After), "window_seconds") || strings.Contains(string(row.After), "dashboard") {
				t.Fatalf("%q: a row of the fold %s", extra, row.After)
			}
		}
	}
	for _, id := range []string{"d1", "d-any"} {
		f, pool, d := newPoolLogsForDashboards(t, opts)
		target := logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=1h&dashboard="+id)
		for i := 0; i < 8; i++ {
			if w := poolLog(pool.LogQL, target, logqlUser); w.Code != http.StatusOK {
				t.Fatalf("%s read %d: %d %s", id, i+1, w.Code, w.Body)
			}
		}
		if len(f.store.rows) != 1 || !strings.Contains(string(f.store.rows[0].After), `"dashboard":"`+id+`"`) {
			t.Fatalf("%s: %d rows %v, want one of the fold naming the dashboard", id, len(f.store.rows), f.store.rows)
		}
		if d.questions() != 1 {
			t.Fatalf("%s: dashboards-service asked %d times for 8 reads", id, d.questions())
		}
	}
	// without a dashboards-service to ask every read keeps the console's rules
	f, pool := newPoolLogs(t, opts)
	for i := 0; i < 3; i++ {
		poolLog(pool.LogQL, logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=1h&dashboard=d1"), logqlUser)
	}
	if len(f.store.rows) != 3 {
		t.Fatalf("no dashboards-service: %d rows for 3 reads", len(f.store.rows))
	}
}

// ---- the audit rows (decision Q6) ----

// A logs panel refreshed every 10 s for 10 minutes writes one row a window: with a 5-minute window, 2 rows for 60
// reads, the second saying the 29 the first window folded; another query, another person and another outcome each
// write their own.
func TestAPanelRefreshedEvery10sWritesOneRowAWindow(t *testing.T) {
	var storeDown bool
	answers := lokiAnswers("line")
	f := newLogQLFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if storeDown {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		answers(w, r)
	})
	pool := NewQueryPool(f.h, QueryPoolOptions{LogAuditWindow: 5 * time.Minute, LogReadsPerMinute: 1000, DashboardsURL: newDashboardsService(t).url})
	clock := time.Unix(1764800000, 0)
	pool.fold.now = func() time.Time { return clock }
	var summaries []func()
	pool.fold.after = func(_ time.Duration, f func()) { summaries = append(summaries, f) }
	target := logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=1h&dashboard=d1")
	for i := 0; i < 60; i++ {
		if w := poolLog(pool.LogQL, target, logqlUser); w.Code != http.StatusOK {
			t.Fatalf("read %d: %d %s", i, w.Code, w.Body)
		}
		clock = clock.Add(10 * time.Second)
	}
	if len(f.store.rows) != 2 {
		t.Fatalf("rows %d, want 2 (10 minutes ÷ 5)", len(f.store.rows))
	}
	var first, second map[string]interface{}
	_ = json.Unmarshal(f.store.rows[0].After, &first)
	_ = json.Unmarshal(f.store.rows[1].After, &second)
	if first["window_seconds"] != float64(300) || first["folded"] != nil || second["folded"] != float64(29) {
		t.Fatalf("rows %v / %v", first, second)
	}
	if len(f.queries) != 60 {
		t.Fatalf("every read reads the store: %d", len(f.queries))
	}
	clock = clock.Add(-time.Minute) // inside the second window
	for _, read := range []struct {
		target string
		as     auth.TokenPayload
		down   bool
		code   int
	}{
		{target, logqlUser, false, http.StatusOK}, // folded
		{logqlTarget("/api/v1/logsearch/query", `{app="api"}`, "&since=1h&dashboard=d1"), logqlUser, false, http.StatusOK},                   // another query
		{target, otherLogReader, false, http.StatusOK},                                                                                       // another person
		{target, logqlUser, true, http.StatusBadGateway},                                                                                     // another outcome
		{target, logqlUser, true, http.StatusBadGateway},                                                                                     // the same failure: folded
		{logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=2h&dashboard=d1"), logqlUser, false, http.StatusOK},                   // another range
		{logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=1h&dashboard=d1&limit=7"), logqlUser, false, http.StatusOK},           // another limit
		{logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=1h&dashboard=d1&direction=forward"), logqlUser, false, http.StatusOK}, // another direction
		{logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=1h&dashboard=d-any"), logqlUser, false, http.StatusOK},                // another dashboard
	} {
		storeDown = read.down
		if w := poolLog(pool.LogQL, read.target, read.as); w.Code != read.code {
			t.Fatalf("%s as %s: %d %s", read.target, read.as.UserID, w.Code, w.Body)
		}
	}
	if len(f.store.rows) != 9 {
		t.Fatalf("rows %d, want 9", len(f.store.rows))
	}
	if f.store.rows[4].Result != audit.ResultFailure {
		t.Fatalf("the failure's row %+v", f.store.rows[4])
	}
	// the windows that folded reads write a row each at their end, saying how many and when; the window whose count a
	// later row said already writes none
	if len(summaries) != 3 {
		t.Fatalf("%d summaries due, want 3 (the first window, the second, the failure's)", len(summaries))
	}
	for _, s := range summaries {
		s()
	}
	if len(f.store.rows) != 11 {
		t.Fatalf("rows %d after the windows' ends, want 11", len(f.store.rows))
	}
	var sum map[string]interface{}
	_ = json.Unmarshal(f.store.rows[9].After, &sum)
	if sum["summary"] != true || sum["folded"] != float64(30) || sum["folded_first"] == nil || sum["folded_last_end"] == nil || sum["lines"] != nil || sum["logql"] != `{app="web"}` || sum["dashboard"] != "d1" {
		t.Fatalf("the second window's summary %v", sum)
	}
	if f.store.rows[10].Result != audit.ResultFailure || !strings.Contains(string(f.store.rows[10].After), `"folded":1`) {
		t.Fatalf("the failure's summary %+v %s", f.store.rows[10], f.store.rows[10].After)
	}
}

// Two reads of the same query over two different fixed hours of logs are two reads, each with its row, whatever the
// fold (the review of 12-04, M1); the same fixed hour read twice is one; and the row says the range read.
func TestTheFoldTellsFixedHoursApart(t *testing.T) {
	f, pool, _ := newPoolLogsForDashboards(t, QueryPoolOptions{LogAuditWindow: 5 * time.Minute, LogReadsPerMinute: 1000})
	day := time.Now().UTC().Add(-72 * time.Hour).Truncate(time.Hour)
	read := func(from time.Time) {
		target := logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&dashboard=d1&start="+from.Format(time.RFC3339)+"&end="+from.Add(time.Hour).Format(time.RFC3339))
		if w := poolLog(pool.LogQL, target, logqlUser); w.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", target, w.Code, w.Body)
		}
	}
	read(day)
	read(day.Add(24 * time.Hour))
	read(day)
	if len(f.store.rows) != 2 {
		t.Fatalf("three reads of two hours wrote %d rows, want 2", len(f.store.rows))
	}
	var first map[string]interface{}
	_ = json.Unmarshal(f.store.rows[0].After, &first)
	if first["start"] != day.Format(time.RFC3339) || first["end"] != day.Add(time.Hour).Format(time.RFC3339) {
		t.Fatalf("the row's range %v", first)
	}
	// the same on the logql route
	before := len(f.store.rows)
	for _, from := range []time.Time{day, day.Add(time.Hour)} {
		target := logqlTarget("/api/v1/logsearch/logql", `{app="web"}`, "&dashboard=d1&start="+from.Format(time.RFC3339)+"&end="+from.Add(time.Hour).Format(time.RFC3339))
		if w := poolLog(pool.LogQLSearch, target, logqlUser); w.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", target, w.Code, w.Body)
		}
	}
	if len(f.store.rows) != before+2 {
		t.Fatalf("logql: %d rows for two hours", len(f.store.rows)-before)
	}
}

// The windows a stopping server holds write what they folded (QueryPool.Flush), and nothing twice.
func TestAStoppingPoolWritesWhatItsWindowsFolded(t *testing.T) {
	f, pool, _ := newPoolLogsForDashboards(t, QueryPoolOptions{LogAuditWindow: 5 * time.Minute, LogReadsPerMinute: 1000})
	pool.fold.after = func(time.Duration, func()) {}
	target := logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=1h&dashboard=d1")
	for i := 0; i < 4; i++ {
		poolLog(pool.LogQL, target, logqlUser)
	}
	pool.Flush(context.Background())
	pool.Flush(context.Background())
	if len(f.store.rows) != 2 || !strings.Contains(string(f.store.rows[1].After), `"folded":3`) || !strings.Contains(string(f.store.rows[1].After), `"summary":true`) {
		t.Fatalf("rows %d, last %s", len(f.store.rows), f.store.rows[len(f.store.rows)-1].After)
	}
}

// A read held to several namespaces names them in its row's namespace, so it reads apart from a read of every
// namespace (the review of 12-04, L1).
func TestARowOfAReadHeldToNamespacesNamesThem(t *testing.T) {
	f, pool := newPoolLogs(t, QueryPoolOptions{NamespaceScope: true})
	if w := poolLog(pool.LogQL, logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=30m"), logsHeldToAppsWeb); w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	if w := poolLog(pool.LogQLSearch, logqlTarget("/api/v1/logsearch/logql", `{app="web"}`, "&since=30m"), logsHeldToAppsWeb); w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	poolLog(pool.LogQL, logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=30m"), logsOnlySecret)
	if len(f.store.rows) != 3 {
		t.Fatalf("rows %d", len(f.store.rows))
	}
	for i, want := range []string{"apps,web", "apps,web", "secret-team"} {
		if row := f.store.rows[i]; row.Namespace != want || row.TargetID != want {
			t.Errorf("row %d: namespace %q target %q, want %q", i, row.Namespace, row.TargetID, want)
		}
	}
}

// poolRowStore refuses rows while fail is set.
type poolRowStore struct {
	mu   sync.Mutex
	fail bool
	rows int
}

func (a *poolRowStore) Write(context.Context, audit.Record) (int64, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.fail {
		return 0, fmt.Errorf("audit store down")
	}
	a.rows++
	return int64(a.rows), nil
}

// A read whose row could not be written is refused (503), and the window stays shut: the next read writes its row.
func TestARowThatCouldNotBeWrittenLeavesTheWindowShut(t *testing.T) {
	f, pool, _ := newPoolLogsForDashboards(t, QueryPoolOptions{LogAuditWindow: 5 * time.Minute})
	store := &poolRowStore{fail: true}
	f.h.auditStore = store
	target := logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=1h&dashboard=d1")
	if w := poolLog(pool.LogQL, target, logqlUser); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("row refused: %d %s", w.Code, w.Body)
	}
	store.mu.Lock()
	store.fail = false
	store.mu.Unlock()
	if w := poolLog(pool.LogQL, target, logqlUser); w.Code != http.StatusOK || store.rows != 1 {
		t.Fatalf("next read: %d, rows %d", w.Code, store.rows)
	}
	if w := poolLog(pool.LogQL, target, logqlUser); w.Code != http.StatusOK || store.rows != 1 {
		t.Fatalf("folded read: %d, rows %d", w.Code, store.rows)
	}
}

// Of many reads of one key at the same moment one writes the row; past the fold's room a new key writes every read;
// a window past its end and the next is forgotten at the sweep.
func TestTheFoldUnderConcurrencyAndAtItsRoom(t *testing.T) {
	var row audit.Record
	at := time.Unix(0, 0)
	fold := newLogReadFold(time.Minute, nil)
	fold.after = func(time.Duration, func()) {}
	var wg sync.WaitGroup
	var mu sync.Mutex
	writes := 0
	for i := 0; i < 64; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if ok, _ := fold.take("k", row, at, at); ok {
				mu.Lock()
				writes++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if writes != 1 {
		t.Fatalf("%d rows for one key at one moment", writes)
	}

	clock := time.Unix(0, 0)
	fold = newLogReadFold(time.Minute, nil)
	fold.now = func() time.Time { return clock }
	for i := 0; i < logReadFoldMax; i++ {
		fold.take("k"+strconv.Itoa(i), row, at, at)
	}
	for i := 0; i < 3; i++ {
		if ok, _ := fold.take("new", row, at, at); !ok {
			t.Fatal("past the room a new key writes every read")
		}
	}
	clock = clock.Add(2 * time.Minute)
	if ok, prior := fold.take("k1", row, at, at); !ok || prior.n != 0 || len(fold.open) != 1 {
		t.Fatalf("after two windows: %v %d, %d open", ok, prior.n, len(fold.open))
	}
}

// A read of the latest lines (its end within a window of now) is the same read for each length of range, its start
// and end moving with the clock; a read of a fixed stretch is the same read only for the same start and end.
func TestTheFoldKeyOfAReadOfTheLatestLinesAndOfAFixedStretch(t *testing.T) {
	now := time.Unix(1764800000, 0)
	w := 5 * time.Minute
	live := func(end time.Time) logRead {
		return logRead{person: "p", query: "q", start: end.Add(-time.Hour), end: end, limit: 100}
	}
	if live(now).key(now, w, "200") != live(now.Add(-40*time.Second)).key(now, w, "200") {
		t.Fatal("two refreshes of a panel's last hour are two reads")
	}
	if live(now).key(now, w, "200") == live(now).key(now, w, "502") {
		t.Fatal("two outcomes are one read")
	}
	old := now.Add(-48 * time.Hour)
	if live(old).key(now, w, "200") == live(old.Add(time.Second)).key(now, w, "200") {
		t.Fatal("two fixed stretches a second apart are one read")
	}
	a, b := live(now), live(now)
	b.limit, a.forward = 7, true
	if a.key(now, w, "200") == live(now).key(now, w, "200") || b.key(now, w, "200") == live(now).key(now, w, "200") {
		t.Fatal("another limit or direction is the same read")
	}
}

// ---- signal links ----

// With signal links set the pool's log store status says the request's cluster's links; unset it is the console's.
func TestThePoolsLogStatusSaysTheClustersSignalLinks(t *testing.T) {
	f, _ := newPoolLogs(t, QueryPoolOptions{})
	t.Setenv("SIGNAL_LINKS", `{"mode":"off","clusters":{"self":"auto"},"kinds":{"logToTrace":false}}`)
	pool := NewQueryPool(f.h, QueryPoolOptionsFromEnv())
	w := poolLog(pool.LogSearchStatus, "/api/v1/logsearch/status", logqlUser)
	var status struct {
		SignalLinks struct {
			Mode       string
			LogToTrace struct {
				On     bool
				Reason string
			}
			LogToPod struct {
				On                       bool
				NamespaceLabel, PodLabel string
			}
		}
	}
	if err := json.Unmarshal(w.Body.Bytes(), &status); err != nil {
		t.Fatal(err)
	}
	l := status.SignalLinks
	if l.Mode != "auto" || l.LogToTrace.On || !strings.Contains(l.LogToTrace.Reason, "turned off") || !l.LogToPod.On || l.LogToPod.NamespaceLabel != "k8s_namespace_name" || l.LogToPod.PodLabel != "k8s_pod_name" {
		t.Fatalf("links %s", w.Body)
	}
	other := httptest.NewRecorder()
	pool.LogSearchStatus(other, logSearchRequestAs("/api/v1/logsearch/status", "beta", "", logqlUser))
	if !strings.Contains(other.Body.String(), `"signalLinks":{"mode":"off"}`) {
		t.Fatalf("a cluster left at off: %s", other.Body)
	}
	t.Setenv("SIGNAL_LINKS", "")
	if got := QueryPoolOptionsFromEnv(); got.SignalLinks.Set() {
		t.Fatal("unset is off")
	}
}

// The cardinality read (a store's heaviest names) is refused a grant held to namespaces before the store is asked:
// the store answers for the whole cluster.
func TestPrometheusTSDBStatusRefusesANamespaceGrant(t *testing.T) {
	h, _, store := newScopedPool(t, false)
	before := len(store.requests())
	w := asReader(h.PrometheusTSDBStatus, "/api/v1/prometheus/tsdb", scopedReader)
	if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "limited to namespaces") {
		t.Fatalf("a grant held to namespaces: %d %s", w.Code, w.Body)
	}
	if len(store.requests()) != before {
		t.Fatalf("the store was asked: %v", store.requests()[before:])
	}
	if w := asReader(h.PrometheusTSDBStatus, "/api/v1/prometheus/tsdb", wholeReader); w.Code == http.StatusForbidden {
		t.Fatalf("a grant on the whole cluster: %d %s", w.Code, w.Body)
	}
}

// The probe's kept answer is one metrics store's: what the default store said of a name is not said for another store
// of the cluster.
func TestTheOutOfScopeAnswerIsKeptForEachMetricsStore(t *testing.T) {
	_, pool, _ := newScopedPool(t, true)
	pool.outOfScope.put("c1\x00", "node_cpu_seconds_total", true)
	said := func(source string) []string {
		ctx := k8s.WithPromSource(cluster.WithID(context.Background(), "c1"), source)
		answer := map[string]interface{}{"results": []map[string]interface{}{}}
		pool.scoped(ctx, answer, []string{"a"}, "node_cpu_seconds_total")
		out, _ := answer["outOfScope"].([]string)
		return out
	}
	if got := said(""); len(got) != 1 {
		t.Fatalf("the default store's kept answer: %v", got)
	}
	if got := said("other"); got != nil {
		t.Fatalf("another store was given the default store's answer: %v", got)
	}
}
