package traces

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
)

// testdata/jaeger157_*.json are the answers of jaegertracing/all-in-one:1.57
// to testdata/jaeger157_otlp_sent.json.

const (
	traceA = "0a1b2c3d4e5f60718293a4b5c6d7e8f1" // web-front → basket-api, both in demo/shop
	traceB = "0a1b2c3d4e5f60718293a4b5c6d7e8f2" // web-front → stock-db, which carries no k8s attribute
	traceC = "0a1b2c3d4e5f60718293a4b5c6d7e8f3" // basket-api in another cluster
)

func recorded(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile("testdata/jaeger157_" + name + ".json")
	if err != nil {
		t.Fatal(err)
	}
	return b
}

type fakeJaeger struct {
	srv      *httptest.Server
	requests []*http.Request
}

func newFakeJaeger(t *testing.T, h http.HandlerFunc) *fakeJaeger {
	f := &fakeJaeger{}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.requests = append(f.requests, r)
		h(w, r)
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func answering(body []byte) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(body) }
}

func jaegerConfig() Config {
	return Config{
		Enabled: true, Backend: BackendJaeger, ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
		Clusters:     map[string]string{"self": "demo"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxTraces: 50, Timeout: 500 * time.Millisecond, PerUserPerMinute: 20,
	}
}

func urlStore(t *testing.T, f *fakeJaeger) *Store {
	t.Helper()
	cfg := jaegerConfig()
	cfg.URL, cfg.AuthHeader = f.srv.URL+"/jaeger", "Bearer store"
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// serviceStore reads refs through f as the API server; denied Services are
// named "<namespace>/<proxy name>".
func serviceStore(t *testing.T, f *fakeJaeger, denied map[string]bool, refs ...string) *Store {
	t.Helper()
	cfg := jaegerConfig()
	cfg.AuthHeader = "Bearer store"
	for _, r := range refs {
		ref, err := logsearch.ParseService(r)
		if err != nil {
			t.Fatal(err)
		}
		cfg.JaegerServices = append(cfg.JaegerServices, ref)
	}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	s.ProxyClient = func(context.Context) (string, *http.Client, error) { return f.srv.URL, f.srv.Client(), nil }
	s.ProxyAllowed = func(_ context.Context, ns, name string) (bool, error) { return !denied[ns+"/"+name], nil }
	return s
}

var (
	self     = Scope{Cluster: "self"}
	selfShop = Scope{Cluster: "self", Namespace: "shop"}
	winStart = time.Date(2026, 12, 8, 0, 0, 0, 5, time.UTC)
	winEnd   = time.Date(2026, 12, 8, 1, 0, 0, 0, time.FixedZone("kst", 9*3600)).Add(9 * time.Hour)
)

func search(s *Store, sc Scope, query string, limit, spss int) (SearchResult, error) {
	return s.Search(context.Background(), sc, query, winStart, winEnd, limit, spss)
}

func ids(res SearchResult) []string {
	out := []string{}
	for _, t := range res.Traces {
		out = append(out, t.TraceID)
	}
	return out
}

func TestJaegerSearchRequestAndResult(t *testing.T) {
	f := newFakeJaeger(t, answering(recorded(t, "search_basket")))
	s := urlStore(t, f)
	res, err := search(s, self, `{ resource.service.name = "basket-api" && duration >= 500ms && duration < 90s }`, 7, 0)
	if err != nil {
		t.Fatal(err)
	}
	r := f.requests[0]
	want := map[string][]string{
		"query.service_name": {"basket-api"}, "query.num_traces": {"20"},
		"query.start_time_min": {"2026-12-08T00:00:00.000000005Z"}, "query.start_time_max": {"2026-12-08T01:00:00Z"},
		"query.duration_min": {"500ms"}, "query.duration_max": {"1m30s"},
	}
	if r.URL.Path != "/jaeger/api/v3/traces" || !reflect.DeepEqual(map[string][]string(r.URL.Query()), want) ||
		r.Header.Get("Authorization") != "Bearer store" || r.Header.Get("X-Scope-OrgID") != "" {
		t.Fatalf("request %s %v", r.URL.Path, r.URL.Query())
	}
	// trace C is another cluster's: only A, and of A only the matching span
	if !reflect.DeepEqual(ids(res), []string{traceA}) || res.Traces[0].Matched != 1 {
		t.Fatalf("result %+v", res)
	}
	sp := res.Traces[0].Spans[0]
	if sp.SpanID != "00a1a1a1a1a1a103" || sp.Name != "POST /items" || sp.DurationMs != 700 ||
		!reflect.DeepEqual(sp.Attributes, map[string]string{"service.name": "basket-api"}) {
		t.Fatalf("span %+v", sp)
	}
	eq := `jaeger api_v3: service_name="basket-api" duration_min=500ms duration_max=1m30s; kept spans with duration<1m30s; spans not shown to be in the searched scope are not listed and not counted; read the store URL`
	if res.EffectiveQuery != eq {
		t.Fatalf("effective %s", res.EffectiveQuery)
	}

	// the answer says how many traces were asked for, the cap where the caller asked for more
	capped, err := search(s, self, `{ resource.service.name = "basket-api" }`, 100000, 0)
	if err != nil || res.Limit != 7 || capped.Limit != s.cfg.MaxTraces {
		t.Fatalf("limits %d %d (%v)", res.Limit, capped.Limit, err)
	}
	f.requests = f.requests[:1]

	// the limit is not the store's: the scope drops traces after it
	if _, err := search(s, self, `{ resource.service.name = "basket-api" && name = "POST /items" }`, 7, 0); err != nil {
		t.Fatal(err)
	}
	q := f.requests[1].URL.Query()
	if q.Get("query.num_traces") != "20" || q.Get("query.operation_name") != "POST /items" {
		t.Fatalf("query %v", q)
	}
}

func TestJaegerSearchFiltersOrdersAndCuts(t *testing.T) {
	f := newFakeJaeger(t, answering(recorded(t, "search_basket")))
	s := urlStore(t, f)
	for query, want := range map[string]int{
		`{ resource.service.name = "basket-api" && duration > 700ms }`:                           0,
		`{ resource.service.name = "basket-api" && duration >= 700ms }`:                          1,
		`{ resource.service.name = "basket-api" && status = error }`:                             1,
		`{ resource.service.name = "basket-api" && span.http.status_code = 500 }`:                1,
		`{ resource.service.name = "basket-api" && span.http.status_code = 501 }`:                0,
		`{ resource.service.name = "basket-api" && resource.k8s.cluster.name = "other-demo" }`:   0,
		`{ resource.service.name = "web-front" && name = "call basket" && status = error }`:      0,
		`{ resource.service.name = "web-front" && name = "GET /basket" && duration > 100ms }`:    1,
		`{ resource.service.name = "web-front" && span.http.route = "/basket" && status=error }`: 1,
	} {
		res, err := search(s, self, query, 20, 3)
		if err != nil || len(res.Traces) != want {
			t.Errorf("%s: %+v %v", query, res.Traces, err)
		}
	}
	res, _ := search(s, self, `{ resource.service.name = "basket-api" && span.http.status_code = 500 }`, 20, 3)
	if !reflect.DeepEqual(res.Traces[0].Spans[0].Attributes, map[string]string{"service.name": "basket-api", "http.status_code": "500"}) {
		t.Errorf("attributes %v", res.Traces[0].Spans[0].Attributes)
	}

	// the error=true span Jaeger recorded, read by path since it has no cluster attribute
	s = serviceStore(t, newFakeJaeger(t, answering(recorded(t, "search_stock"))), nil, "a/jaeger:16686")
	res, err := search(s, self, `{ resource.service.name = "stock-db" && status = error }`, 20, 3)
	if err != nil || !reflect.DeepEqual(ids(res), []string{traceB}) {
		t.Fatalf("a span without the cluster attribute, read by path: %+v %v", res, err)
	}
	// newest first, the caller's limit, the first spss spans by start
	two := []byte(`{"result":{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"a"}},{"key":"k8s.cluster.name","value":{"stringValue":"demo"}}]},"scopeSpans":[{"spans":[
		{"traceId":"` + traceA + `","spanId":"0000000000000002","startTimeUnixNano":"2000","endTimeUnixNano":"3000"},
		{"traceId":"` + traceA + `","spanId":"0000000000000001","startTimeUnixNano":"1000","endTimeUnixNano":"3000"},
		{"traceId":"` + traceB + `","spanId":"0000000000000003","startTimeUnixNano":"5000","endTimeUnixNano":"6000"}]}]}]}}`)
	s = urlStore(t, newFakeJaeger(t, answering(two)))
	res, _ = search(s, self, `{ resource.service.name = "a" }`, 20, 1)
	if !reflect.DeepEqual(ids(res), []string{traceB, traceA}) || res.Traces[1].Matched != 2 ||
		len(res.Traces[1].Spans) != 1 || res.Traces[1].Spans[0].SpanID != "0000000000000001" {
		t.Fatalf("order and spss: %+v", res)
	}
	if res, _ = search(s, self, `{ resource.service.name = "a" }`, 1, 3); !reflect.DeepEqual(ids(res), []string{traceB}) {
		t.Fatalf("limit: %+v", res)
	}
}

func TestJaegerCompareReadsThroughSearch(t *testing.T) {
	s := urlStore(t, newFakeJaeger(t, answering(recorded(t, "search_basket"))))
	res, err := s.Compare(context.Background(), self, `{ resource.service.name = "basket-api" }`, winStart, winEnd, 20, 3)
	if err != nil || res.Traces != 1 || res.MaxMs != 700 {
		t.Fatalf("%+v %v", res, err)
	}
}

// The same spans read from Jaeger and from Tempo give the same TraceResult.
func TestJaegerTraceIsTheShapeOfTemposAnswer(t *testing.T) {
	f := newFakeJaeger(t, answering(recorded(t, "trace")))
	res, err := urlStore(t, f).Trace(context.Background(), self, traceA, winStart, winEnd)
	if err != nil {
		t.Fatal(err)
	}
	if r := f.requests[0]; r.URL.Path != "/jaeger/api/v3/traces/"+traceA || r.URL.RawQuery != "" {
		t.Fatalf("request %s", r.URL)
	}
	got, _ := json.MarshalIndent(res, "", "  ")
	want, err := os.ReadFile("testdata/tempo_trace_result.json")
	if err != nil {
		t.Fatal(err)
	}
	if string(got)+"\n" != string(want) {
		t.Fatalf("got:\n%s", got)
	}
}

// OTLP JSON may write IDs as base64 and enums as names.
func TestJaegerReadsBase64IDsAndEnumNames(t *testing.T) {
	body := `{"result":{"resourceSpans":[{"resource":{"attributes":[{"key":"k8s.cluster.name","value":{"stringValue":"demo"}}]},"scopeSpans":[{"spans":[
		{"traceId":"ChssPU5fYHGCk6S1xtfo8Q==","spanId":"AKGhoaGhoQE=","kind":"SPAN_KIND_SERVER","status":{"code":"STATUS_CODE_ERROR"},"startTimeUnixNano":"1","endTimeUnixNano":"2"}]}]}]}}`
	res, err := urlStore(t, newFakeJaeger(t, answering([]byte(body)))).Trace(context.Background(), self, traceA, time.Time{}, time.Time{})
	if err != nil || res.Spans[0].SpanID != "00a1a1a1a1a1a101" || res.Spans[0].Kind != "SERVER" || res.Spans[0].Status != "ERROR" {
		t.Fatalf("%+v %v", res, err)
	}
}

func TestJaegerScope(t *testing.T) {
	ctx := context.Background()
	f := newFakeJaeger(t, answering(recorded(t, "search_stock")))
	// URL: no cluster attribute is hidden, another value is hidden
	res, err := urlStore(t, f).Trace(ctx, self, traceB, time.Time{}, time.Time{})
	if err != nil || res.Total != 2 || res.Hidden != 1 || res.Spans[0].Service != "web-front" {
		t.Fatalf("url: %+v %v", res, err)
	}
	other := newFakeJaeger(t, answering(recorded(t, "search_basket")))
	for name, s := range map[string]*Store{"url": urlStore(t, other), "service": serviceStore(t, other, nil, "a/jaeger:16686")} {
		res, err := s.Trace(ctx, self, traceC, time.Time{}, time.Time{})
		if err != nil || res.Hidden != 1 {
			t.Fatalf("%s, another cluster's span: %+v %v", name, res, err)
		}
	}
	// Service path: a missing cluster attribute is shown
	byPath := serviceStore(t, f, nil, "a/jaeger:16686")
	res, err = byPath.Trace(ctx, self, traceB, time.Time{}, time.Time{})
	if err != nil || res.Hidden != 0 || len(res.Spans) != 2 {
		t.Fatalf("service: %+v %v", res, err)
	}
	// a namespace-limited read needs the namespace attribute on both paths
	for name, s := range map[string]*Store{"url": urlStore(t, f), "service": byPath} {
		res, err := s.Trace(ctx, selfShop, traceB, time.Time{}, time.Time{})
		if err != nil || res.Hidden != 1 || len(res.Spans) != 1 {
			t.Fatalf("%s: %+v %v", name, res, err)
		}
		found, err := search(s, selfShop, `{ resource.service.name = "stock-db" }`, 20, 3)
		if err != nil || len(found.Traces) != 0 {
			t.Fatalf("%s search: %+v %v", name, found, err)
		}
		if _, err := s.Trace(ctx, Scope{Cluster: "self", Namespace: "elsewhere"}, traceB, time.Time{}, time.Time{}); !errors.Is(err, ErrNotFound) {
			t.Fatalf("%s: %v", name, err)
		}
		before := len(f.requests)
		_, err = s.Tags(ctx, selfShop, "", "service.name", winStart, winEnd)
		if !errors.Is(err, ErrNotServed) || !strings.Contains(err.Error(), "carry no namespace") || len(f.requests) != before {
			t.Fatalf("%s tags: %v", name, err)
		}
	}
	if _, err := search(byPath, Scope{Cluster: "unlisted"}, `{ resource.service.name = "a" }`, 1, 1); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("unlisted: %v", err)
	}
}

// With one name for both attributes the namespace is never excused.
func TestJaegerOneNameForClusterAndNamespaceExcusesNothing(t *testing.T) {
	if a := pathAttribute(true, "x", "x"); a != "" {
		t.Fatal(a)
	}
	if inScope(map[string]string{}, map[string][]string{"ns": {"shop"}}, pathAttribute(true, "cluster", "ns")) {
		t.Fatal("a missing namespace attribute was shown")
	}
}

func TestJaegerTagsAndMetrics(t *testing.T) {
	ctx := context.Background()
	f := newFakeJaeger(t, answering(recorded(t, "services")))
	s := serviceStore(t, f, nil, "a/jaeger:16686")
	for _, tag := range []string{"service.name", "resource.service.name"} {
		res, err := s.Tags(ctx, self, "", tag, winStart, winEnd)
		if err != nil || !reflect.DeepEqual(res.Values, []string{"basket-api", "stock-db", "web-front"}) || res.Tag != tag {
			t.Fatalf("%+v %v", res, err)
		}
	}
	if f.requests[0].URL.Path != "/api/v1/namespaces/a/services/jaeger:16686/proxy/api/v3/services" {
		t.Fatalf("path %s", f.requests[0].URL.Path)
	}
	n := len(f.requests)
	res, err := s.Tags(ctx, selfShop, "", "", winStart, winEnd)
	if err != nil || !reflect.DeepEqual(res.Scopes, map[string][]string{"resource": {"service.name"}, "intrinsic": {"duration", "name", "status"}}) {
		t.Fatalf("%+v %v", res, err)
	}
	if _, err := s.Tags(ctx, self, "", "http.route", winStart, winEnd); !errors.Is(err, ErrNotServed) || !strings.Contains(err.Error(), "values of http.route are not served") {
		t.Fatalf("%v", err)
	}
	if _, err := s.Metrics(ctx, self, `{} | rate()`, winStart, winEnd, 0); !errors.Is(err, ErrNotServed) {
		t.Fatalf("%v", err)
	}
	if len(f.requests) != n {
		t.Fatal("a read that is not served reached the store")
	}
}

// A store at a URL may hold another cluster's services, with one cluster too: the list cannot
// carry the scope, so it is not served; by Service each cluster has its own store.
func TestJaegerServiceListAtAURLIsNotServed(t *testing.T) {
	f := newFakeJaeger(t, answering(recorded(t, "services")))
	cfg := jaegerConfig()
	cfg.URL = f.srv.URL
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	cfg.Clusters = map[string]string{"self": "demo", "other": "other-demo"}
	several, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	for name, st := range map[string]*Store{"one cluster": s, "several": several} {
		for _, c := range []string{"self"} {
			_, err := st.Tags(context.Background(), Scope{Cluster: c}, "", "service.name", winStart, winEnd)
			if !errors.Is(err, ErrNotServed) || !strings.Contains(err.Error(), "another cluster's") || len(f.requests) != 0 {
				t.Fatalf("%s %s: %v, %d requests", name, c, err, len(f.requests))
			}
		}
	}
	s = several
	// the names a filter may use are no cluster's, and a search still keeps to the cluster
	if res, err := s.Tags(context.Background(), self, "", "", winStart, winEnd); err != nil || len(res.Scopes) != 2 {
		t.Fatalf("%+v %v", res, err)
	}
	if res, err := search(s, self, `{ resource.service.name = "basket-api" }`, 20, 3); err != nil || len(res.Traces) != 0 {
		// the recorded answer is the services list, which holds no spans
		t.Fatalf("%+v %v", res, err)
	}
	// by Service the list stays
	cfg.URL = ""
	cfg.JaegerServices = serviceStore(t, f, nil, "a/jaeger:16686").cfg.JaegerServices
	by, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	by.ProxyClient = func(context.Context) (string, *http.Client, error) { return f.srv.URL, f.srv.Client(), nil }
	by.ProxyAllowed = func(context.Context, string, string) (bool, error) { return true, nil }
	if res, err := by.Tags(context.Background(), self, "", "service.name", winStart, winEnd); err != nil || len(res.Values) != 3 {
		t.Fatalf("%+v %v", res, err)
	}
}

func TestJaegerResultsLeaveOutItsConversionMarker(t *testing.T) {
	f := newFakeJaeger(t, answering(recorded(t, "search_basket")))
	s := urlStore(t, f)
	if !strings.Contains(string(recorded(t, "search_basket")), "internal.span.format") {
		t.Fatal("the recording has no marker")
	}
	res, err := s.Trace(context.Background(), self, traceA, time.Time{}, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	for _, sp := range res.Spans {
		if _, ok := sp.Attributes["internal.span.format"]; ok {
			t.Fatalf("%+v", sp)
		}
	}
	if res.Spans[0].Attributes["http.status_code"] == "" && res.Spans[1].Attributes["http.status_code"] == "" {
		t.Fatalf("the span's own attributes went too: %+v", res.Spans)
	}
	// a condition on it matches nothing
	found, err := search(s, self, `{ resource.service.name = "basket-api" && span.internal.span.format = "otlp" }`, 20, 3)
	if err != nil || len(found.Traces) != 0 {
		t.Fatalf("%+v %v", found, err)
	}
}

func TestJaegerServicePath(t *testing.T) {
	ctx := context.Background()
	q := `{ resource.service.name = "basket-api" }`
	body := recorded(t, "search_basket")

	f := newFakeJaeger(t, answering(body))
	s := serviceStore(t, f, nil, "obs/jaeger-query:16686/base")
	res, err := search(s, self, q, 20, 3)
	if err != nil || len(res.Traces) != 1 {
		t.Fatalf("%+v %v", res, err)
	}
	r := f.requests[0]
	if r.URL.Path != "/api/v1/namespaces/obs/services/jaeger-query:16686/proxy/base/api/v3/traces" || r.Header.Get("Authorization") != "" {
		t.Fatalf("request %s %q", r.URL.Path, r.Header.Get("Authorization"))
	}
	if !strings.HasSuffix(res.EffectiveQuery, "; read obs/jaeger-query") {
		t.Fatalf("effective %s", res.EffectiveQuery)
	}

	// not allowed: nothing is sent
	f = newFakeJaeger(t, answering(body))
	s = serviceStore(t, f, map[string]bool{"a/jaeger:16686": true, "b/jaeger:16686": true}, "a/jaeger:16686", "b/jaeger:16686")
	if _, err := search(s, self, q, 20, 3); !errors.Is(err, ErrServiceRefused) || len(f.requests) != 0 {
		t.Fatalf("%v, %d requests", err, len(f.requests))
	}
	// one of two allowed: that one only, and the other is said
	s = serviceStore(t, f, map[string]bool{"a/jaeger:16686": true}, "a/jaeger:16686", "b/jaeger:16686")
	res, err = search(s, self, q, 20, 3)
	if err != nil || len(f.requests) != 1 || !strings.Contains(f.requests[0].URL.Path, "/namespaces/b/") ||
		!strings.HasSuffix(res.EffectiveQuery, "; read b/jaeger; skipped a/jaeger: not allowed") {
		t.Fatalf("%v %s", err, res.EffectiveQuery)
	}
	// two Services holding the same spans count them once
	s = serviceStore(t, newFakeJaeger(t, answering(body)), nil, "a/jaeger:16686", "b/jaeger:16686")
	res, err = search(s, self, q, 20, 3)
	if err != nil || res.Traces[0].Matched != 1 {
		t.Fatalf("%+v %v", res, err)
	}

	status := func(code int, body string) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(code)
			_, _ = w.Write([]byte(body))
		}
	}
	apiStatus := func(code int) http.HandlerFunc {
		return status(code, `{"kind":"Status","apiVersion":"v1","message":"services \"jaeger\" not found"}`)
	}
	// the API server's 404 skips the Service
	f = newFakeJaeger(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "/namespaces/a/") {
			apiStatus(404)(w, r)
			return
		}
		_, _ = w.Write(body)
	})
	res, err = search(serviceStore(t, f, nil, "a/jaeger:16686", "b/jaeger:16686"), self, q, 20, 3)
	if err != nil || len(res.Traces) != 1 || len(f.requests) != 2 {
		t.Fatalf("%+v %v", res, err)
	}
	// every one skipped
	s = serviceStore(t, newFakeJaeger(t, apiStatus(404)), nil, "a/jaeger:16686")
	for _, read := range []func() error{
		func() error { _, err := search(s, self, q, 20, 3); return err },
		func() error { _, err := s.Trace(ctx, self, traceA, time.Time{}, time.Time{}); return err },
	} {
		if err := read(); !errors.Is(err, ErrNotServed) || !strings.Contains(err.Error(), "no listed Jaeger Service answered") {
			t.Fatalf("%v", err)
		}
	}
	// the API server's 403
	if _, err := search(serviceStore(t, newFakeJaeger(t, apiStatus(403)), nil, "a/jaeger:16686"), self, q, 20, 3); !errors.Is(err, ErrServiceRefused) {
		t.Fatalf("%v", err)
	}
	// the store's own 401 and 403 are the store's, not a sign-out or a refusal
	for _, code := range []int{401, 403} {
		_, err := search(serviceStore(t, newFakeJaeger(t, status(code, "no")), nil, "a/jaeger:16686"), self, q, 20, 3)
		var se *StoreError
		if !errors.As(err, &se) || se.Status != code || errors.Is(err, ErrServiceRefused) {
			t.Fatalf("%d: %v", code, err)
		}
	}
	// the store's own 404 on a trace is a trace it does not hold
	s = serviceStore(t, newFakeJaeger(t, status(404, `{"error":{"httpCode":404,"message":"trace not found"}}`)), nil, "a/jaeger:16686")
	if _, err := s.Trace(ctx, self, traceA, time.Time{}, time.Time{}); err != ErrNotFound {
		t.Fatalf("%v", err)
	}
	// a redirect out of the Service's proxy path is not followed
	for _, location := range []string{"/api/v1/namespaces/a/secrets", "http://elsewhere.invalid/x"} {
		f = newFakeJaeger(t, func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, location, http.StatusFound) })
		_, err := search(serviceStore(t, f, nil, "a/jaeger:16686"), self, q, 20, 3)
		if err == nil || !strings.Contains(err.Error(), "redirect not followed") || strings.Contains(err.Error(), "elsewhere") || len(f.requests) != 1 {
			t.Fatalf("%s: %v, %d requests", location, err, len(f.requests))
		}
	}
	// not wired
	s = serviceStore(t, f, nil, "a/jaeger:16686")
	s.ProxyAllowed = nil
	if _, err := search(s, self, q, 20, 3); err == nil {
		t.Fatal("read without an access check")
	}
}

