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

// testdata/tempo_trace_result.json is what Tempo's recorded answer read as
// before the span collection was shared with the Jaeger reader: the bytes of a
// Tempo read are held to it.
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
