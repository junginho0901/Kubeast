package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

type promStoreRegistry struct{ storeURL string }

func (promStoreRegistry) List(context.Context) ([]cluster.Info, error) { return nil, nil }
func (r promStoreRegistry) Get(_ context.Context, id cluster.ID) (*cluster.Info, error) {
	return &cluster.Info{ID: id, Mode: cluster.ModeExternal, KubeconfigBlob: middlewareKubeconfig, PrometheusURL: r.storeURL}, nil
}
func (promStoreRegistry) Default(context.Context) (cluster.ID, error) { return "c", nil }

// The six Prometheus routes, a limited grant and a fake store behind a real service: with the switch off every route
// refuses before the store is asked; on, the four reads that can be narrowed answer and send the store only queries that
// hold the grant's matcher, and rules and targets stay refused.
func TestPrometheusRoutesGateAGrantLimitedToNamespaces(t *testing.T) {
	var mu sync.Mutex
	var asked []string
	store := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		asked = append(asked, r.URL.Path+"?"+r.URL.RawQuery)
		mu.Unlock()
		data := `[]`
		switch r.URL.Path {
		case "/api/v1/query":
			data = `{"resultType":"vector","result":[]}`
		case "/api/v1/query_range":
			data = `{"resultType":"matrix","result":[]}`
		case "/api/v1/metadata":
			data = `{}`
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"success","data":` + data + `}`))
	}))
	defer store.Close()
	t.Setenv("PROMETHEUS_ENABLED", "")
	t.Setenv("CLUSTER_STORE_ALLOWED_HOSTS", "127.0.0.1")
	svc, err := k8s.NewService(context.Background(), promStoreRegistry{storeURL: store.URL}, false, nil, k8s.ServiceOptions{})
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{svc: svc}
	limited := auth.TokenPayload{UserID: "u3", Perms: auth.PermissionMatrix{"*": {"resource.pod.read"}},
		Roles: map[string]string{"c": "Read"}, Namespaces: map[string][]string{"c": {"shop", "cart"}}}
	routes := []struct {
		target   string
		read     http.HandlerFunc
		narrowed bool
	}{
		{"/api/v1/prometheus/query?query=up", h.PrometheusQuery, true},
		{"/api/v1/prometheus/query_range?query=up", h.PrometheusQueryRange, true},
		{"/api/v1/prometheus/metrics", h.PrometheusMetrics, true},
		{"/api/v1/prometheus/labels?label=namespace", h.PrometheusLabels, true},
		{"/api/v1/prometheus/rules", h.PrometheusRules, false},
		{"/api/v1/prometheus/targets", h.PrometheusTargets, false},
	}
	for _, on := range []string{"", "true"} {
		t.Setenv("PROMETHEUS_NAMESPACE_SCOPED_READS", on)
		for _, rt := range routes {
			mu.Lock()
			asked = nil
			mu.Unlock()
			w := httptest.NewRecorder()
			rt.read(w, logSearchRequestAs(rt.target, "c", "", limited))
			wantPass := on == "true" && rt.narrowed
			if wantPass && w.Code != http.StatusOK {
				t.Errorf("switch on, %s: %d %s", rt.target, w.Code, w.Body)
			}
			if !wantPass {
				if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "limited to namespaces (shop, cart)") {
					t.Errorf("switch %q, %s: %d %s", on, rt.target, w.Code, w.Body)
				}
				if len(asked) != 0 {
					t.Errorf("switch %q, %s: the store was asked %v", on, rt.target, asked)
				}
				continue
			}
			if len(asked) == 0 {
				t.Errorf("%s: the store was not asked", rt.target)
			}
			for _, a := range asked {
				if strings.Contains(a, "match") || strings.Contains(a, "query") {
					if !strings.Contains(a, "namespace") {
						t.Errorf("%s: the store was asked without the grant: %s", rt.target, a)
					}
				}
			}
		}
	}
}