// oneTrace is a basket-api span of one trace in one cluster; a larger i is newer.
func oneTrace(i int, cluster string) string {
	return fmt.Sprintf(`{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"basket-api"}},{"key":"k8s.cluster.name","value":{"stringValue":%q}},{"key":"k8s.namespace.name","value":{"stringValue":"shop"}}]},"scopeSpans":[{"spans":[{"traceId":"%032x","spanId":"%016x","name":"POST /items","kind":2,"startTimeUnixNano":"%d","endTimeUnixNano":"%d","status":{}}]}]}`,
		cluster, i, i, 1000+i, 2000+i)
}

// The store cuts to num_traces before the scope is applied here, so the limit is not the caller's:
// newer traces of another cluster would push the caller's out.
func TestJaegerAsksAsManyTracesAsItMayWhateverTheLimit(t *testing.T) {
	var asked []string
	// newest first: others', then the caller's
	list := []string{oneTrace(9, "other-demo"), oneTrace(8, "other-demo"), oneTrace(7, "other-demo"), oneTrace(1, "demo")}
	f := newFakeJaeger(t, func(w http.ResponseWriter, r *http.Request) {
		n, _ := strconv.Atoi(r.URL.Query().Get("query.num_traces"))
		asked = append(asked, r.URL.Query().Get("query.num_traces"))
		_, _ = w.Write([]byte(`{"result":{"resourceSpans":[` + strings.Join(list[:min(n, len(list))], ",") + `]}}`))
	})
	s := urlStore(t, f)
	res, err := search(s, self, `{ resource.service.name = "basket-api" }`, 1, 3)
	if err != nil || len(res.Traces) != 1 || asked[0] != "20" || strings.Contains(res.EffectiveQuery, "limit of") {
		t.Fatalf("asked %v: %+v %v", asked, res, err)
	}

	// the store's cap reached: said, whatever the scope kept
	list = nil
	for i := 100; i > 80; i-- {
		list = append(list, oneTrace(i, "other-demo"))
	}
	res, err = search(s, self, `{ resource.service.name = "basket-api" }`, 20, 3)
	if err != nil || len(res.Traces) != 0 || !strings.Contains(res.EffectiveQuery, "limit of 20 traces was reached") || !strings.Contains(res.EffectiveQuery, "maybe newer") {
		t.Fatalf("%+v %v", res, err)
	}
}

