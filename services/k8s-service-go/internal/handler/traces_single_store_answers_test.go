package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
)

const singleTraceID = "0a1b2c3d4e5f60718293a4b5c6d7e8f1"

func singleStoreBody(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile("../traces/testdata/jaeger157_" + name + ".json")
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// TestSingleStoreAnswersAreTheBytesTheyWere holds the status and body of the five /traces reads and the
// /cluster/features traceStore of an install's one store (Tempo at a URL, Jaeger at a URL, Jaeger at a
// Service) to testdata/traces_single_store_answers.json, written at the commit before trace stores could be
// chosen per cluster (UPDATE_ANSWERS_GOLDEN=1).
func TestSingleStoreAnswersAreTheBytesTheyWere(t *testing.T) {
	const tempoTrace = `{"trace":{"resourceSpans":[{"resource":{"attributes":[{"key":"k8s.cluster.name","value":{"stringValue":"demo"}},{"key":"k8s.namespace.name","value":{"stringValue":"shop"}},{"key":"service.name","value":{"stringValue":"cart"}}]},"scopeSpans":[{"spans":[{"spanId":"APBnqgupArc=","name":"GET /cart","kind":"SPAN_KIND_SERVER","startTimeUnixNano":"1760443200000000000","endTimeUnixNano":"1760443200250000000","status":{}}]}]},{"resource":{"attributes":[{"key":"k8s.cluster.name","value":{"stringValue":"other"}}]},"scopeSpans":[{"spans":[{"spanId":"AAAAAAAAAAM=","name":"gateway","startTimeUnixNano":"1","endTimeUnixNano":"2"}]}]}]}}`
	tempoStore := func(w http.ResponseWriter, r *http.Request) {
		switch p := r.URL.Path; {
		case strings.HasSuffix(p, "/api/search"):
			_, _ = w.Write([]byte(`{"traces":[{"traceID":"f92f3577b34da6a3ce929d0e0e4736","spanSets":[{"matched":1,"spans":[{"spanID":"f067aa0ba902b7","name":"GET /cart","startTimeUnixNano":"1760443200000000000","durationNanos":"1500000000","attributes":[{"key":"http.route","value":{"stringValue":"/cart"}}]}]}]}]}`))
		case strings.Contains(p, "/api/v2/traces/"):
			_, _ = w.Write([]byte(tempoTrace))
		case strings.HasSuffix(p, "/api/metrics/query_range"):
			_, _ = w.Write([]byte(`{"series":[{"labels":[{"key":"service","value":{"stringValue":"cart"}}],"samples":[{"timestampMs":"1760443200000","value":2}]}]}`))
		case strings.HasSuffix(p, "/values"):
			_, _ = w.Write([]byte(`{"tagValues":[{"type":"string","value":"cart"},{"type":"string","value":"basket-api"}]}`))
		case strings.HasSuffix(p, "/api/v2/search/tags"):
			_, _ = w.Write([]byte(`{"scopes":[{"name":"resource","tags":["service.name","k8s.pod.name"]},{"name":"span","tags":["http.route"]}]}`))
		default:
			http.NotFound(w, r)
		}
	}
	jaegerStore := func(w http.ResponseWriter, r *http.Request) {
		switch p := r.URL.Path; {
		case strings.Contains(p, "/api/v3/traces/"):
			_, _ = w.Write(singleStoreBody(t, "trace"))
		case strings.HasSuffix(p, "/api/v3/traces"):
			_, _ = w.Write(singleStoreBody(t, "search_basket"))
		case strings.HasSuffix(p, "/api/v3/services"):
			_, _ = w.Write(singleStoreBody(t, "services"))
		default:
			http.NotFound(w, r)
		}
	}
	got := map[string]map[string]interface{}{}
	for _, name := range []string{"tempo_url", "jaeger_url", "jaeger_services"} {
		store := jaegerStore
		if name == "tempo_url" {
			store = tempoStore
		}
		srv := httptest.NewServer(http.HandlerFunc(store))
		cfg := traces.Config{
			Enabled: true, ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
			Clusters:     map[string]string{"self": "demo"},
			DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxTraces: 20, Timeout: 2 * time.Second, PerUserPerMinute: 100,
		}
		switch name {
		case "tempo_url":
			cfg.URL, cfg.Tenant = srv.URL+"/tempo", "team-a"
		case "jaeger_url":
			cfg.Backend, cfg.URL = traces.BackendJaeger, srv.URL+"/jaeger"
		case "jaeger_services":
			cfg.Backend = traces.BackendJaeger
			ref, err := logsearch.ParseService("obs/jaeger-query:16686")
			if err != nil {
				t.Fatal(err)
			}
			cfg.JaegerServices = []logsearch.ServiceRef{ref}
		}
		s, err := traces.New(cfg)
		if err != nil {
			t.Fatal(err)
		}
		s.ProxyClient = func(context.Context) (string, *http.Client, error) { return srv.URL, srv.Client(), nil }
		s.ProxyAllowed = func(context.Context, string, string) (bool, error) { return true, nil }
		h := &Handler{auditStore: &memAudit{}}
		h.SetTraceStore(s)
		h.logSearchCanI = func(context.Context, string) (bool, error) { return true, nil }

		answer := func(handler func(http.ResponseWriter, *http.Request), r *http.Request) interface{} {
			w := httptest.NewRecorder()
			handler(w, r)
			var body interface{}
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				body = w.Body.String()
			}
			return map[string]interface{}{"status": w.Code, "body": body}
		}
		const q = "&since=30m"
		search := `{ resource.service.name = "basket-api" }`
		out := map[string]interface{}{
			"1_search":  answer(h.TraceSearchNamespace, logSearchRequestAs(traceTarget("/api/v1/namespaces/shop/traces/search", search)+q, "self", "shop", podReader)),
			"2_metrics": answer(h.TraceMetricsNamespace, logSearchRequestAs(traceTarget("/api/v1/namespaces/shop/traces/metrics", `{ } | rate()`)+q, "self", "shop", podReader)),
			"3_trace":   answer(h.TraceGetNamespace, withTraceID(logSearchRequestAs("/api/v1/namespaces/shop/traces/trace/"+singleTraceID, "self", "shop", podReader), singleTraceID)),
			"4_names":   answer(h.TraceTagsAll, logSearchRequestAs("/api/v1/traces/tags?since=30m", "self", "", podReader)),
			"5_values":  answer(h.TraceTagsAll, logSearchRequestAs("/api/v1/traces/tags?since=30m&tag=resource.service.name", "self", "", podReader)),
		}
		feature, _ := json.Marshal(h.traceStoreFeature(context.Background()))
		out["6_features"] = json.RawMessage(feature)
		got[name] = out
		srv.Close()
	}
	out, err := json.MarshalIndent(got, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	out = append(out, '\n')
	if os.Getenv("UPDATE_ANSWERS_GOLDEN") != "" {
		if err := os.WriteFile("testdata/traces_single_store_answers.json", out, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile("testdata/traces_single_store_answers.json")
	if err != nil {
		t.Fatal(err)
	}
	if string(out) != string(want) {
		t.Fatalf("answers differ:\n%s", out)
	}
}
