package traces

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	pkgcluster "github.com/junginho0901/kubeast/services/pkg/cluster"
)

func namesStore(t *testing.T, url, backend string, names *pkgcluster.TraceNames) *Store {
	t.Helper()
	s, err := New(Config{Enabled: true, Backend: backend, URL: url, ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
		Clusters:     map[string]string{"self": "kubeast"},
		DefaultRange: time.Hour, MaxRange: 72 * time.Hour, MaxTraces: 20, Timeout: 2 * time.Second, PerUserPerMinute: 1000})
	if err != nil {
		t.Fatal(err)
	}
	if names != nil {
		s.Names = func(context.Context, string) *pkgcluster.TraceNames { return names }
	}
	return s
}

// a Tempo that records the TraceQL of each read and answers from rules: the filter → the resource tags
type recordingTempo struct {
	mu    sync.Mutex
	seen  []string
	rules map[string][]string
	// searchBody is the answer of /api/search
	searchBody string
}

func (r *recordingTempo) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	q := req.URL.Query().Get("q")
	r.mu.Lock()
	r.seen = append(r.seen, q)
	r.mu.Unlock()
	if strings.HasSuffix(req.URL.Path, "/search/tags") {
		tags := r.rules[q]
		if tags == nil {
			tags = []string{}
		}
		out := `{"scopes":[{"name":"resource","tags":[`
		for i, tg := range tags {
			if i > 0 {
				out += ","
			}
			out += `"` + tg + `"`
		}
		_, _ = w.Write([]byte(out + `]}]}`))
		return
	}
	if r.searchBody != "" && req.URL.Path == "/api/search" {
		_, _ = w.Write([]byte(r.searchBody))
		return
	}
	_, _ = w.Write([]byte(`{"traces":[]}`))
}

func TestNames_TraceScopeUsesTheClustersAttributes(t *testing.T) {
	rec := &recordingTempo{}
	srv := httptest.NewServer(rec)
	t.Cleanup(srv.Close)
	s := namesStore(t, srv.URL, "", &pkgcluster.TraceNames{Cluster: "cluster", Namespace: "namespace"})
	if _, err := s.Search(context.Background(), Scope{Cluster: "self", Namespace: "apps"}, "{}", time.Now().Add(-time.Hour), time.Now(), 5, 3); err != nil {
		t.Fatal(err)
	}
	if len(rec.seen) != 1 || rec.seen[0] != `{ resource.cluster = "kubeast" && resource.namespace = "apps" }` {
		t.Fatalf("sent %q", rec.seen)
	}
	cl, ns, v := s.AttributesOf(context.Background(), "self")
	if cl != "cluster" || ns != "namespace" || v != "kubeast" {
		t.Errorf("AttributesOf: %s %s %s", cl, ns, v)
	}
	// the install's own reader and configuration are not changed by a cluster that names others
	if s.tempo.cfg.ClusterAttribute != "k8s.cluster.name" || s.cfg.NamespaceAttribute != "k8s.namespace.name" {
		t.Errorf("the shared configuration moved: %+v", s.tempo.cfg)
	}
}

// A cluster's own store is read by the cluster's names too, and the trace a read by ID keeps is checked by them.
func TestNames_HiddenSpansCheckedByTheClustersAttributes(t *testing.T) {
	s := namesStore(t, "http://tempo.invalid", "", &pkgcluster.TraceNames{Cluster: "cluster", Namespace: "namespace"})
	s.OwnStore = func(_ context.Context, id string) *Place {
		return &Place{Kind: BackendTempo, URL: "http://own.invalid", ClusterValue: "kubeast-own"}
	}
	rd, m, attrs, err := s.scoped(context.Background(), Scope{Cluster: "own", Namespace: "apps"})
	if err != nil {
		t.Fatal(err)
	}
	if rd.tempo.cfg.ClusterAttribute != "cluster" || rd.tempo.cfg.NamespaceAttribute != "namespace" || rd.value != "kubeast-own" {
		t.Errorf("reader: %+v", rd.tempo.cfg)
	}
	q, _ := InjectScope("{}", m)
	if q != `{ resource.cluster = "kubeast-own" && resource.namespace = "apps" }` {
		t.Errorf("filter %s", q)
	}
	if strings.Join(attrs["namespace"], ",") != "apps" || strings.Join(attrs["cluster"], ",") != "kubeast-own" || len(attrs) != 2 {
		t.Errorf("attrs: %v", attrs)
	}
}

// A cluster's own store gives its own value of the cluster attribute (the connection check's snippet says it).
func TestNames_AttributesOfAnOwnStoreGiveItsValue(t *testing.T) {
	s := namesStore(t, "http://tempo.invalid", "", nil)
	s.OwnStore = func(_ context.Context, id string) *Place {
		if id != "own" {
			return nil
		}
		return &Place{Kind: BackendTempo, URL: "http://own.invalid", ClusterValue: "kubeast-own"}
	}
	if cl, ns, v := s.AttributesOf(context.Background(), "own"); cl != "k8s.cluster.name" || ns != "k8s.namespace.name" || v != "kubeast-own" {
		t.Errorf("%s %s %s", cl, ns, v)
	}
	if _, _, v := s.AttributesOf(context.Background(), "nobody"); v != "" {
		t.Errorf("a cluster with no store has the value %q", v)
	}
}

