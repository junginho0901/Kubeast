package logsearch

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

// Each case below runs the Searcher against VictoriaLogs. With KUBEAST_VL_RECORD_URL set (testdata/victorialogs/record.sh)
// the requests go to a real VictoriaLogs through this test's proxy and each case's requests, the store's answers and the
// Result are written to testdata/victorialogs/<case>.json. Without it the answers are played back from those files, the
// requests held to the recorded ones.

type vlExchange struct {
	Path      string     `json:"path"`
	Query     [][]string `json:"query"`
	AccountID string     `json:"accountID,omitempty"`
	ProjectID string     `json:"projectID,omitempty"`
	Status    int        `json:"status"`
	Body      string     `json:"body"`
}

type vlCaseFile struct {
	Exchanges []vlExchange `json:"exchanges"`
	Result    interface{}  `json:"result"`
	Error     string       `json:"error,omitempty"`
}

func vlKey(e vlExchange, ignoreRange bool) string {
	var b strings.Builder
	b.WriteString(e.Path + "|" + e.AccountID + "|" + e.ProjectID)
	for _, kv := range e.Query {
		if ignoreRange && (kv[0] == "start" || kv[0] == "end") {
			continue
		}
		b.WriteString("|" + kv[0] + "=" + kv[1])
	}
	return b.String()
}

func vlExchangeOf(r *http.Request) vlExchange {
	return vlExchange{Path: r.URL.Path, Query: sortedQuery(r.URL.Query()), AccountID: r.Header.Get("AccountID"), ProjectID: r.Header.Get("ProjectID")}
}

// checkVLRequest holds a request to what every read of VictoriaLogs carries.
func checkVLRequest(t *testing.T, r *http.Request) {
	t.Helper()
	if !vlPaths[r.URL.Path] {
		t.Errorf("a read of %s, which is not one of the console's paths", r.URL.Path)
	}
	q := r.URL.Query()
	for _, k := range []string{"extra_stream_filters", "timeout", "start", "end"} {
		if q.Get(k) == "" {
			t.Errorf("%s asked without %s", r.URL.Path, k)
		}
	}
	for _, k := range []string{"start", "end"} {
		if _, err := time.Parse(time.RFC3339Nano, q.Get(k)); err != nil {
			t.Errorf("%s %q: %v", k, q.Get(k), err)
		}
	}
	if r.Method != http.MethodGet {
		t.Errorf("method %s", r.Method)
	}
}

func vlRecordCase(t *testing.T, name, tenant string, ignoreRange bool, edit func(*Config), fn func(s *Searcher) (interface{}, error)) {
	t.Run(name, func(t *testing.T) {
		path := filepath.Join("testdata", "victorialogs", name+".json")
		real := os.Getenv("KUBEAST_VL_RECORD_URL")
		var mu sync.Mutex
		var seen []vlExchange
		var recorded vlCaseFile
		used := map[int]bool{}
		if real == "" {
			b, err := os.ReadFile(path)
			if err != nil {
				t.Fatalf("%v (record it with testdata/victorialogs/record.sh)", err)
			}
			if err := json.Unmarshal(b, &recorded); err != nil {
				t.Fatal(err)
			}
		}
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			checkVLRequest(t, r)
			ex := vlExchangeOf(r)
			mu.Lock()
			defer mu.Unlock()
			if real != "" {
				req, _ := http.NewRequest(r.Method, real+r.URL.Path+"?"+r.URL.RawQuery, nil)
				for _, h := range []string{"AccountID", "ProjectID"} {
					if v := r.Header.Get(h); v != "" {
						req.Header.Set(h, v)
					}
				}
				resp, err := http.DefaultClient.Do(req)
				if err != nil {
					t.Fatal(err)
				}
				defer resp.Body.Close()
				body, _ := io.ReadAll(resp.Body)
				ex.Status, ex.Body = resp.StatusCode, string(body)
				seen = append(seen, ex)
				w.WriteHeader(ex.Status)
				_, _ = w.Write(body)
				return
			}
			for i, want := range recorded.Exchanges {
				if !used[i] && vlKey(want, ignoreRange) == vlKey(ex, ignoreRange) {
					used[i] = true
					w.WriteHeader(want.Status)
					_, _ = w.Write([]byte(want.Body))
					return
				}
			}
			t.Errorf("a request the recording does not hold: %s", vlKey(ex, ignoreRange))
			w.WriteHeader(http.StatusInternalServerError)
		}))
		defer srv.Close()

		cfg := testConfig(srv.URL)
		cfg.Backend = "victorialogs"
		cfg.Tenant = tenant
		cfg.Labels = Labels{Cluster: "k8s.cluster.name", Namespace: "k8s.namespace.name", Pod: "k8s.pod.name", Container: "k8s.container.name", Service: "service.name"}
		cfg.Clusters = map[string]string{"self": "kubeast", "b": "other"}
		cfg.Timeout = 10 * time.Second
		if edit != nil {
			edit(&cfg)
		}
		s, err := New(cfg)
		if err != nil {
			t.Fatal(err)
		}
		res, rerr := fn(s)
		got := vlCaseFile{Exchanges: seen, Result: res, Error: errString(rerr)}
		if real != "" {
			b, _ := json.MarshalIndent(got, "", "  ")
			if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, append(b, '\n'), 0o644); err != nil {
				t.Fatal(err)
			}
			return
		}
		for i := range recorded.Exchanges {
			if !used[i] {
				t.Errorf("the recorded request %s was not sent", vlKey(recorded.Exchanges[i], ignoreRange))
			}
		}
		g, _ := json.Marshal(got.Result)
		w, _ := json.Marshal(recorded.Result)
		var gv, wv interface{}
		_ = json.Unmarshal(g, &gv)
		_ = json.Unmarshal(w, &wv)
		// the answer names its store's kind since the deployment's default is VictoriaLogs; the recordings predate that
		if m, ok := gv.(map[string]interface{}); ok {
			_, isResult := m["truncated"]
			if isResult && m["backend"] != "victorialogs" {
				t.Errorf("the answer does not name its VictoriaLogs store: %s", g)
			}
			delete(m, "backend")
		}
		if m, ok := wv.(map[string]interface{}); ok {
			delete(m, "backend")
		}
		if !reflect.DeepEqual(gv, wv) || got.Error != recorded.Error {
			t.Errorf("result differs from the recording:\n got: %s (%q)\nwant: %s (%q)", g, got.Error, w, recorded.Error)
		}
	})
}

