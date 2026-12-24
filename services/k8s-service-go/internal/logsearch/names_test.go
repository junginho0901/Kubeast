package logsearch

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

var (
	namesEnd   = time.Date(2026, 11, 20, 1, 0, 0, 0, time.UTC)
	namesStart = namesEnd.Add(-time.Hour)
)

// promtailNames are the names a cluster's collector gives: the cluster label of the install, the rest as Alloy writes them.
func promtailNames() *cluster.LogNames {
	return &cluster.LogNames{Kind: cluster.LogStoreKindLoki, Cluster: "cluster", Namespace: "namespace", Pod: "pod", Container: "container"}
}

func namesSearcher(t *testing.T, url string, edit func(*Config), names func(id string) *cluster.LogNames) *Searcher {
	t.Helper()
	s := goldenSearcher(t, url, edit)
	if names != nil {
		s.Names = func(_ context.Context, id string) *cluster.LogNames { return names(id) }
	}
	return s
}

type namesRead func(s *Searcher) (interface{}, error)

var namesReads = map[string]namesRead{
	"search": func(s *Searcher) (interface{}, error) {
		return s.Search(context.Background(), Request{Cluster: "self", Namespace: "apps", Pod: "web-0", Container: "app", Text: "boom", Start: namesStart, End: namesEnd, Limit: 10})
	},
	"query": func(s *Searcher) (interface{}, error) {
		return s.Query(context.Background(), QueryRequest{Cluster: "self", Namespace: "apps", Query: `{k8s_container_name="app"} |= "x"`, Start: namesStart, End: namesEnd, Limit: 20})
	},
	"labels": func(s *Searcher) (interface{}, error) {
		return s.Labels(context.Background(), LabelsRequest{Cluster: "self", Namespace: "apps", Start: namesStart, End: namesEnd})
	},
	"patterns": func(s *Searcher) (interface{}, error) {
		return s.Patterns(context.Background(), QueryRequest{Cluster: "self", Namespace: "apps", Query: `{k8s_container_name="app"}`, Start: namesStart, End: namesEnd})
	},
	"estimate": func(s *Searcher) (interface{}, error) {
		v, e, err := s.Estimate(context.Background(), QueryRequest{Cluster: "self", Namespace: "apps", Query: `{k8s_container_name="app"}`, Start: namesStart, End: namesEnd})
		return map[string]interface{}{"volume": v, "effective": e}, err
	},
	"status": func(s *Searcher) (interface{}, error) {
		out := s.Status(context.Background(), "self")
		out["endpoint"] = "<server>"
		return out, nil
	},
}

// runNames runs a read against a recording Loki and gives what it sent and answered as one JSON text.
func runNames(t *testing.T, read namesRead, edit func(*Config), names func(id string) *cluster.LogNames) (string, []goldenRequest) {
	t.Helper()
	rec := &lokiRecorder{}
	srv := lokiStandIn(t, rec)
	s := namesSearcher(t, srv.URL, edit, names)
	res, err := read(s)
	reqs := rec.take()
	for i := range reqs { // the range is the clock's
		kept := [][]string{}
		for _, kv := range reqs[i].Query {
			if kv[0] != "start" && kv[0] != "end" {
				kept = append(kept, kv)
			}
		}
		reqs[i].Query = kept
	}
	b, _ := json.Marshal(goldenCase{Requests: reqs, Result: res, Error: errString(err)})
	return string(b), reqs
}

// A cluster with no names, names the hook does not give, names of the other kind of store and names that are the
// install's read every store as before: the same requests and the same answers.
func TestNames_EmptyEveryReadIsTheBytesItWas(t *testing.T) {
	same := &cluster.LogNames{Kind: cluster.LogStoreKindLoki, Namespace: "k8s_namespace_name", Pod: "k8s_pod_name", Container: "k8s_container_name"}
	other := &cluster.LogNames{Kind: cluster.LogStoreKindVictoriaLogs, Namespace: "namespace", Container: "container"}
	for name, read := range namesReads {
		t.Run(name, func(t *testing.T) {
			want, _ := runNames(t, read, nil, nil)
			for label, names := range map[string]*cluster.LogNames{"nil": nil, "other kind": other, "the install's": same} {
				got, _ := runNames(t, read, nil, func(string) *cluster.LogNames { return names })
				if got != want {
					t.Errorf("%s: differs\n got: %s\nwant: %s", label, got, want)
				}
			}
		})
	}
}

