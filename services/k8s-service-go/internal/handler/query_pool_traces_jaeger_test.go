package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// One trace of Jaeger's api_v3 answer: spans of the namespaces a, b and c on this cluster, and one with no namespace.
const poolJaegerTrace = `{"result":{"resourceSpans":[
	{"resource":{"attributes":[{"key":"k8s.cluster.name","value":{"stringValue":"kubeast"}},{"key":"k8s.namespace.name","value":{"stringValue":"a"}},{"key":"service.name","value":{"stringValue":"cart"}}]},
	 "scopeSpans":[{"spans":[{"traceId":"4bf92f3577b34da6a3ce929d0e0e4736","spanId":"00f067aa0ba902b1","name":"span-in-a","startTimeUnixNano":"1760443200000000000","endTimeUnixNano":"1760443200250000000"}]}]},
	{"resource":{"attributes":[{"key":"k8s.cluster.name","value":{"stringValue":"kubeast"}},{"key":"k8s.namespace.name","value":{"stringValue":"b"}},{"key":"service.name","value":{"stringValue":"cart"}}]},
	 "scopeSpans":[{"spans":[{"traceId":"4bf92f3577b34da6a3ce929d0e0e4736","spanId":"00f067aa0ba902b2","name":"span-in-b","startTimeUnixNano":"1760443200010000000","endTimeUnixNano":"1760443200020000000"}]}]},
	{"resource":{"attributes":[{"key":"k8s.cluster.name","value":{"stringValue":"kubeast"}},{"key":"k8s.namespace.name","value":{"stringValue":"c"}},{"key":"service.name","value":{"stringValue":"cart"}}]},
	 "scopeSpans":[{"spans":[{"traceId":"4bf92f3577b34da6a3ce929d0e0e4736","spanId":"00f067aa0ba902b3","name":"span-in-c","startTimeUnixNano":"1760443200020000000","endTimeUnixNano":"1760443200030000000"}]}]},
	{"resource":{"attributes":[{"key":"k8s.cluster.name","value":{"stringValue":"kubeast"}},{"key":"service.name","value":{"stringValue":"cart"}}]},
	 "scopeSpans":[{"spans":[{"traceId":"4bf92f3577b34da6a3ce929d0e0e4736","spanId":"00f067aa0ba902b4","name":"span-in-none","startTimeUnixNano":"1760443200030000000","endTimeUnixNano":"1760443200040000000"}]}]}]}}`

func jaegerAnswers(w http.ResponseWriter, _ *http.Request) {
	_, _ = w.Write([]byte(poolJaegerTrace))
}

// With a Jaeger store a TraceQL metrics read on the pool is the store's own refusal, not Tempo's words.
func TestAPoolMetricsReadOnAJaegerStoreDoesNotSayTempo(t *testing.T) {
	f, _ := newJaegerFixture(t, jaegerAnswers)
	pool := NewQueryPool(f.h, QueryPoolOptions{NamespaceScope: true})
	w := poolTraceRead(pool.TraceMetrics, traceTarget("/api/v1/traces/metrics", `{} | rate()`)+"&since=1h", logqlUser)
	d := detailOf(t, w)
	if w.Code != http.StatusNotFound || !strings.Contains(d, "Jaeger's query API does not serve this read") || strings.Contains(d, "Tempo 3.0") {
		t.Fatalf("%d %q", w.Code, d)
	}
}

// A grant held to the namespaces a and b reads of a Jaeger store only their spans, in a search and in a trace by ID.
func TestAPoolReadsOnAJaegerStoreKeepTheGrantsNamespaces(t *testing.T) {
	t.Run("store URL", func(t *testing.T) {
		f, _ := newJaegerFixture(t, jaegerAnswers)
		jaegerGrantReads(t, f)
	})
	t.Run("store Service", func(t *testing.T) {
		f, s := newJaegerFixture(t, jaegerAnswers, "tracing/jaeger-query:16686")
		api := httptest.NewServer(http.HandlerFunc(jaegerAnswers))
		t.Cleanup(api.Close)
		s.ProxyClient = func(context.Context) (string, *http.Client, error) { return api.URL, api.Client(), nil }
		s.ProxyAllowed = func(context.Context, string, string) (bool, error) { return true, nil }
		jaegerGrantReads(t, f)
	})
}

func jaegerGrantReads(t *testing.T, f *traceFixture) {
	held := logsHeldToAppsWeb
	held.Namespaces = map[string][]string{"self": {"a", "b"}}
	pool := NewQueryPool(f.h, QueryPoolOptions{NamespaceScope: true})

	w := poolTraceRead(pool.TraceByID, "/api/v1/traces/trace?id=4bf92f3577b34da6a3ce929d0e0e4736", held)
	body := w.Body.String()
	if w.Code != http.StatusOK || !strings.Contains(body, "span-in-a") || !strings.Contains(body, "span-in-b") ||
		strings.Contains(body, "span-in-c") || strings.Contains(body, "span-in-none") {
		t.Fatalf("trace by ID: %d %s", w.Code, body)
	}

	w = poolTraceRead(pool.TraceSearch, traceTarget("/api/v1/traces/search", `{ resource.service.name = "cart" }`)+"&since=1h", held)
	body = w.Body.String()
	if w.Code != http.StatusOK || !strings.Contains(body, "4bf92f3577b34da6a3ce929d0e0e4736") ||
		!strings.Contains(body, "span-in-a") || !strings.Contains(body, "span-in-b") || strings.Contains(body, "span-in-c") || strings.Contains(body, "span-in-none") {
		t.Fatalf("search: %d %s", w.Code, body)
	}

	// a grant of d alone, which holds no span of the trace, sees nothing of it
	only := held
	only.Namespaces = map[string][]string{"self": {"d"}}
	w = poolTraceRead(pool.TraceByID, "/api/v1/traces/trace?id=4bf92f3577b34da6a3ce929d0e0e4736", only)
	if w.Code != http.StatusNotFound {
		t.Fatalf("a grant with no span in the trace: %d %s", w.Code, w.Body)
	}
}
