package traces

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"sort"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
)

// recordedRequest is what a store was sent: method, path, query and the headers a read may set.
type recordedRequest struct {
	Method  string              `json:"method"`
	Path    string              `json:"path"`
	Query   map[string][]string `json:"query"`
	Headers map[string]string   `json:"headers"`
}

// TestSingleStoreRequestsAreTheBytesTheyWere holds what a store of the install (Tempo at a URL, Jaeger
// at a URL, Jaeger at a Service) is sent by the five reads to testdata/requests_single_store.json,
// written at the commit before trace stores could be chosen per cluster (UPDATE_REQUESTS_GOLDEN=1).
func TestSingleStoreRequestsAreTheBytesTheyWere(t *testing.T) {
	got := map[string]map[string][]recordedRequest{}
	for _, name := range []string{"tempo_url", "jaeger_url", "jaeger_services"} {
		var seen []recordedRequest
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			headers := map[string]string{}
			for _, h := range []string{"Authorization", "X-Scope-OrgID", "Accept"} {
				if v := r.Header.Get(h); v != "" {
					headers[h] = v
				}
			}
			seen = append(seen, recordedRequest{Method: r.Method, Path: r.URL.Path, Query: r.URL.Query(), Headers: headers})
			_, _ = w.Write([]byte(`{}`))
		}))
		cfg := Config{
			Enabled: true, ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
			Clusters:     map[string]string{"self": "demo"},
			DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxTraces: 50, Timeout: 2 * time.Second, PerUserPerMinute: 20,
			AuthHeader: "Bearer store",
		}
		switch name {
		case "tempo_url":
			cfg.URL, cfg.Tenant = srv.URL+"/tempo", "team-a"
		case "jaeger_url":
			cfg.Backend, cfg.URL = BackendJaeger, srv.URL+"/jaeger"
		case "jaeger_services":
			cfg.Backend = BackendJaeger
			ref, err := logsearch.ParseService("obs/jaeger-query:16686")
			if err != nil {
				t.Fatal(err)
			}
			cfg.JaegerServices = []logsearch.ServiceRef{ref}
		}
		s, err := New(cfg)
		if err != nil {
			t.Fatal(err)
		}
		s.ProxyClient = func(context.Context) (string, *http.Client, error) { return srv.URL, srv.Client(), nil }
		s.ProxyAllowed = func(context.Context, string, string) (bool, error) { return true, nil }
		ctx := context.Background()
		sc := Scope{Cluster: "self", Namespace: "shop"}
		reads := map[string]func(){
			"1_search": func() {
				_, _ = s.Search(ctx, sc, `{ resource.service.name = "basket-api" && duration >= 500ms }`, winStart, winEnd, 7, 2)
			},
			"2_metrics": func() { _, _ = s.Metrics(ctx, sc, `{ } | rate()`, winStart, winEnd, time.Minute) },
			"3_trace":   func() { _, _ = s.Trace(ctx, sc, traceA, winStart, winEnd) },
			"4_names":   func() { _, _ = s.Tags(ctx, sc, "", "", winStart, winEnd) },
			"5_values":  func() { _, _ = s.Tags(ctx, Scope{Cluster: "self"}, "", "resource.service.name", winStart, winEnd) },
		}
		keys := make([]string, 0, len(reads))
		for k := range reads {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		got[name] = map[string][]recordedRequest{}
		for _, k := range keys {
			seen = []recordedRequest{}
			reads[k]()
			got[name][k] = seen
		}
		srv.Close()
	}
	out, err := json.MarshalIndent(got, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	out = append(out, '\n')
	if os.Getenv("UPDATE_REQUESTS_GOLDEN") != "" {
		if err := os.WriteFile("testdata/requests_single_store.json", out, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile("testdata/requests_single_store.json")
	if err != nil {
		t.Fatal(err)
	}
	// the fake servers' ports differ between runs: only the Service path is written with one, never the host
	if string(out) != string(want) {
		t.Fatalf("requests differ:\n%s", out)
	}
}
