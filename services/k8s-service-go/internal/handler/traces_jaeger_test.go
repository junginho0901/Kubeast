package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/anomaly"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
)

func TestAnomalyTraceChecksSayAJaegerStoreDoesNotProvideThem(t *testing.T) {
	f, _ := newJaegerFixture(t, func(http.ResponseWriter, *http.Request) {})
	f.h.cfg = config.Config{AnomalyRankEnabled: true}
	f.h.anomalySrc = &fakeAnomalies{}
	f.h.anomalyNow = func() time.Time { return anomalyNow }
	w := httptest.NewRecorder()
	f.h.GetNamespaceAnomalies(w, logSearchRequestAs("/api/v1/namespaces/shop/anomalies", "self", "shop", podReader))
	var res anomaly.Result
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil || w.Code != http.StatusOK {
		t.Fatalf("%d %v %s", w.Code, err, w.Body)
	}
	for _, check := range anomaly.TraceChecks {
		found := false
		for _, n := range res.NotRun {
			if n.Check == check {
				found = true
				if n.Reason != "this trace store (Jaeger) does not provide the trace checks" || strings.Contains(n.Reason, "Tempo") {
					t.Errorf("%s: %q", check, n.Reason)
				}
			}
		}
		if !found {
			t.Errorf("%s was not listed as not run", check)
		}
	}
	if len(f.requests) != 0 {
		t.Fatalf("the store was asked %d times", len(f.requests))
	}
}

// newJaegerFixture is newTraceFixture over a Jaeger store: at a URL, or with
// refs through an API server as the person.
func newJaegerFixture(t *testing.T, store http.HandlerFunc, refs ...string) (*traceFixture, *traces.Store) {
	t.Helper()
	f := &traceFixture{store: &memAudit{}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.requests = append(f.requests, r)
		store(w, r)
	}))
	t.Cleanup(srv.Close)
	cfg := traces.Config{
		Enabled: true, Backend: traces.BackendJaeger,
		ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
		Clusters:     map[string]string{"self": "kubeast"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxTraces: 20, Timeout: 500 * time.Millisecond, PerUserPerMinute: 20,
	}
	if len(refs) == 0 {
		cfg.URL = srv.URL
	}
	for _, r := range refs {
		ref, err := logsearch.ParseService(r)
		if err != nil {
			t.Fatal(err)
		}
		cfg.JaegerServices = append(cfg.JaegerServices, ref)
	}
	s, err := traces.New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	f.h = &Handler{auditStore: f.store}
	f.h.SetTraceStore(s)
	f.h.logSearchCanI = func(context.Context, string) (bool, error) { return true, nil }
	return f, s
}

func detailOf(t *testing.T, w *httptest.ResponseRecorder) string {
	t.Helper()
	var body struct {
		Detail string `json:"detail"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("%v: %s", err, w.Body)
	}
	return body.Detail
}

func TestJaegerTraceHandlers(t *testing.T) {
	empty := func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"result":{"resourceSpans":[]}}`))
	}
	f, _ := newJaegerFixture(t, empty)

	w := f.serve(f.h.TraceMetricsAll, logSearchRequestAs(traceTarget("/api/v1/traces/metrics", `{} | rate()`), "self", "", podReader))
	if d := detailOf(t, w); w.Code != http.StatusNotFound || d != "this not served by this trace store (Jaeger's query API does not serve this read)" || len(f.requests) != 0 {
		t.Fatalf("metrics %d %q", w.Code, d)
	}

	w = f.serve(f.h.TraceSearchAll, logSearchRequestAs(traceTarget("/api/v1/traces/search", `{ status = error || name = "x" }`), "self", "", podReader))
	if d := detailOf(t, w); w.Code != http.StatusBadRequest || !strings.HasPrefix(d, "this trace store is Jaeger: write one filter") || len(f.requests) != 0 {
		t.Fatalf("filter %d %q", w.Code, d)
	}

	w = f.serve(f.h.TraceSearchAll, logSearchRequestAs(traceTarget("/api/v1/traces/search", `{ resource.service.name = "cart" }`), "self", "", podReader))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"traces":[]`) {
		t.Fatalf("search %d %s", w.Code, w.Body)
	}
	if row, after := f.lastRow(t); row.Action != "k8s.traces.query" || after["effective"] != `jaeger api_v3: service_name="cart"; spans not shown to be in the searched scope are not listed and not counted; read the store URL` {
		t.Fatalf("audit %+v %v", row, after)
	}

	w = f.serve(f.h.TraceTagsAll, logSearchRequestAs("/api/v1/traces/tags?tag=http.route", "self", "", podReader))
	if d := detailOf(t, w); w.Code != http.StatusNotFound || d != "values of http.route are not served by Jaeger's query API: not served by this trace store" {
		t.Fatalf("tags %d %q", w.Code, d)
	}
}

// Jaeger's attribute list is a fixed one: the answer says so only to a caller that asks (?fixed=1), so no other answer
// changes.
func TestJaegerAttributeListSaysItIsFixedOnlyWhenAsked(t *testing.T) {
	f, _ := newJaegerFixture(t, func(http.ResponseWriter, *http.Request) {})
	w := f.serve(f.h.TraceTagsAll, logSearchRequestAs("/api/v1/traces/tags", "self", "", podReader))
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), "fixed_list") {
		t.Fatalf("asked nothing: %d %s", w.Code, w.Body)
	}
	w = f.serve(f.h.TraceTagsAll, logSearchRequestAs("/api/v1/traces/tags?fixed=1", "self", "", podReader))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"fixed_list":true`) {
		t.Fatalf("asked: %d %s", w.Code, w.Body)
	}
}