// Each Service had its own Timeout: five of them took five times it.
func TestJaegerServicePathHasOneDeadline(t *testing.T) {
	f := newFakeJaeger(t, func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-time.After(400 * time.Millisecond): // under the 500 ms Timeout
		}
		_, _ = w.Write([]byte(`{"result":{"resourceSpans":[]}}`))
	})
	s := serviceStore(t, f, nil, "a/j:1", "b/j:1", "c/j:1", "d/j:1", "e/j:1")
	began := time.Now()
	_, err := search(s, self, `{ resource.service.name = "basket-api" }`, 20, 3)
	if !errors.Is(err, ErrTimeout) || time.Since(began) > 1200*time.Millisecond {
		t.Fatalf("%v after %s", err, time.Since(began))
	}
}

// 8 MiB is the total over the Services, not each.
func TestJaegerServicePathSizeIsATotal(t *testing.T) {
	pad := `{"result":{"resourceSpans":[]},"pad":"` + strings.Repeat("x", 3<<20) + `"}`
	f := newFakeJaeger(t, answering([]byte(pad)))
	q := `{ resource.service.name = "basket-api" }`
	if _, err := search(serviceStore(t, f, nil, "a/j:1", "b/j:1"), self, q, 20, 3); err != nil {
		t.Fatalf("two of 3 MiB: %v", err)
	}
	if _, err := search(serviceStore(t, f, nil, "a/j:1", "b/j:1", "c/j:1"), self, q, 20, 3); !errors.Is(err, errJaegerTooLarge) {
		t.Fatalf("three of 3 MiB: %v", err)
	}
}