func TestNames_NoNamesUsesTheSharedReader(t *testing.T) {
	s := namesSearcher(t, "http://loki.invalid", nil, func(string) *cluster.LogNames { return nil })
	lokiStore, vlStore := Store{Kind: cluster.LogStoreKindLoki}, Store{Kind: cluster.LogStoreKindVictoriaLogs}
	if s.lokiOf(lokiStore) != s.store || s.vlOf(vlStore) != s.vl {
		t.Fatal("a store with no names was not read by the shared readers")
	}
	if got := s.cfgOf(lokiStore); got.Labels != s.lcfg.Labels {
		t.Fatalf("cfgOf: %+v", got.Labels)
	}
	// a cluster with names gets copies that share the HTTP clients, and the shared readers are left as they are
	named := Store{Kind: cluster.LogStoreKindLoki, labels: &Labels{Cluster: "cluster", Namespace: "namespace", Pod: "pod", Container: "container"}}
	l := s.lokiOf(named)
	if l == s.store || l.http != s.store.http || l.cfg.Labels.Namespace != "namespace" || s.store.cfg.Labels.Namespace != "k8s_namespace_name" {
		t.Fatalf("copy: %+v shared: %+v", l.cfg.Labels, s.store.cfg.Labels)
	}
	vnamed := Store{Kind: cluster.LogStoreKindVictoriaLogs, labels: &Labels{Namespace: "ns"}}
	v := s.vlOf(vnamed)
	if v == s.vl || v.l == s.vl.l || v.l.http != s.vl.l.http || v.cfg.Labels.Namespace != "ns" || v.l.cfg.Labels.Namespace != "ns" || s.vl.cfg.Labels.Namespace == "ns" || s.vl.l.cfg.Labels.Namespace == "ns" {
		t.Fatalf("vl copy: %+v / %+v", v.cfg.Labels, v.l.cfg.Labels)
	}
}

func queryOf(reqs []goldenRequest, path string) string {
	for _, r := range reqs {
		if r.Path == path {
			for _, kv := range r.Query {
				if kv[0] == "query" {
					return kv[1]
				}
			}
		}
	}
	return ""
}

func TestNames_LokiScopeAndSelectionUseTheClustersNames(t *testing.T) {
	names := func(id string) *cluster.LogNames {
		if id == "self" {
			return promtailNames()
		}
		return nil
	}
	_, reqs := runNames(t, namesReads["search"], nil, names)
	if got, want := queryOf(reqs, "/loki/api/v1/query_range"), `{cluster="kubeast", namespace="apps", pod="web-0", container="app"} |= "boom"`; got != want {
		t.Errorf("search sent %s, want %s", got, want)
	}
	_, reqs = runNames(t, namesReads["query"], nil, names)
	if got := queryOf(reqs, "/loki/api/v1/query_range"); !strings.Contains(got, `cluster="kubeast"`) || !strings.Contains(got, `namespace="apps"`) || strings.Contains(got, "k8s_cluster_name") || strings.Contains(got, "k8s_namespace_name") {
		t.Errorf("query sent %s", got)
	}
	// a across-namespaces read asks for the cluster's namespace label
	s := namesSearcher(t, "http://loki.invalid", nil, names)
	eff, err := InjectMatchers(`{container="app"}`, s.cfgOf(Store{Kind: "loki", labels: s.namesFor(context.Background(), "self", "loki")}).scopeIn("kubeast", "", nil, ""))
	if err != nil || eff != `{cluster="kubeast", namespace=~".+", container="app"}` {
		t.Errorf("across namespaces: %s %v", eff, err)
	}
	_, reqs = runNames(t, namesReads["labels"], nil, names)
	if got := queryOf(reqs, "/loki/api/v1/labels"); got != `{cluster="kubeast", namespace="apps"}` {
		t.Errorf("labels sent %s", got)
	}
	// another cluster of the same install keeps the install's names
	_, reqs = runNames(t, func(s *Searcher) (interface{}, error) {
		return s.Search(context.Background(), Request{Cluster: "b", Namespace: "apps", Start: namesStart, End: namesEnd, Limit: 1})
	}, nil, names)
	if got := queryOf(reqs, "/loki/api/v1/query_range"); got != `{k8s_cluster_name="kubeast-b", k8s_namespace_name="apps"}` {
		t.Errorf("cluster b sent %s", got)
	}
}