func TestJaegerServiceRefusedIs403(t *testing.T) {
	f, s := newJaegerFixture(t, func(http.ResponseWriter, *http.Request) {}, "obs/jaeger:16686")
	s.ProxyClient = func(context.Context) (string, *http.Client, error) {
		return "http://unused.invalid", http.DefaultClient, nil
	}
	s.ProxyAllowed = func(context.Context, string, string) (bool, error) { return false, nil }
	w := f.serve(f.h.TraceSearchAll, logSearchRequestAs(traceTarget("/api/v1/traces/search", `{ resource.service.name = "cart" }`), "self", "", podReader))
	if d := detailOf(t, w); w.Code != http.StatusForbidden || d != "you may not read this trace store Service" || len(f.requests) != 0 {
		t.Fatalf("%d %q", w.Code, d)
	}
	w = f.serve(f.h.TraceTagsAll, logSearchRequestAs("/api/v1/traces/tags?tag=service.name", "self", "", podReader))
	if w.Code != http.StatusForbidden {
		t.Fatalf("tags %d %s", w.Code, w.Body)
	}
}

func TestTempoNotServedWordsAreAsBefore(t *testing.T) {
	f := newTraceFixture(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNotFound) })
	w := f.serve(f.h.TraceSearchAll, logSearchRequestAs(traceTarget("/api/v1/traces/search", `{}`), "self", "", podReader))
	if d := detailOf(t, w); d != "this not served by this trace store (Tempo's HTTP API at the configured URL?)" {
		t.Fatalf("%q", d)
	}
	w = f.serve(f.h.TraceTagsAll, logSearchRequestAs("/api/v1/traces/tags", "self", "", podReader))
	if d := detailOf(t, w); d != "attribute lists not served by this trace store" {
		t.Fatalf("%q", d)
	}
}

func TestTraceStoreFeatureNamesTheBackendOnlyForJaeger(t *testing.T) {
	asJSON := func(h *Handler) string {
		b, _ := json.Marshal(h.traceStoreFeature(context.Background()))
		return string(b)
	}
	tempo := newTraceFixture(t, func(http.ResponseWriter, *http.Request) {})
	if got := asJSON(tempo.h); got != `{"clusters":["self"],"enabled":true}` {
		t.Fatal(got)
	}
	j, _ := newJaegerFixture(t, func(http.ResponseWriter, *http.Request) {})
	if got := asJSON(j.h); got != `{"backend":"jaeger","clusters":["self"],"enabled":true}` {
		t.Fatal(got)
	}
	if got := asJSON(&Handler{}); got != `{"clusters":[],"enabled":false}` {
		t.Fatal(got)
	}
}