func TestJaegerStoreErrors(t *testing.T) {
	q := `{ resource.service.name = "a" }`
	big := []byte(`{"result":{"resourceSpans":[]},"pad":"` + strings.Repeat("x", jaegerMaxBody) + `"}`)
	slow := func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-time.After(2 * time.Second):
		}
	}
	for name, mk := range map[string]func(h http.HandlerFunc) *Store{
		"url": func(h http.HandlerFunc) *Store { return urlStore(t, newFakeJaeger(t, h)) },
		"service": func(h http.HandlerFunc) *Store {
			return serviceStore(t, newFakeJaeger(t, h), nil, "a/jaeger:16686")
		},
	} {
		if _, err := search(mk(answering(big)), self, q, 20, 3); !errors.Is(err, errJaegerTooLarge) {
			t.Errorf("%s big: %v", name, err)
		}
		if _, err := mk(answering(big)).Trace(context.Background(), self, traceA, time.Time{}, time.Time{}); !errors.Is(err, errJaegerTooLarge) {
			t.Errorf("%s big trace: %v", name, err)
		}
		if _, err := search(mk(slow), self, q, 20, 3); !errors.Is(err, ErrTimeout) {
			t.Errorf("%s slow: %v", name, err)
		}
		if res, err := search(mk(answering([]byte(`{"result":{"resourceSpans":[]}}`))), self, q, 20, 3); err != nil || res.Traces == nil || len(res.Traces) != 0 {
			t.Errorf("%s none: %+v %v", name, res, err)
		}
	}
}
