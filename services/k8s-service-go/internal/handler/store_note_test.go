package handler

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/connectioncheck"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// valuedServiceRegistry registers one cluster whose metrics stores are Services with a cluster value.
type valuedServiceRegistry struct {
	metricsRegistry
	names []string
}

// Get gives the default store as the registry's own columns too, which the reads that name no store take.
func (r valuedServiceRegistry) Get(ctx context.Context, id cluster.ID) (*cluster.Info, error) {
	info, err := r.metricsRegistry.Get(ctx, id)
	info.PrometheusService, info.PrometheusClusterLabel = "monitoring/prometheus:9090", "c1"
	return info, err
}

func (r valuedServiceRegistry) GetStores(context.Context, cluster.ID) ([]cluster.Store, error) {
	var out []cluster.Store
	for i, name := range r.names {
		out = append(out, cluster.Store{Signal: cluster.SignalMetrics, Name: name, IsDefault: i == 0, Service: "monitoring/prometheus:9090", ClusterValue: "c1"})
	}
	return out, nil
}

func valuedServiceHandler(t *testing.T, names ...string) *Handler {
	t.Helper()
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_SERVICE", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/services/prometheus:9090") || strings.HasSuffix(r.URL.Path, "/services/prometheus") {
			_, _ = io.WriteString(w, `{"apiVersion":"v1","kind":"Service","metadata":{"name":"prometheus","namespace":"monitoring"},"spec":{"ports":[{"port":9090}]}}`)
			return
		}
		_, _ = io.WriteString(w, `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"a":"b"},"values":[[1764140000,"1"]]}]}}`)
	}))
	t.Cleanup(api.Close)
	svc, err := k8s.NewService(context.Background(), valuedServiceRegistry{metricsRegistry{blob: kubeconfigOf(api.URL)}, names}, false, nil,
		k8s.ServiceOptions{QueryCacheTTL: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	return &Handler{svc: svc}
}

// The dashboards' answer of a Service store registered with a cluster value says that the value is not applied.
func TestADashboardReadOfAServiceStoreWithAValueWarns(t *testing.T) {
	h := valuedServiceHandler(t, "main")
	pool := NewQueryPool(h, QueryPoolOptions{})
	w := httptest.NewRecorder()
	pool.PrometheusQueryRange(w, logSearchRequestAs("/api/v1/prometheus/query_range?query=up&start=1764140000&end=1764140060&step=15", "c1", "", poolReader))
	if body := w.Body.String(); w.Code != http.StatusOK || !strings.Contains(body, `"warnings"`) || !strings.Contains(body, "this metrics store is a Service") {
		t.Fatalf("%d %s", w.Code, body)
	}
}

// The connection check's metrics row is a warning when a registered store is such a Service.
func TestTheConnectionCheckWarnsOfAServiceStoreWithAValue(t *testing.T) {
	h := valuedServiceHandler(t, "main", "other")
	ctx := cluster.WithID(context.Background(), "c1")
	rows := (&connCheck{h: h, ctx: ctx}).prometheusRows()
	if len(rows) != 1 || rows[0].State != connectioncheck.Warn || rows[0].Fix == nil {
		t.Fatalf("%+v", rows)
	}
}

// urlStoreRegistry registers one cluster with a metrics store by URL and no cluster value.
type urlStoreRegistry struct {
	metricsRegistry
	url string
}

func (r urlStoreRegistry) Get(ctx context.Context, id cluster.ID) (*cluster.Info, error) {
	info, err := r.metricsRegistry.Get(ctx, id)
	info.PrometheusURL = r.url
	return info, err
}

// The row of a URL store holding several clusters asks for this cluster's value, not for the fix of a Service store.
func TestTheConnectionCheckAsksForAClusterValueOfAMixedStore(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("CLUSTER_STORE_ALLOWED_HOSTS", "127.0.0.1")
	store := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"cluster":"a"},"value":[1,"1"]},{"metric":{"cluster":"b"},"value":[1,"1"]}]}}`)
	}))
	defer store.Close()
	svc, err := k8s.NewService(context.Background(), urlStoreRegistry{metricsRegistry{blob: kubeconfigOf(store.URL)}, store.URL}, false, nil,
		k8s.ServiceOptions{QueryCacheTTL: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	rows := (&connCheck{h: &Handler{svc: svc}, ctx: cluster.WithID(context.Background(), "c1")}).prometheusRows()
	if len(rows) != 1 || rows[0].State != connectioncheck.Warn || !strings.Contains(rows[0].Detail, "several clusters") ||
		rows[0].Fix == nil || rows[0].Fix.Text != "set this cluster's cluster value" {
		t.Fatalf("%+v", rows)
	}
}

// Its status says the store is shared, so the screens offer no read of the whole store.
func TestTheStatusOfAServiceStoreWithAValueSaysShared(t *testing.T) {
	h := valuedServiceHandler(t, "main")
	h.SetModulesOn("dashboards")
	w := httptest.NewRecorder()
	h.GetPrometheusStatus(w, logSearchRequestAs("/api/v1/prometheus/status", "c1", "", poolReader))
	if body := w.Body.String(); w.Code != http.StatusOK || !strings.Contains(body, `"shared":true`) {
		t.Fatalf("%d %s", w.Code, body)
	}
}

// unnamedStoreRegistry registers one cluster with a cluster value and no store, so its Prometheus is discovered.
type unnamedStoreRegistry struct{ metricsRegistry }

func (r unnamedStoreRegistry) Get(ctx context.Context, id cluster.ID) (*cluster.Info, error) {
	info, err := r.metricsRegistry.Get(ctx, id)
	info.PrometheusService, info.PrometheusURL, info.PrometheusClusterLabel = "", "", "c1"
	return info, err
}

func (r unnamedStoreRegistry) GetStores(context.Context, cluster.ID) ([]cluster.Store, error) {
	return nil, nil
}

// A discovered Service is read through the proxy as a named one is, so a cluster value marks it too.
func TestADiscoveredServiceWithAClusterValueIsShared(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_DISCOVER", "true")
	t.Setenv("PROMETHEUS_URL", "")
	t.Setenv("PROMETHEUS_SERVICE", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/api/v1/services" {
			_, _ = io.WriteString(w, `{"apiVersion":"v1","kind":"ServiceList","items":[{"metadata":{"name":"prometheus","namespace":"monitoring"},"spec":{"ports":[{"port":9090}]}}]}`)
			return
		}
		_, _ = io.WriteString(w, `{"status":"success","data":{}}`)
	}))
	t.Cleanup(api.Close)
	svc, err := k8s.NewService(context.Background(), unnamedStoreRegistry{metricsRegistry{blob: kubeconfigOf(api.URL)}}, false, nil,
		k8s.ServiceOptions{QueryCacheTTL: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{svc: svc}
	h.SetModulesOn("dashboards")
	w := httptest.NewRecorder()
	h.GetPrometheusStatus(w, logSearchRequestAs("/api/v1/prometheus/status", "c1", "", poolReader))
	if body := w.Body.String(); !strings.Contains(body, `"source":"proxy"`) || !strings.Contains(body, `"shared":true`) {
		t.Fatalf("%d %s", w.Code, body)
	}
}

// The console's two query routes carry the warning too.
func TestAConsoleReadOfAServiceStoreWithAValueWarns(t *testing.T) {
	h := valuedServiceHandler(t, "main")
	for name, read := range map[string]struct {
		serve http.HandlerFunc
		path  string
	}{
		"instant": {h.PrometheusQuery, "/api/v1/prometheus/query?query=up"},
		"range":   {h.PrometheusQueryRange, "/api/v1/prometheus/query_range?query=up&start=1764140000&end=1764140060&step=15"},
	} {
		w := httptest.NewRecorder()
		read.serve(w, logSearchRequestAs(read.path, "c1", "", poolReader))
		if body := w.Body.String(); w.Code != http.StatusOK || !strings.Contains(body, "this metrics store is a Service") {
			t.Errorf("%s: %d %s", name, w.Code, body)
		}
	}
}

// A person limited to namespaces is refused a Service store with a value only where the dashboards let them ask
// (namespaceScope); without it they are refused as before, and with no value anywhere nothing changes for them.
func TestTheServiceValueRefusalFollowsNamespaceScope(t *testing.T) {
	limited := auth.TokenPayload{UserID: "u2", Perms: poolReader.Perms, Namespaces: map[string][]string{"c1": {"shop"}}}
	const target = "/api/v1/prometheus/query_range?query=up&start=1764140000&end=1764140060&step=15"
	ask := func(h *Handler, scope bool) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		NewQueryPool(h, QueryPoolOptions{NamespaceScope: scope}).PrometheusQueryRange(w, logSearchRequestAs(target, "c1", "", limited))
		return w
	}
	h := valuedServiceHandler(t, "main")
	if w := ask(h, false); w.Code != http.StatusForbidden {
		t.Errorf("namespaceScope off: %d %s", w.Code, w.Body.String())
	}
	if w := ask(h, true); w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "is a Service with a cluster value or a tenant") {
		t.Errorf("namespaceScope on: %d %s", w.Code, w.Body.String())
	}
}
