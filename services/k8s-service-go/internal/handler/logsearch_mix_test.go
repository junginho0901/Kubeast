package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

type mixStore struct {
	mu    sync.Mutex
	paths []string
	srv   *httptest.Server
}

func newMixStore(t *testing.T, answer http.HandlerFunc) *mixStore {
	t.Helper()
	m := &mixStore{}
	m.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		m.mu.Lock()
		m.paths = append(m.paths, r.URL.Path)
		m.mu.Unlock()
		answer(w, r)
	}))
	t.Cleanup(m.srv.Close)
	return m
}

func (m *mixStore) taken() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := m.paths
	m.paths = nil
	return out
}

// mixedHandler is a deployment whose default backend is def with cluster "other" naming a store of kind otherKind.
func mixedHandler(t *testing.T, def, otherKind string, maxBytes int64) (f *logSearchFixture, loki, vl *mixStore) {
	t.Helper()
	loki = newMixStore(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/loki/api/v1/index/stats" {
			_, _ = w.Write([]byte(`{"streams":9,"chunks":90,"entries":100000,"bytes":5368709120}`))
			return
		}
		lokiMatrix(1)(w, r)
	})
	vl = newMixStore(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"_time":"2026-12-08T01:00:00Z","_msg":"hello","k8s.namespace.name":"apps","k8s.pod.name":"web-0","k8s.container.name":"app"}` + "\n"))
	})
	cfg := logsearch.Config{
		Enabled: true, Backend: def,
		Labels:       logsearch.Labels{Cluster: "k8s_cluster_name", Namespace: "k8s_namespace_name", Pod: "k8s_pod_name", Container: "k8s_container_name"},
		Clusters:     map[string]string{"self": "kubeast"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxLines: 100, Timeout: time.Second, PerUserPerMinute: 20, QueryMaxBytes: maxBytes,
		URL: loki.srv.URL,
	}
	other := vl
	if def == "victorialogs" {
		cfg.Labels = logsearch.Labels{Cluster: "k8s.cluster.name", Namespace: "k8s.namespace.name", Pod: "k8s.pod.name", Container: "k8s.container.name"}
		cfg.URL = vl.srv.URL
		other = loki
	}
	s, err := logsearch.New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	s.OwnStore = func(_ context.Context, id string) *logsearch.Store {
		if id == "other" {
			return &logsearch.Store{URL: other.srv.URL, Kind: otherKind, ClusterLabel: "kubeast-other"}
		}
		return nil
	}
	f = &logSearchFixture{store: &memAudit{}}
	f.h = &Handler{auditStore: f.store}
	f.h.SetLogSearch(s)
	f.h.logSearchCanI = func(context.Context, string) (bool, error) { return true, nil }
	return f, loki, vl
}

func TestFeaturesNameTheKindOfTheRequestedCluster(t *testing.T) {
	for _, c := range []struct {
		name, def, otherKind string
		self, other          interface{}
		defaultBackend       interface{}
	}{
		{"loki default", "loki", "victorialogs", nil, "victorialogs", nil},
		{"victorialogs default", "victorialogs", "loki", "victorialogs", "loki", "victorialogs"},
	} {
		t.Run(c.name, func(t *testing.T) {
			f, _, _ := mixedHandler(t, c.def, c.otherKind, 0)
			for id, want := range map[string]interface{}{"self": c.self, "other": c.other} {
				got := f.h.logSearchFeature(cluster.WithID(context.Background(), cluster.ID(id)))
				if got["backend"] != want {
					t.Errorf("cluster %s: backend %v, want %v", id, got["backend"], want)
				}
				if got["defaultBackend"] != c.defaultBackend {
					t.Errorf("cluster %s: defaultBackend %v, want %v", id, got["defaultBackend"], c.defaultBackend)
				}
			}
		})
	}
}

// features.logSearch.queryMaxBytes is Loki's index: a VictoriaLogs cluster of a Loki deployment is not asked for an estimate, a Loki cluster is.
func TestQueryMaxBytesIsAskedOfLokiClustersOnly(t *testing.T) {
	f, loki, vl := mixedHandler(t, "loki", "victorialogs", 1024)
	w := f.serve(f.h.LogQLSearchNamespace, logSearchRequestAs(volumeTarget(), "self", "apps", podReader))
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "queryMaxBytes") {
		t.Fatalf("Loki cluster: %d %s", w.Code, w.Body)
	}
	if got := loki.taken(); len(got) != 1 || got[0] != "/loki/api/v1/index/stats" {
		t.Fatalf("Loki cluster asked %v", got)
	}
	if got := vl.taken(); len(got) != 0 {
		t.Fatalf("VictoriaLogs asked for a Loki cluster: %v", got)
	}
	w = f.serve(f.h.LogQLSearchNamespace, logSearchRequestAs(logqlTarget("/api/v1/namespaces/apps/logsearch/logql", `error`, "&since=1h&step=300"), "other", "apps", podReader))
	if strings.Contains(w.Body.String(), "queryMaxBytes") {
		t.Fatalf("VictoriaLogs cluster was held to the Loki estimate: %d %s", w.Code, w.Body)
	}
	if got := loki.taken(); len(got) != 0 {
		t.Fatalf("Loki asked for a VictoriaLogs cluster: %v", got)
	}
	if got := vl.taken(); len(got) == 0 {
		t.Fatalf("VictoriaLogs not asked: %d %s", w.Code, w.Body)
	}
}

// A dotted label name is a field of a VictoriaLogs store and no label of a Loki one, whichever the deployment's default.
func TestLabelNamesAreCheckedAsTheClustersKindInTheHandler(t *testing.T) {
	for _, c := range []struct {
		def, otherKind, id string
		refused            bool
	}{
		{"loki", "victorialogs", "self", true},
		{"loki", "victorialogs", "other", false},
		{"victorialogs", "loki", "self", false},
		{"victorialogs", "loki", "other", true},
	} {
		f, _, _ := mixedHandler(t, c.def, c.otherKind, 0)
		w := f.serve(f.h.LogLabelsNamespace, logSearchRequestAs("/api/v1/namespaces/apps/logsearch/labels?label=k8s.pod.name&since=1h", c.id, "apps", podReader))
		if refused := w.Code == http.StatusBadRequest; refused != c.refused {
			t.Errorf("default %s, cluster %s: %d %s", c.def, c.id, w.Code, w.Body)
		}
	}
}
