package routes

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

type oneCluster struct{ server string }

func (oneCluster) List(context.Context) ([]cluster.Info, error) { return nil, nil }
func (oneCluster) Default(context.Context) (cluster.ID, error)  { return "alpha", nil }
func (c oneCluster) Get(_ context.Context, id cluster.ID) (*cluster.Info, error) {
	return &cluster.Info{ID: id, Mode: cluster.ModeExternal, KubeconfigBlob: `apiVersion: v1
kind: Config
clusters:
- name: c
  cluster: {server: "` + c.server + `"}
users:
- name: u
  user: {token: t}
contexts:
- name: c
  context: {cluster: c, user: u}
current-context: c
`}, nil
}

// The routes that can answer many megabytes wait at the pool's gate: while their store's answer is on its way, the
// gate holds room for it.
func TestTheQueryRoutesThatCanAnswerMuchHoldRoomAtTheGate(t *testing.T) {
	release := make(chan struct{})
	store := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/selfsubjectaccessreviews") {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"apiVersion":"authorization.k8s.io/v1","kind":"SelfSubjectAccessReview","status":{"allowed":true}}`)
			return
		}
		// the metrics and log reads, a trace search and lookup, and the profile store's two APIs
		if !strings.Contains(r.URL.Path, "query") && !strings.Contains(r.URL.Path, "/api/search") &&
			!strings.Contains(r.URL.Path, "/traces/") && !strings.Contains(r.URL.Path, "/pyroscope/") &&
			!strings.Contains(r.URL.Path, "/querier.") && !strings.Contains(r.URL.Path, "/label") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"status":"success",`)
		if strings.Contains(r.URL.Path, "/label") || strings.HasSuffix(r.URL.Path, "/query_exemplars") ||
			strings.HasSuffix(r.URL.Path, "/LabelNames") || strings.HasSuffix(r.URL.Path, "/ProfileTypes") {
			// names and exemplars past what an ordinary store sends, which is read without room
			_, _ = io.WriteString(w, strings.Repeat(" ", 1<<20))
		}
		w.(http.Flusher).Flush()
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer store.Close()
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_SERVICE", "monitoring/prometheus:9090")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("SIGNAL_LINKS", `{"mode":"auto"}`)
	t.Setenv(storeurl.AllowedHostsEnv, "127.0.0.1")
	svc, err := k8s.NewService(context.Background(), oneCluster{store.URL}, false, cache.New("", 0, 0, ""), k8s.ServiceOptions{NoInformers: true})
	if err != nil {
		t.Fatal(err)
	}
	h := handler.New(svc, config.Config{ModulesOn: []string{"dashboards"}}, nil)
	searcher, err := logsearch.New(logsearch.Config{
		Enabled: true, Backend: "loki", URL: store.URL, LogQLEnabled: true,
		Labels:       logsearch.Labels{Cluster: "cluster", Namespace: "namespace", Pod: "pod", Container: "container"},
		Clusters:     map[string]string{"alpha": "alpha"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxLines: 1000, Timeout: 5 * time.Second, PerUserPerMinute: 100,
	})
	if err != nil {
		t.Fatal(err)
	}
	h.SetLogSearch(searcher)
	traceStore, err := traces.New(traces.Config{
		Enabled: true, URL: store.URL, ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
		Clusters:     map[string]string{"alpha": "alpha"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxTraces: 20, Timeout: 5 * time.Second, PerUserPerMinute: 100,
	})
	if err != nil {
		t.Fatal(err)
	}
	h.SetTraceStore(traceStore)
	profileStore, err := profiles.New(profiles.Config{
		Enabled: true, URL: store.URL, ClusterLabel: "cluster", NamespaceLabel: "namespace", ServiceLabel: "service_name",
		Clusters:     map[string]string{"alpha": "alpha"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxNodes: 1000, Timeout: 5 * time.Second, PerUserPerMinute: 100,
	})
	if err != nil {
		t.Fatal(err)
	}
	// a flame chart is read from a Parca store alone, which the cluster registered beside the install's Pyroscope
	profileStore.OwnStores = func(context.Context, string) []profiles.NamedPlace {
		return []profiles.NamedPlace{{Name: "parca", Place: profiles.Place{Kind: profiles.KindParca, URL: store.URL, ClusterValue: "alpha"}}}
	}
	h.SetProfileStore(profileStore)
	r := chi.NewRouter()
	pool := RegisterQuery(r, h)
	for _, path := range []string{
		"/api/v1/prometheus/query_range?query=up&start=1&end=3600&step=15",
		"/api/v1/prometheus/query?query=up",
		"/api/v1/prometheus/labels",
		"/api/v1/prometheus/metrics",
		"/api/v1/prometheus/query_exemplars?query=up&start=1&end=3600&step=15",
		"/api/v1/logsearch/logql?q=" + url.QueryEscape(`{pod="p"}`),
		"/api/v1/logsearch/query?q=" + url.QueryEscape(`{pod="p"}`),
		"/api/v1/traces/search?q=" + url.QueryEscape(`{}`),
		"/api/v1/traces/trace?id=0bf92f3577b34da6a3ce929d0e0e4736",
		"/api/v1/traces/metrics?q=" + url.QueryEscape(`{}|rate()`),
		"/api/v1/logsearch/labels",
		"/api/v1/profiles/series?by=pod&type=process_cpu:cpu:nanoseconds:cpu:nanoseconds&service=api",
		"/api/v1/profiles/render?type=process_cpu:cpu:nanoseconds:cpu:nanoseconds&service=api",
		"/api/v1/profiles/top?type=process_cpu:cpu:nanoseconds:cpu:nanoseconds&service=api",
		"/api/v1/profiles/flamechart?since=5m&pod=web&source=parca&type=parca_agent:cpu:nanoseconds:cpu:nanoseconds:delta",
		"/api/v1/profiles/types",
		"/api/v1/profiles/labels",
	} {
		answered := make(chan string, 1)
		go func() {
			rec := askFor(r, []string{"*"}, http.MethodGet, path)
			answered <- rec.Body.String()
		}()
		held := false
		for !held {
			select {
			case body := <-answered:
				close(release)
				t.Fatalf("%s: answered without holding room at the gate: %.300s", path, body)
			case <-time.After(5 * time.Millisecond):
				held = pool.InFlightBytes() > 0
			}
		}
		release <- struct{}{}
		<-answered
	}
}