// No names, names that are the install's, and a hook that gives none: the same reader and the same scope as before.
func TestNames_EmptyTheScopeIsTheBytesItWas(t *testing.T) {
	plain := namesStore(t, "http://tempo.invalid", "", nil)
	wantM, wantA := plain.scopeOf("kubeast", Scope{Cluster: "self", Namespace: "apps"})
	for label, names := range map[string]*pkgcluster.TraceNames{
		"empty":       {},
		"the install": {Cluster: "k8s.cluster.name", Namespace: "k8s.namespace.name"},
	} {
		s := namesStore(t, "http://tempo.invalid", "", names)
		rd, m, a, err := s.scoped(context.Background(), Scope{Cluster: "self", Namespace: "apps"})
		if err != nil || rd.tempo != s.tempo {
			t.Errorf("%s: the shared reader was not used (%v)", label, err)
		}
		if len(m) != len(wantM) || m[0].Attribute != wantM[0].Attribute || m[0].Value != wantM[0].Value || m[1].Attribute != wantM[1].Attribute || m[1].Value != wantM[1].Value || len(a) != len(wantA) {
			t.Errorf("%s: scope %v %v", label, m, a)
		}
	}
	s := namesStore(t, "http://tempo.invalid", "", nil)
	if rd, _ := s.at(context.Background(), "self"); rd.tempo != s.tempo {
		t.Error("a store with no hook copied its reader")
	}
	// two names that are one would match the wrong spans: the install's stay
	same := namesStore(t, "http://tempo.invalid", "", &pkgcluster.TraceNames{Cluster: "k8s.namespace.name"})
	if rd, _ := same.at(context.Background(), "self"); rd.tempo != same.tempo {
		t.Error("a cluster attribute equal to the namespace's was taken")
	}
}

func TestAttributeProbe_TempoOnly(t *testing.T) {
	// the spans carry the cluster under "cluster"; the tag list is not asked at all (it may say anything)
	rec := &recordingTempo{searchBody: `{"traces":[{"traceID":"1","spanSets":[{"matched":1,"spans":[{"spanID":"2","startTimeUnixNano":"1","durationNanos":"1","attributes":[` +
		`{"key":"cluster","value":{"stringValue":"kubeast"}},{"key":"resource.namespace","value":{"stringValue":"apps"}}]}]}]},` +
		`{"traceID":"3","spanSets":[{"matched":1,"spans":[{"spanID":"4","startTimeUnixNano":"1","durationNanos":"1","attributes":[` +
		`{"key":"cluster","value":{"stringValue":"other"}},{"key":"k8s.namespace.name","value":{"stringValue":"x"}}]}]}]}]}`}
	srv := httptest.NewServer(rec)
	t.Cleanup(srv.Close)
	s := namesStore(t, srv.URL, "", nil)
	ns := []string{"k8s.namespace.name", "namespace", "k8s.namespace"}
	got, err := s.AttributeProbe(context.Background(), "self", ns, time.Now().Add(-time.Hour), time.Now())
	if err != nil || got.Cluster != "cluster" || got.Reads != 1 || strings.Join(got.Names, ",") != "cluster,namespace" {
		t.Fatalf("%+v %v", got, err)
	}
	want := `{ resource.k8s.cluster.name = "kubeast" || resource.cluster = "kubeast" || resource.k8s.cluster = "kubeast" } | select(resource.k8s.cluster.name, resource.cluster, resource.k8s.cluster, resource.k8s.namespace.name, resource.namespace, resource.k8s.namespace)`
	if len(rec.seen) != 1 || rec.seen[0] != want {
		t.Errorf("reads: %q", rec.seen)
	}
	// nothing under any of the names: one read, none found
	none := &recordingTempo{}
	srv2 := httptest.NewServer(none)
	t.Cleanup(srv2.Close)
	got, err = namesStore(t, srv2.URL, "", &pkgcluster.TraceNames{Cluster: "my.cluster"}).AttributeProbe(context.Background(), "self", ns, time.Now().Add(-time.Hour), time.Now())
	if err != nil || got.Cluster != "" || got.Reads != 1 || len(none.seen) != 1 || !strings.HasPrefix(none.seen[0], `{ resource.my.cluster = "kubeast" || `) {
		t.Errorf("%+v %v %q", got, err, none.seen)
	}
	// another kind of store has other tag paths: not asked
	j := namesStore(t, "http://jaeger.invalid", BackendJaeger, nil)
	if _, err := j.AttributeProbe(context.Background(), "self", ns, time.Now().Add(-time.Hour), time.Now()); !errors.Is(err, ErrNotServed) {
		t.Errorf("jaeger: %v", err)
	}
	if _, err := s.AttributeProbe(context.Background(), "nobody", ns, time.Now().Add(-time.Hour), time.Now()); !errors.Is(err, ErrNotConfigured) {
		t.Errorf("unknown cluster: %v", err)
	}
}

// attributeSampleQuery quotes the value and takes only attribute names a resource attribute can be.
func TestAttributeSampleQuery(t *testing.T) {
	q, err := attributeSampleQuery([]string{"c1", "c2"}, `a"}b`, []string{"n1", "c1"})
	if err != nil || q != `{ resource.c1 = "a\"}b" || resource.c2 = "a\"}b" } | select(resource.c1, resource.c2, resource.n1)` {
		t.Errorf("%q %v", q, err)
	}
	for name, args := range map[string]struct {
		c []string
		v string
		n []string
	}{
		"bad cluster name":   {[]string{"a b"}, "v", nil},
		"brace in name":      {[]string{"a}"}, "v", nil},
		"bad namespace name": {[]string{"a"}, "v", []string{"x) | {"}},
		"empty value":        {[]string{"a"}, "", nil},
		"no cluster name":    {nil, "v", nil},
	} {
		if _, err := attributeSampleQuery(args.c, args.v, args.n); !errors.Is(err, ErrInvalidTraceQL) {
			t.Errorf("%s: %v", name, err)
		}
	}
}
