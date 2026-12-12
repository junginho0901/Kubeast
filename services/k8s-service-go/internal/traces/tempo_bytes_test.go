package traces

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"
)

// tempoTraceOf reads one trace body through a Tempo store.
func tempoTraceOf(t *testing.T, body string) TraceResult {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(body)) }))
	defer srv.Close()
	s, err := New(Config{
		Enabled: true, URL: srv.URL, ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
		Clusters:     map[string]string{"self": "demo"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxTraces: 20, Timeout: time.Second, PerUserPerMinute: 5,
	})
	if err != nil {
		t.Fatal(err)
	}
	res, err := s.Trace(context.Background(), Scope{Cluster: "self"}, "0a1b2c3d4e5f60718293a4b5c6d7e8f1", time.Time{}, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

const tempoSpanHead = `{"trace":{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"web"}},{"key":"k8s.cluster.name","value":{"stringValue":"demo"}}]},"scopeSpans":[{"spans":[`

// Only the Jaeger reader leaves out internal.span.format; a Tempo trace keeps every attribute. The
// body is made by hand in Tempo's shape from the Jaeger recording, not recorded from Tempo.
func TestTempoKeepsInternalSpanFormat(t *testing.T) {
	res := tempoTraceOf(t, tempoSpanHead+`{"spanId":"AKGhoaGhoQE=","name":"a","kind":"SPAN_KIND_SERVER","startTimeUnixNano":"1796690400000000000","endTimeUnixNano":"1796690400900000000","attributes":[{"key":"internal.span.format","value":{"stringValue":"otlp"}}],"status":{}}]}]}]}}`)
	if len(res.Spans) != 1 || res.Spans[0].Attributes["internal.span.format"] != "otlp" {
		t.Fatalf("%+v", res.Spans)
	}
}

// A number is read as its enum name, as Jaeger writes them.
func TestTempoReadsNumericEnums(t *testing.T) {
	res := tempoTraceOf(t, tempoSpanHead+`{"spanId":"AKGhoaGhoQE=","name":"a","kind":3,"startTimeUnixNano":"1796690400000000000","endTimeUnixNano":"1796690400900000000","status":{"code":2}}]}]}]}}`)
	if len(res.Spans) != 1 || res.Spans[0].Kind != "CLIENT" || res.Spans[0].Status != "ERROR" {
		t.Fatalf("%+v", res.Spans)
	}
}

// testdata/tempo_trace_result.json is what testdata/tempo_trace.json, a body made by hand
// in Tempo's shape (not recorded from Tempo), read as before the span collection was
// shared with the Jaeger reader: the bytes of a Tempo read are held to it.
func TestTempoTraceResultBytes(t *testing.T) {
	body, err := os.ReadFile("testdata/tempo_trace.json")
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(body) }))
	defer srv.Close()
	s, err := New(Config{
		Enabled: true, URL: srv.URL, ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
		Clusters:     map[string]string{"self": "demo"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxTraces: 20, Timeout: time.Second, PerUserPerMinute: 5,
	})
	if err != nil {
		t.Fatal(err)
	}
	res, err := s.Trace(context.Background(), Scope{Cluster: "self"}, "0a1b2c3d4e5f60718293a4b5c6d7e8f1", time.Time{}, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	got, _ := json.MarshalIndent(res, "", "  ")
	got = append(got, '\n')
	if os.Getenv("UPDATE_TEMPO_GOLDEN") != "" {
		if err := os.WriteFile("testdata/tempo_trace_result.json", got, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile("testdata/tempo_trace_result.json")
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(want) {
		t.Fatalf("bytes differ:\n%s", got)
	}
}
