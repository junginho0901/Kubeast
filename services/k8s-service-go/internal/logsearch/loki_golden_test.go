package logsearch

import (
	"context"
	"encoding/json"
	"flag"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"testing"
	"time"
)

// The Loki requests each Searcher call sends, and the Result it gives, recorded before the VictoriaLogs store was added.
// They must not change: a deployment on Loki sends these bytes.
var updateLokiGolden = flag.Bool("update", false, "rewrite testdata/loki-golden")

type goldenRequest struct {
	Method        string     `json:"method"`
	Path          string     `json:"path"`
	Query         [][]string `json:"query"`
	XScopeOrgID   string     `json:"xScopeOrgID"`
	Authorization string     `json:"authorization"`
}

type goldenCase struct {
	Requests []goldenRequest `json:"requests"`
	Result   interface{}     `json:"result"`
	Error    string          `json:"error,omitempty"`
}

func sortedQuery(v url.Values) [][]string {
	keys := make([]string, 0, len(v))
	for k := range v {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := [][]string{}
	for _, k := range keys {
		for _, x := range v[k] {
			out = append(out, []string{k, x})
		}
	}
	return out
}

type lokiRecorder struct {
	mu   sync.Mutex
	seen []goldenRequest
}

func (l *lokiRecorder) record(r *http.Request) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.seen = append(l.seen, goldenRequest{Method: r.Method, Path: r.URL.Path, Query: sortedQuery(r.URL.Query()),
		XScopeOrgID: r.Header.Get("X-Scope-OrgID"), Authorization: r.Header.Get("Authorization")})
}

func (l *lokiRecorder) take() []goldenRequest {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := l.seen
	l.seen = nil
	if out == nil {
		out = []goldenRequest{}
	}
	return out
}

const goldenStreams = `{"status":"success","data":{"resultType":"streams","result":[{"stream":{"k8s_namespace_name":"apps","k8s_pod_name":"web-0","k8s_container_name":"app","service_name":"web"},"values":[["1760443200000000000","hello trace-id=0af7651916cd43dd8448eb211c80319c"],["1760443100000000000","older"]]}],"stats":{"summary":{"totalBytesProcessed":77}}}}`
const goldenMatrix = `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"k8s_container_name":"app"},"values":[[1760443200,"3"],[1760443260,"5"]]}]}}`

