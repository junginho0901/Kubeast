package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// The deployment-wide store takes PROMETHEUS_TENANT; a store a cluster registers keeps its own settings: its own
// tenant (prometheus_tenant), none when it has none, never the deployment-wide one.
func TestExternalFromInfo_TheDeploymentWideStoresTenant(t *testing.T) {
	t.Setenv("PROMETHEUS_URL", "http://mimir.monitoring.svc:8080/prometheus/")
	t.Setenv("PROMETHEUS_AUTH_HEADER", "")
	t.Setenv("PROMETHEUS_TENANT", " team-a ")
	if e := externalFromInfo(cluster.Info{PrometheusClusterLabel: "alpha"}); e == nil || e.tenant != "team-a" || e.baseURL != "http://mimir.monitoring.svc:8080/prometheus" {
		t.Fatalf("deployment-wide store %+v", e)
	}
	if e := externalFromInfo(cluster.Info{PrometheusURL: "https://own.example.com"}); e == nil || e.tenant != "" {
		t.Fatalf("a registered store borrowed the deployment-wide tenant: %+v", e)
	}
	if e := externalFromInfo(cluster.Info{PrometheusURL: "https://own.example.com", PrometheusTenant: " team-b "}); e == nil || e.tenant != "team-b" || !e.registered {
		t.Fatalf("a registered store with its own tenant: %+v", e)
	}
	// a cluster's tenant goes with its own URL only: without one the deployment-wide store keeps its own tenant
	if e := externalFromInfo(cluster.Info{PrometheusTenant: "team-b"}); e == nil || e.tenant != "team-a" || e.registered {
		t.Fatalf("a cluster tenant without its URL: %+v", e)
	}
	t.Setenv("PROMETHEUS_TENANT", "")
	if e := externalFromInfo(cluster.Info{}); e == nil || e.tenant != "" {
		t.Fatalf("no tenant set: %+v", e)
	}
}

// Grafana Mimir with multi-tenancy on, its default, refuses a request without X-Scope-OrgID. With a tenant the health
// check and the queries carry it; without one nothing is sent, so a store that does not take the header sees the same
// requests as before.
func TestPromExternal_SendsTheTenantHeaderOnlyWhenSet(t *testing.T) {
	var mu sync.Mutex
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		org, present := r.Header["X-Scope-Orgid"]
		mu.Lock()
		if present {
			got = append(got, r.URL.Path+" "+org[0])
		} else {
			got = append(got, r.URL.Path+" -")
		}
		mu.Unlock()
		if !present {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte("no org id"))
			return
		}
		switch r.URL.Path {
		case "/-/healthy":
			w.WriteHeader(http.StatusNotFound)
		case "/api/v1/query":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[{"metric":{},"value":[1,"1"]}]}}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	ctx := context.Background()
	s := &Service{}

	with := &promExternal{baseURL: srv.URL, tenant: "team-a|team-b"}
	if ok, msg := with.healthy(ctx); !ok {
		t.Fatalf("with a tenant: unhealthy %q", msg)
	}
	if res, err := s.prometheusExternal(ctx, with, "/api/v1/query?query=up"); err != nil || len(res) != 1 {
		t.Fatalf("with a tenant: %v %v", res, err)
	}
	without := &promExternal{baseURL: srv.URL}
	if ok, _ := without.healthy(ctx); ok {
		t.Fatal("without a tenant Mimir's 401 must read unhealthy")
	}
	mu.Lock()
	defer mu.Unlock()
	want := []string{"/-/healthy team-a|team-b", "/api/v1/query team-a|team-b", "/api/v1/query team-a|team-b", "/-/healthy -"}
	if len(got) != len(want) {
		t.Fatalf("requests %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("request %d = %q, want %q", i, got[i], want[i])
		}
	}
}
