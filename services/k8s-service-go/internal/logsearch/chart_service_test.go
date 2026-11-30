package logsearch

import (
	"context"
	"net/http"
	"strings"
	"testing"
)

// features.logSearch.service is read for a cluster that names no store of its own and that features.logSearch.clusters
// does not list: through that cluster's API server, as the person, with the deployment's tenant and no cluster matcher.
func TestTheDeploymentsServiceIsReadForClustersThatNameNoStore(t *testing.T) {
	a := newAPIStandIn(t, "")
	cfg := testConfig("http://loki.invalid:3100")
	cfg.Tenant = "team-x"
	cfg.Service = "logs/https:loki-gateway:443"
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	s.OwnStore = func(_ context.Context, id string) *Store {
		if id == "own" {
			return &Store{URL: "http://own.invalid:3100", Registered: true}
		}
		return nil
	}
	s.ProxyClient = func(ctx context.Context) (string, *http.Client, error) {
		person, _ := ctx.Value(personKey{}).(string)
		return a.srv.URL, &http.Client{Transport: personTransport{person}}, nil
	}
	s.ProxyAllowed = func(_ context.Context, namespace, name string) (bool, error) {
		a.checkedName.Store(namespace + " " + name)
		return true, nil
	}

	if _, err := s.Search(asPerson(), searchOn("c")); err != nil {
		t.Fatalf("search on a cluster with no store of its own: %v", err)
	}
	seen := a.requests()
	if len(seen) != 1 {
		t.Fatalf("%d requests reached the API server, want 1", len(seen))
	}
	r := seen[0]
	if want := "/api/v1/namespaces/logs/services/https:loki-gateway:443/proxy/loki/api/v1/query_range"; r.URL.Path != want {
		t.Errorf("path %s, want %s", r.URL.Path, want)
	}
	if got := r.URL.Query().Get("query"); got != `{k8s_namespace_name="apps"}` {
		t.Errorf("query %q: each cluster's own Loki holds that cluster alone", got)
	}
	if r.Header.Get("X-Scope-OrgID") != "team-x" || r.Header.Get(personHeader) != "dev@example.com" {
		t.Errorf("tenant %q, person %q", r.Header.Get("X-Scope-OrgID"), r.Header.Get(personHeader))
	}
	if got := a.checkedName.Load(); got != "logs https:loki-gateway:443" {
		t.Errorf("access check on %q", got)
	}

	// the cluster's own store, then the deployment's URL for the clusters it lists, come first
	if store, _, ok := s.resolve(context.Background(), "own"); !ok || store.Service != nil || store.URL != "http://own.invalid:3100" {
		t.Errorf("own: %+v", store)
	}
	if store, value, ok := s.resolve(context.Background(), "b"); !ok || store.Service != nil || store.URL != cfg.URL || value != "kubeast-b" {
		t.Errorf("listed: %+v %q", store, value)
	}
	if _, _, ok := s.resolve(context.Background(), ""); ok {
		t.Error("no cluster ID resolved to a store")
	}
}

// With features.logSearch.service every registered cluster has log search; without it only the listed ones and
// those naming their own store.
func TestClustersWithLogSearchIncludeEveryClusterOnlyWithTheDeploymentsService(t *testing.T) {
	for _, c := range []struct {
		service, want string
	}{
		{"", "b,own,self"},
		{"loki/loki:3100", "b,c,d,own,self"},
	} {
		cfg := testConfig("http://loki.invalid:3100")
		cfg.Service = c.service
		s, err := New(cfg)
		if err != nil {
			t.Fatal(err)
		}
		s.OwnStoreClusters = func(context.Context) []string { return []string{"own"} }
		s.Clusters = func(context.Context) []string { return []string{"c", "d", "own", "self"} }
		if got := strings.Join(s.ClusterIDs(context.Background()), ","); got != c.want {
			t.Errorf("service %q: clusters %s, want %s", c.service, got, c.want)
		}
	}
}

func TestTheDeploymentsServiceIsReadFromTheEnvironmentAndChecked(t *testing.T) {
	t.Setenv("LOG_SEARCH_SERVICE", " loki/loki:3100 ")
	if c := LoadConfig(); c.Service != "loki/loki:3100" {
		t.Errorf("Service %q", c.Service)
	}
	cfg := testConfig("")
	cfg.Clusters = nil
	cfg.Service = "loki/loki:3100"
	if err := cfg.Validate(); err != nil {
		t.Errorf("a Service and no URL: %v", err)
	}
	for _, bad := range []string{"loki:3100", "loki/https:loki", "http://loki/loki:3100"} {
		cfg.Service = bad
		if err := cfg.Validate(); err == nil || !strings.HasPrefix(err.Error(), "LOG_SEARCH_SERVICE: ") {
			t.Errorf("%q: %v", bad, err)
		}
	}
}