// A line's namespace, pod and container are read from the labels the cluster's collector writes.
func TestNames_LinesAreReadByTheClustersNames(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"streams","result":[{"stream":{"namespace":"apps","pod":"web-0","container":"app","service_name":"web"},"values":[["1760443200000000000","hello"]]}]}}`))
	}))
	t.Cleanup(srv.Close)
	s := namesSearcher(t, srv.URL, nil, func(string) *cluster.LogNames { return promtailNames() })
	res, err := s.Search(context.Background(), Request{Cluster: "self", Start: namesStart, End: namesEnd, Limit: 5})
	if err != nil || len(res.Lines) != 1 {
		t.Fatalf("%v %+v", err, res)
	}
	if l := res.Lines[0]; l.Namespace != "apps" || l.Pod != "web-0" || l.Container != "app" || l.Service != "web" {
		t.Errorf("line: %+v", l)
	}
}

func TestNames_InstallStoreAndOwnStoreBoth(t *testing.T) {
	rec := &lokiRecorder{}
	srv := lokiStandIn(t, rec)
	s := namesSearcher(t, srv.URL, nil, func(string) *cluster.LogNames { return promtailNames() })
	s.OwnStore = func(_ context.Context, id string) *Store {
		if id == "own" {
			return &Store{URL: srv.URL, ClusterLabel: "kubeast-own"}
		}
		return nil
	}
	for _, id := range []string{"self", "own"} {
		if _, err := s.Search(context.Background(), Request{Cluster: id, Namespace: "apps", Start: namesStart, End: namesEnd, Limit: 1}); err != nil {
			t.Fatal(err)
		}
	}
	reqs := rec.take()
	if len(reqs) != 2 || queryOf(reqs[:1], "/loki/api/v1/query_range") != `{cluster="kubeast", namespace="apps"}` || queryOf(reqs[1:], "/loki/api/v1/query_range") != `{cluster="kubeast-own", namespace="apps"}` {
		t.Errorf("requests: %+v", reqs)
	}
}

func TestNames_PodInMetadataThreeWays(t *testing.T) {
	read := func(edit func(*Config), n *cluster.LogNames) string {
		_, reqs := runNames(t, func(s *Searcher) (interface{}, error) {
			return s.Search(context.Background(), Request{Cluster: "self", Namespace: "apps", Pod: "web-0", Start: namesStart, End: namesEnd, Limit: 1})
		}, edit, func(string) *cluster.LogNames { return n })
		return queryOf(reqs, "/loki/api/v1/query_range")
	}
	yes, no := true, false
	if got := read(nil, &cluster.LogNames{Kind: "loki", PodInMetadata: &yes}); got != `{k8s_cluster_name="kubeast", k8s_namespace_name="apps"} | k8s_pod_name="web-0"` {
		t.Errorf("on over an install that has it off: %s", got)
	}
	installOn := func(c *Config) { c.Labels.PodInMetadata = true }
	if got := read(installOn, &cluster.LogNames{Kind: "loki", PodInMetadata: &no}); got != `{k8s_cluster_name="kubeast", k8s_namespace_name="apps", k8s_pod_name="web-0"}` {
		t.Errorf("off over an install that has it on: %s", got)
	}
	if got := read(installOn, &cluster.LogNames{Kind: "loki", Namespace: "namespace"}); got != `{k8s_cluster_name="kubeast", namespace="apps"} | k8s_pod_name="web-0"` {
		t.Errorf("not given keeps the install's: %s", got)
	}
}

func TestNames_StatusLabelName(t *testing.T) {
	got, _ := runNames(t, namesReads["status"], nil, func(string) *cluster.LogNames { return promtailNames() })
	if !strings.Contains(got, `"label_name":"cluster"`) {
		t.Errorf("status: %s", got)
	}
}

// Names that would make two of the stream labels one are not taken: the install's stay.
func TestNames_CollidingNamesAreNotTaken(t *testing.T) {
	s := namesSearcher(t, "http://loki.invalid", nil, func(string) *cluster.LogNames {
		return &cluster.LogNames{Kind: "loki", Namespace: "k8s_pod_name"}
	})
	if got := s.namesFor(context.Background(), "self", "loki"); got != nil {
		t.Errorf("names: %+v", got)
	}
	if why := s.NamesIgnored(context.Background(), "self"); !strings.Contains(why, "one label") {
		t.Errorf("why: %q", why)
	}
	used := namesSearcher(t, "http://loki.invalid", nil, func(string) *cluster.LogNames { return promtailNames() })
	if why := used.NamesIgnored(context.Background(), "self"); why != "" {
		t.Errorf("names that are used are said to be ignored: %q", why)
	}
	if why := namesSearcher(t, "http://loki.invalid", nil, nil).NamesIgnored(context.Background(), "self"); why != "" {
		t.Errorf("no hook: %q", why)
	}
}

// probeLoki answers the label names of the streams a selector matches from rules, and records every read.
type probeLoki struct {
	mu    sync.Mutex
	seen  []string
	paths []string
	rules map[string][]string // the selector → the label names it answers
}

func (p *probeLoki) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("query")
	p.mu.Lock()
	p.seen = append(p.seen, q)
	p.paths = append(p.paths, r.URL.Path)
	p.mu.Unlock()
	data := p.rules[q]
	if data == nil {
		data = []string{}
	}
	_ = json.NewEncoder(w).Encode(map[string]interface{}{"status": "success", "data": data})
}

func probeSearcher(t *testing.T, p *probeLoki, edit func(*Config), names func(string) *cluster.LogNames) *Searcher {
	t.Helper()
	srv := httptest.NewServer(p)
	t.Cleanup(srv.Close)
	return namesSearcher(t, srv.URL, edit, names)
}

func TestNameProbe_StopsAtTheFirstAnswer(t *testing.T) {
	p := &probeLoki{rules: map[string][]string{`{cluster="kubeast"}`: {"cluster", "namespace", "pod", "container"}}}
	s := probeSearcher(t, p, nil, nil)
	got, err := s.NameProbe(context.Background(), "self", namesStart, namesEnd)
	if err != nil || got.Cluster != "cluster" || got.Reads != 2 || strings.Join(got.Names, ",") != "cluster,container,namespace,pod" {
		t.Fatalf("%+v %v", got, err)
	}
	if len(p.seen) != 2 || p.seen[0] != `{k8s_cluster_name="kubeast"}` || p.seen[1] != `{cluster="kubeast"}` {
		t.Errorf("reads: %v", p.seen)
	}
}

func TestNameProbe_AtMostFive(t *testing.T) {
	p := &probeLoki{}
	s := probeSearcher(t, p, func(c *Config) { c.Labels.Cluster = "my_cluster" }, nil)
	got, err := s.NameProbe(context.Background(), "self", namesStart, namesEnd)
	if err != nil || got.Reads != 5 || got.Cluster != "" || len(got.Names) != 0 || len(p.seen) != 5 {
		t.Fatalf("%+v %v reads %v", got, err, p.seen)
	}
	if p.seen[0] != `{my_cluster="kubeast"}` {
		t.Errorf("the cluster's own name is asked first: %v", p.seen)
	}
}

// Only the table's names and the cluster's registered value, quoted, and only the label list: no value, no line.
func TestNameProbe_SelectorsAreTheTableOnly(t *testing.T) {
	p := &probeLoki{}
	s := probeSearcher(t, p, func(c *Config) { c.Clusters["self"] = `a"}, {x="` }, nil)
	if _, err := s.NameProbe(context.Background(), "self", namesStart, namesEnd); err != nil {
		t.Fatal(err)
	}
	form := regexp.MustCompile(`^\{(k8s_cluster_name|cluster|cluster_name|k8s_cluster)="a\\"\}, \{x=\\""\}$`)
	for _, q := range p.seen {
		if !form.MatchString(q) {
			t.Errorf("selector %s is not the table's with the value quoted", q)
		}
	}
	if len(p.seen) != 4 {
		t.Errorf("reads: %v", p.seen)
	}
}

func TestNameProbe_NamesOnlyNoValuesPath(t *testing.T) {
	p := &probeLoki{rules: map[string][]string{`{k8s_cluster_name="kubeast"}`: {"k8s_cluster_name", "k8s_namespace_name"}}}
	s := probeSearcher(t, p, nil, nil)
	if _, err := s.NameProbe(context.Background(), "self", namesStart, namesEnd); err != nil {
		t.Fatal(err)
	}
	for _, path := range p.paths {
		if path != "/loki/api/v1/labels" {
			t.Errorf("the probe asked %s", path)
		}
	}
}

// A store that holds this cluster alone has no cluster value to ask under: the namespace label is looked for.
func TestNameProbe_AStoreOfThisClusterAloneAsksTheNamespaceLabel(t *testing.T) {
	p := &probeLoki{rules: map[string][]string{`{namespace=~".+"}`: {"namespace", "pod"}}}
	srv := httptest.NewServer(p)
	t.Cleanup(srv.Close)
	s := namesSearcher(t, "http://loki.invalid", nil, nil)
	s.OwnStore = func(_ context.Context, id string) *Store {
		if id == "own" {
			return &Store{URL: srv.URL}
		}
		return nil
	}
	got, err := s.NameProbe(context.Background(), "own", namesStart, namesEnd)
	if err != nil || got.Namespace != "namespace" || got.Cluster != "" || got.Reads != 2 {
		t.Fatalf("%+v %v", got, err)
	}
	if _, err := s.NameProbe(context.Background(), "nobody", namesStart, namesEnd); err == nil {
		t.Error("a cluster with no store was probed")
	}
}