// lokiStandIn answers by path as Loki would, and records what it was asked.
func lokiStandIn(t *testing.T, rec *lokiRecorder) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rec.record(r)
		switch r.URL.Path {
		case "/loki/api/v1/query_range":
			if r.URL.Query().Get("step") != "" {
				_, _ = w.Write([]byte(goldenMatrix))
				return
			}
			_, _ = w.Write([]byte(goldenStreams))
		case "/loki/api/v1/labels":
			_, _ = w.Write([]byte(`{"status":"success","data":["__stream_shard__","k8s_pod_name","k8s_namespace_name"]}`))
		case "/loki/api/v1/label/k8s_pod_name/values":
			_, _ = w.Write([]byte(`{"status":"success","data":["web-1","web-0"]}`))
		case "/loki/api/v1/patterns":
			_, _ = w.Write([]byte(`{"status":"success","data":[{"pattern":"GET /healthz <_>","level":"info","samples":[[1760443200,4],[1760443260,6]]},{"pattern":"boom <_>","level":"error","samples":[[1760443260,1]]}]}`))
		case "/loki/api/v1/index/stats":
			_, _ = w.Write([]byte(`{"streams":3,"chunks":4,"entries":1000,"bytes":2048}`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func checkGolden(t *testing.T, name string, got goldenCase) {
	t.Helper()
	b, err := json.MarshalIndent(got, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	b = append(b, '\n')
	path := filepath.Join("testdata", "loki-golden", name+".json")
	if *updateLokiGolden {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, b, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%v (run with -update to write it)", err)
	}
	if string(want) != string(b) {
		t.Errorf("%s differs from its golden:\n got: %s\nwant: %s", name, b, want)
	}
}

func goldenSearcher(t *testing.T, url string, edit func(*Config)) *Searcher {
	t.Helper()
	cfg := testConfig(url)
	cfg.TraceID = func(labels map[string]string, line string) string {
		if len(line) > 40 {
			return "traced"
		}
		return ""
	}
	cfg.Labels.Service = "service_name"
	if edit != nil {
		edit(&cfg)
	}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func errString(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func TestLokiGolden(t *testing.T) {
	end := time.Date(2026, 11, 20, 1, 0, 0, 0, time.UTC)
	start := end.Add(-time.Hour)
	ctx := context.Background()

	run := func(name string, edit func(*Config), fn func(s *Searcher) (interface{}, error)) {
		t.Run(name, func(t *testing.T) {
			rec := &lokiRecorder{}
			srv := lokiStandIn(t, rec)
			s := goldenSearcher(t, srv.URL, edit)
			res, err := fn(s)
			checkGolden(t, name, goldenCase{Requests: rec.take(), Result: res, Error: errString(err)})
		})
	}
	withAuth := func(c *Config) { c.AuthHeader = "Bearer token-1"; c.Tenant = "team-a" }

	run("search", nil, func(s *Searcher) (interface{}, error) {
		return s.Search(ctx, Request{Cluster: "self", Namespace: "apps", Pod: "web-0", Container: "app", Text: "boom", IgnoreCase: true, Start: start, End: end, Limit: 10})
	})
	run("search-forward-hidden", nil, func(s *Searcher) (interface{}, error) {
		return s.Search(ctx, Request{Cluster: "b", Start: start, End: end, Limit: 1, Forward: true, HiddenNamespace: "kubeast-node-shell", Text: "a.b", Regex: true})
	})
	run("search-workload-pod-in-metadata", func(c *Config) { c.Labels.PodInMetadata = true }, func(s *Searcher) (interface{}, error) {
		return s.Search(ctx, Request{Cluster: "self", Namespace: "apps", WorkloadKind: "Deployment", WorkloadName: "web", Start: start, End: end, Limit: 10})
	})
	run("search-auth-tenant", withAuth, func(s *Searcher) (interface{}, error) {
		return s.Search(ctx, Request{Cluster: "self", Namespace: "apps", Start: start, End: end, Limit: 10})
	})
	run("query-lines", nil, func(s *Searcher) (interface{}, error) {
		return s.Query(ctx, QueryRequest{Cluster: "self", Namespace: "apps", Query: `{k8s_container_name="app"} |= "x"`, Start: start, End: end, Limit: 20})
	})
	run("query-lines-forward", nil, func(s *Searcher) (interface{}, error) {
		return s.Query(ctx, QueryRequest{Cluster: "self", Query: `{k8s_container_name="app"}`, Start: start, End: end, Limit: 20, Forward: true, HiddenNamespace: "kubeast-node-shell"})
	})
	run("query-metric-step", nil, func(s *Searcher) (interface{}, error) {
		return s.Query(ctx, QueryRequest{Cluster: "self", Namespace: "apps", Query: `sum by (k8s_container_name) (count_over_time({k8s_container_name="app"}[5m]))`, Start: start, End: end, Limit: 20, Metric: true, Step: time.Minute})
	})
	run("query-metric-no-step", nil, func(s *Searcher) (interface{}, error) {
		return s.Query(ctx, QueryRequest{Cluster: "self", Namespace: "apps", Query: `sum(count_over_time({k8s_container_name="app"}[5m]))`, Start: start, End: end, Limit: 20, Metric: true})
	})
	run("query-metric-refused", nil, func(s *Searcher) (interface{}, error) {
		return s.Query(ctx, QueryRequest{Cluster: "self", Namespace: "apps", Query: `sum(count_over_time({k8s_container_name="app"}[5m]))`, Start: start, End: end, Limit: 20, Step: time.Minute})
	})
	run("labels-names", nil, func(s *Searcher) (interface{}, error) {
		return s.Labels(ctx, LabelsRequest{Cluster: "self", Namespace: "apps", Start: start, End: end})
	})
	run("labels-values", withAuth, func(s *Searcher) (interface{}, error) {
		return s.Labels(ctx, LabelsRequest{Cluster: "self", Label: "k8s_pod_name", Start: start, End: end, HiddenNamespace: "kubeast-node-shell"})
	})
	run("patterns", nil, func(s *Searcher) (interface{}, error) {
		return s.Patterns(ctx, QueryRequest{Cluster: "self", Namespace: "apps", Query: `{k8s_container_name="app"}`, Start: start, End: end})
	})
	run("pattern-samples", nil, func(s *Searcher) (interface{}, error) {
		series, eff, err := s.PatternSamples(ctx, QueryRequest{Cluster: "self", Namespace: "apps", Query: `{k8s_container_name="app"}`, Start: start, End: end})
		return map[string]interface{}{"series": series, "effective": eff}, err
	})
	run("estimate", nil, func(s *Searcher) (interface{}, error) {
		vol, eff, err := s.Estimate(ctx, QueryRequest{Cluster: "self", Namespace: "apps", Query: `{k8s_container_name="app"} |= "x"`, Start: start, End: end})
		return map[string]interface{}{"volume": vol, "effective": eff}, err
	})
	t.Run("status", func(t *testing.T) {
		rec := &lokiRecorder{}
		srv := lokiStandIn(t, rec)
		s := goldenSearcher(t, srv.URL, withAuth)
		out := s.Status(ctx, "self")
		reqs := rec.take()
		for i := range reqs { // the range is the clock's: the shape of the request is what is held
			kept := [][]string{}
			for _, kv := range reqs[i].Query {
				if kv[0] != "start" && kv[0] != "end" {
					kept = append(kept, kv)
				}
			}
			reqs[i].Query = kept
		}
		out["endpoint"] = "<server>"
		checkGolden(t, "status", goldenCase{Requests: reqs, Result: out})
	})
	t.Run("status-no-store", func(t *testing.T) {
		s := goldenSearcher(t, "http://loki.invalid:3100", nil)
		checkGolden(t, "status-no-store", goldenCase{Requests: []goldenRequest{}, Result: s.Status(ctx, "nobody")})
	})
}

// A cluster's own store with and without a tenant.
func TestLokiGoldenOwnStore(t *testing.T) {
	end := time.Date(2026, 11, 20, 1, 0, 0, 0, time.UTC)
	for _, c := range []struct{ name, tenant string }{{"own-store-tenant", "team-b"}, {"own-store-no-tenant", ""}} {
		t.Run(c.name, func(t *testing.T) {
			rec := &lokiRecorder{}
			srv := lokiStandIn(t, rec)
			s := goldenSearcher(t, "http://loki.invalid:3100", nil)
			s.OwnStore = func(_ context.Context, id string) *Store {
				if id == "own" {
					return &Store{URL: srv.URL, Tenant: c.tenant, AuthHeader: "Bearer own", ClusterLabel: "kubeast-own"}
				}
				return nil
			}
			res, err := s.Search(context.Background(), Request{Cluster: "own", Namespace: "apps", Start: end.Add(-time.Hour), End: end, Limit: 10})
			checkGolden(t, c.name, goldenCase{Requests: rec.take(), Result: res, Error: errString(err)})
		})
	}
}

// A Service store is read through the API server: the tenant goes, the store's credential does not.
func TestLokiGoldenServiceStore(t *testing.T) {
	end := time.Date(2026, 11, 20, 1, 0, 0, 0, time.UTC)
	start := end.Add(-time.Hour)
	for _, c := range []struct{ name, tenant string }{{"service-tenant", "team-a"}, {"service-no-tenant", ""}} {
		t.Run(c.name, func(t *testing.T) {
			rec := &lokiRecorder{}
			svc := ServiceRef{Namespace: "loki", Name: "loki", Port: 3100}
			// the stand-in answers on the Service's proxy path: strip it so lokiStandIn's paths match
			api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				prefix := svc.proxyPath()
				inner := r.Clone(r.Context())
				inner.URL.Path = r.URL.Path[len(prefix):]
				rec.record(r)
				answerLoki(w, inner)
			}))
			t.Cleanup(api.Close)
			s := goldenSearcher(t, "http://loki.invalid:3100", nil)
			s.OwnStore = func(_ context.Context, id string) *Store {
				return &Store{Service: &svc, Tenant: c.tenant, AuthHeader: "Bearer never-sent"}
			}
			s.ProxyClient = func(ctx context.Context) (string, *http.Client, error) { return api.URL, http.DefaultClient, nil }
			s.ProxyAllowed = func(_ context.Context, namespace, name string) (bool, error) { return true, nil }
			res, err := s.Search(context.Background(), Request{Cluster: "own", Namespace: "apps", Start: start, End: end, Limit: 10})
			lbl, lerr := s.Labels(context.Background(), LabelsRequest{Cluster: "own", Start: start, End: end})
			checkGolden(t, c.name, goldenCase{Requests: rec.take(), Result: map[string]interface{}{"search": res, "labels": lbl, "labelsError": errString(lerr)}, Error: errString(err)})
		})
	}
}

func answerLoki(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/loki/api/v1/query_range":
		_, _ = w.Write([]byte(goldenStreams))
	case "/loki/api/v1/labels":
		_, _ = w.Write([]byte(`{"status":"success","data":["k8s_pod_name"]}`))
	default:
		http.NotFound(w, r)
	}
}
