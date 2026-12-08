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
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// ownStoreFixture is an install with a Tempo for cluster self and, for jg and vt, a Jaeger and a
// VictoriaTraces each cluster registered.
func ownStoreFixture(t *testing.T, store http.HandlerFunc) (*traceFixture, *traces.Store) {
	t.Helper()
	t.Setenv(storeurl.AllowedHostsEnv, "127.0.0.1") // a registered URL is read under storeurl's address rule
	f := &traceFixture{store: &memAudit{}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.requests = append(f.requests, r)
		store(w, r)
	}))
	t.Cleanup(srv.Close)
	s, err := traces.New(traces.Config{
		Enabled: true, URL: srv.URL, ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
		Clusters:     map[string]string{"self": "kubeast"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxTraces: 20, Timeout: 500 * time.Millisecond, PerUserPerMinute: 20,
	})
	if err != nil {
		t.Fatal(err)
	}
	own := map[string]*traces.Place{
		"jg": {Kind: traces.BackendJaeger, URL: srv.URL + "/jaeger", Registered: true, ClusterValue: "kb"},
		"vt": {Kind: traces.BackendVictoriaTraces, URL: srv.URL + "/vt", Tenant: "12:34", Registered: true, ClusterValue: "kv"},
	}
	s.OwnStore = func(_ context.Context, id string) *traces.Place { return own[id] }
	s.OwnStoreClusters = func(context.Context) []string { return []string{"vt", "jg"} }
	f.h = &Handler{auditStore: f.store}
	f.h.SetTraceStore(s)
	f.h.logSearchCanI = func(context.Context, string) (bool, error) { return true, nil }
	return f, s
}

func TestTraceStoreFeatureNamesTheKindOfTheClustersOwnStore(t *testing.T) {
	f, _ := ownStoreFixture(t, func(http.ResponseWriter, *http.Request) {})
	for id, want := range map[string]string{
		"self": `{"clusters":["jg","self","vt"],"enabled":true}`,
		"jg":   `{"backend":"jaeger","clusters":["jg","self","vt"],"enabled":true}`,
		"vt":   `{"backend":"victoriatraces","clusters":["jg","self","vt"],"enabled":true}`,
	} {
		b, _ := json.Marshal(f.h.traceStoreFeature(cluster.WithID(context.Background(), cluster.ID(id))))
		if string(b) != want {
			t.Errorf("%s: %s", id, b)
		}
	}
}

func TestVictoriaTracesClusterIsNotSentAnOrAndSaysSo(t *testing.T) {
	f, _ := ownStoreFixture(t, func(http.ResponseWriter, *http.Request) {})
	w := f.serve(f.h.TraceSearchAll, logSearchRequestAs(traceTarget("/api/v1/traces/search", `{ status = error || name = "x" }`), "vt", "", podReader))
	if d := detailOf(t, w); w.Code != http.StatusBadRequest || !strings.Contains(d, "VictoriaTraces") || !strings.Contains(d, "||") || len(f.requests) != 0 {
		t.Fatalf("%d %q %d", w.Code, d, len(f.requests))
	}
}

func TestVictoriaTracesClusterReadsItsOwnPathAndValue(t *testing.T) {
	f, _ := ownStoreFixture(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(`{"traces":[]}`)) })
	w := f.serve(f.h.TraceSearchAll, logSearchRequestAs(traceTarget("/api/v1/traces/search", `{}`), "vt", "", podReader))
	if w.Code != http.StatusOK || len(f.requests) != 1 {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	r := f.requests[0]
	if r.URL.Path != "/vt/select/tempo/api/search" || r.Header.Get("AccountID") != "12" || r.Header.Get("ProjectID") != "34" || !strings.Contains(r.URL.Query().Get("q"), `"kv"`) {
		t.Fatalf("%s %v %v", r.URL.Path, r.URL.Query(), r.Header)
	}
}

func TestEachKindSaysItsOwnWordsWhenAReadIsNotServed(t *testing.T) {
	f, _ := ownStoreFixture(t, func(w http.ResponseWriter, _ *http.Request) { http.NotFound(w, nil) })
	for id, want := range map[string]string{
		"self": "(Tempo's HTTP API at the configured URL?)",
		"vt":   "(VictoriaTraces's Tempo API does not serve this read)",
	} {
		w := f.serve(f.h.TraceMetricsAll, logSearchRequestAs(traceTarget("/api/v1/traces/metrics", `{ } | rate()`), id, "", podReader))
		if d := detailOf(t, w); w.Code != http.StatusNotFound || !strings.HasSuffix(d, want) {
			t.Errorf("%s: %d %q", id, w.Code, d)
		}
	}
}

func TestTraceChecksAreNotRunOnAClusterWhoseStoreIsJaeger(t *testing.T) {
	f, _ := ownStoreFixture(t, func(http.ResponseWriter, *http.Request) {})
	for id, want := range map[string]string{"jg": "this trace store (Jaeger) does not provide the trace checks", "unknown": "no trace store for this cluster (features.traceStore)"} {
		why := f.h.traceChecksRefusal(logSearchRequestAs("/api/v1/namespaces/shop/anomalies", id, "shop", podReader), "shop", anomaly.Window{}, func() string { return "" })
		if why != want {
			t.Errorf("%s: %q", id, why)
		}
	}
}