var (
	vlStart = time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	vlMid   = time.Date(2026, 12, 8, 1, 0, 0, 0, time.UTC)
	vlEnd   = time.Date(2026, 12, 8, 2, 0, 0, 0, time.UTC)
)

func TestVictoriaLogsRecorded(t *testing.T) {
	ctx := context.Background()
	rec := vlRecordCase
	rec(t, "search-namespace", "", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Search(ctx, Request{Cluster: "self", Namespace: "apps", Start: vlStart, End: vlEnd, Limit: 100})
	})
	rec(t, "search-forward-limit", "", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Search(ctx, Request{Cluster: "self", Namespace: "apps", Start: vlStart, End: vlEnd, Limit: 3, Forward: true})
	})
	rec(t, "search-text-ignore-case", "", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Search(ctx, Request{Cluster: "self", Namespace: "apps", Text: "BOOM", IgnoreCase: true, Start: vlStart, End: vlEnd, Limit: 100})
	})
	rec(t, "search-regex-container", "", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Search(ctx, Request{Cluster: "self", Namespace: "apps", Container: "app", Text: `GET /(health|ready)`, Regex: true, Start: vlStart, End: vlEnd, Limit: 100})
	})
	rec(t, "search-pod-in-metadata", "", false, func(c *Config) { c.Labels.PodInMetadata = true }, func(s *Searcher) (interface{}, error) {
		return s.Search(ctx, Request{Cluster: "self", Namespace: "apps", Pod: "web-0", Start: vlStart, End: vlEnd, Limit: 100})
	})
	rec(t, "search-workload", "", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Search(ctx, Request{Cluster: "self", Namespace: "apps", WorkloadKind: "StatefulSet", WorkloadName: "db", Start: vlStart, End: vlEnd, Limit: 100})
	})
	rec(t, "search-all-namespaces-hidden", "", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Search(ctx, Request{Cluster: "self", HiddenNamespace: "kubeast-node-shell", Start: vlStart, End: vlEnd, Limit: 100})
	})
	rec(t, "search-other-cluster", "", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Search(ctx, Request{Cluster: "b", Namespace: "apps", Start: vlStart, End: vlEnd, Limit: 100})
	})
	// a line of another cluster or of the hidden namespace never comes back, at limit 1 too
	none := func(res Result, err error) (interface{}, error) {
		if err == nil && len(res.Lines) != 0 {
			t.Errorf("%d lines came back from outside the scope: %+v", len(res.Lines), res.Lines[0])
		}
		return res, err
	}
	rec(t, "scope-search-hidden-limit1", "", false, nil, func(s *Searcher) (interface{}, error) {
		return none(s.Search(ctx, Request{Cluster: "self", HiddenNamespace: "kubeast-node-shell", Text: "shell opened", Start: vlStart, End: vlEnd, Limit: 1}))
	})
	rec(t, "scope-query-other-cluster-limit1", "", false, nil, func(s *Searcher) (interface{}, error) {
		return none(s.Query(ctx, QueryRequest{Cluster: "self", Namespace: "apps", Query: `{"k8s.cluster.name"="other"}`, Start: vlStart, End: vlEnd, Limit: 1}))
	})
	rec(t, "scope-query-other-cluster-text-limit1", "", false, nil, func(s *Searcher) (interface{}, error) {
		return none(s.Query(ctx, QueryRequest{Cluster: "self", Namespace: "apps", Query: `"other cluster line" | limit 1`, Start: vlStart, End: vlEnd, Limit: 1}))
	})
	rec(t, "scope-query-hidden-limit1", "", false, nil, func(s *Searcher) (interface{}, error) {
		return none(s.Query(ctx, QueryRequest{Cluster: "self", HiddenNamespace: "kubeast-node-shell", Query: `{"k8s.namespace.name"="kubeast-node-shell"}`, Start: vlStart, End: vlEnd, Limit: 1}))
	})
	rec(t, "search-tenant", "12:34", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Search(ctx, Request{Cluster: "self", Namespace: "apps", Start: vlStart, End: vlEnd, Limit: 100})
	})
	rec(t, "search-tenant-0-0", "0:0", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Search(ctx, Request{Cluster: "self", Namespace: "apps", Start: vlStart, End: vlEnd, Limit: 100})
	})
	rec(t, "query-lines", "", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Query(ctx, QueryRequest{Cluster: "self", Namespace: "apps", Query: `error | fields _time, _msg, k8s.pod.name`, Start: vlStart, End: vlEnd, Limit: 50})
	})
	rec(t, "query-cannot-widen-scope", "", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Query(ctx, QueryRequest{Cluster: "self", Namespace: "apps", Query: `{"k8s.namespace.name"=~".+"}`, Start: vlStart, End: vlEnd, Limit: 50})
	})
	rec(t, "query-metric", "", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Query(ctx, QueryRequest{Cluster: "self", Namespace: "apps", Query: `* | stats by (k8s.container.name) count() hits`, Start: vlStart, End: vlEnd, Limit: 50, Metric: true, Step: 15 * time.Minute})
	})
	rec(t, "query-metric-default-step", "", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Query(ctx, QueryRequest{Cluster: "self", Namespace: "apps", Query: `error | stats count() hits`, Start: vlStart, End: vlEnd, Limit: 50, Metric: true})
	})
	rec(t, "query-metric-with-lines", "", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Query(ctx, QueryRequest{Cluster: "self", Namespace: "apps", Query: `error`, Start: vlStart, End: vlEnd, Limit: 50, Metric: true})
	})
	rec(t, "query-bad-logsql", "", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Query(ctx, QueryRequest{Cluster: "self", Namespace: "apps", Query: `error | stats by (`, Start: vlStart, End: vlEnd, Limit: 50})
	})
	rec(t, "labels-names", "", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Labels(ctx, LabelsRequest{Cluster: "self", Namespace: "apps", Start: vlStart, End: vlEnd})
	})
	rec(t, "labels-values", "", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Labels(ctx, LabelsRequest{Cluster: "self", Label: "k8s.pod.name", Start: vlStart, End: vlEnd, HiddenNamespace: "kubeast-node-shell"})
	})
	rec(t, "patterns", "", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Patterns(ctx, QueryRequest{Cluster: "self", Namespace: "apps", Query: `*`, Start: vlStart, End: vlEnd})
	})
	rec(t, "patterns-selector-with-pipe", "", false, nil, func(s *Searcher) (interface{}, error) {
		return s.Patterns(ctx, QueryRequest{Cluster: "self", Namespace: "apps", Query: `error | limit 1`, Start: vlStart, End: vlEnd})
	})
	rec(t, "status", "", true, nil, func(s *Searcher) (interface{}, error) {
		out := s.Status(ctx, "self")
		out["endpoint"] = "<server>"
		return out, nil
	})
	rec(t, "window-totals", "", false, nil, func(s *Searcher) (interface{}, error) {
		now, prev, eff, err := s.WindowTotals(ctx, WindowRequest{Cluster: "self", Namespace: "apps", Now: [2]time.Time{vlMid, vlEnd}, Before: [2]time.Time{vlStart, vlMid}})
		return map[string]interface{}{"now": now, "prev": prev, "effective": eff}, err
	})
	rec(t, "window-shapes", "", false, nil, func(s *Searcher) (interface{}, error) {
		shapes, eff, err := s.WindowShapes(ctx, WindowRequest{Cluster: "self", Namespace: "apps", Now: [2]time.Time{vlMid, vlEnd}, Before: [2]time.Time{vlStart, vlMid}, ErrorPattern: "(?i)(error|exception|fatal|panic)"})
		return map[string]interface{}{"shapes": shapes, "effective": eff}, err
	})
	rec(t, "window-counts", "", false, nil, func(s *Searcher) (interface{}, error) {
		now, prev, eff, err := s.WindowCounts(ctx, WindowRequest{Cluster: "self", Namespace: "apps", Now: [2]time.Time{vlMid, vlEnd}, Before: [2]time.Time{vlStart, vlMid}, ErrorPattern: "(?i)(error|exception|fatal|panic)"})
		return map[string]interface{}{"now": now, "prev": prev, "effective": eff}, err
	})
}
