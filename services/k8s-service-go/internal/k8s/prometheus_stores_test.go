package k8s

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// countingStore answers an instant query with one series and counts the reads it took, with the tenant header of the
// last one.
type countingStore struct {
	mu     sync.Mutex
	reads  int
	tenant string
	match  string
}

func (c *countingStore) server(t *testing.T) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c.mu.Lock()
		c.reads++
		c.tenant = r.Header.Get("X-Scope-OrgID")
		c.match = r.URL.Query().Get("query")
		c.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[{"metric":{"job":"x"},"value":[1700000000,"1"]}]}}`))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func (c *countingStore) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.reads
}

func twoStoreService(t *testing.T, def, other *countingStore) *Service {
	t.Helper()
	t.Setenv("PROMETHEUS_ENABLED", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_TENANT", "install-tenant")
	s := &Service{promQ: newPromQueryCache(0)}
	otherURL := other.server(t).URL
	defURL := def.server(t).URL
	stores := promStoresOf("c1", []cluster.Store{
		{Signal: cluster.SignalMetrics, Name: "default", Kind: "prometheus", URL: defURL, IsDefault: true},
		{Signal: cluster.SignalMetrics, Name: "mimir", Kind: "prometheus", URL: otherURL, Tenant: "team-a", ClusterValue: "alpha"},
	})
	for _, n := range stores {
		n.ext.registered = false // the fake stores listen on the loopback, which a registered address may not be
	}
	s.defaultBundle.Store(&clientBundle{prom: &promCache{}, promExt: &promExternal{baseURL: defURL}, promStores: stores})
	return s
}

// A read that names a metrics store reads that store, with its own tenant and cluster label (never the install's
// PROMETHEUS_TENANT); a read that names none reads the cluster's default store, which the old columns hold.
func TestAReadThatNamesAMetricsStoreReadsThatStoreAlone(t *testing.T) {
	def, other := &countingStore{}, &countingStore{}
	s := twoStoreService(t, def, other)
	ctx := context.Background()

	if _, err := s.PrometheusQuery(ctx, "up"); err != nil {
		t.Fatal(err)
	}
	if def.count() != 1 || other.count() != 0 {
		t.Fatalf("an unnamed read: default %d, other %d", def.count(), other.count())
	}
	if _, err := s.PrometheusQuery(WithPromSource(ctx, "mimir"), "up"); err != nil {
		t.Fatal(err)
	}
	if def.count() != 1 || other.count() != 1 {
		t.Fatalf("a read of mimir: default %d, other %d", def.count(), other.count())
	}
	if other.tenant != "team-a" {
		t.Errorf("the store's tenant header = %q, want its own", other.tenant)
	}
	if !strings.Contains(other.match, `cluster="alpha"`) {
		t.Errorf("the store's cluster label did not narrow the query: %q", other.match)
	}
	// an empty name and the install's name are the default resolution
	for _, name := range []string{"", cluster.InstallStoreName} {
		before := other.count()
		if _, err := s.PrometheusQuery(WithPromSource(ctx, name), "up2"); err != nil {
			t.Fatal(err)
		}
		if other.count() != before {
			t.Errorf("source %q read the other store", name)
		}
	}
}

// A name the cluster has no metrics store of reads nothing, and says which stores it has.
func TestAMissingMetricsStoreReadsNothingAndListsTheOnesThereAre(t *testing.T) {
	def, other := &countingStore{}, &countingStore{}
	s := twoStoreService(t, def, other)
	ctx := WithPromSource(context.Background(), "nope")
	if s.PrometheusAvailable(ctx) {
		t.Error("a store the cluster does not have is available")
	}
	if res, err := s.PrometheusQuery(ctx, "up"); err != nil || res != nil {
		t.Errorf("read = %v, %v; want nothing", res, err)
	}
	if def.count()+other.count() != 0 {
		t.Errorf("a missing store was answered by another: %d reads", def.count()+other.count())
	}
	var missing *PromSourceMissingError
	err := s.PromSourceProblem(context.Background(), "nope")
	if !errors.As(err, &missing) || strings.Join(missing.Have, ",") != "default,mimir" || !strings.Contains(err.Error(), "default, mimir") {
		t.Fatalf("PromSourceProblem = %v", err)
	}
	for _, ok := range []string{"", cluster.InstallStoreName, "mimir", "default"} {
		if err := s.PromSourceProblem(context.Background(), ok); err != nil {
			t.Errorf("source %q: %v", ok, err)
		}
	}
}

// The cache and sharing key of a read carries the store name, so two stores asked the same query never share an answer.
func TestTwoMetricsStoresAskedTheSameQueryEachReadTheirOwn(t *testing.T) {
	def, other := &countingStore{}, &countingStore{}
	s := twoStoreService(t, def, other)
	for i := 0; i < 2; i++ {
		for _, name := range []string{"", "mimir"} {
			if _, err := s.PrometheusQuery(WithPromSource(context.Background(), name), "sum(up)"); err != nil {
				t.Fatal(err)
			}
		}
	}
	if def.count() < 1 || other.count() < 1 {
		t.Errorf("each store reads for itself: default %d, other %d", def.count(), other.count())
	}
}

func TestPromStoresOfReadsAddressesAndLeavesOutWhatCannotBeRead(t *testing.T) {
	t.Setenv("PROMETHEUS_TENANT", "install-tenant")
	got := promStoresOf("c1", []cluster.Store{
		{Signal: cluster.SignalMetrics, Name: "u", Kind: "prometheus", URL: "https://prom.example/", AuthHeader: "Bearer x", IsDefault: true},
		{Signal: cluster.SignalMetrics, Name: "s", Kind: "prometheus", Service: "monitoring/prom:9090"},
		{Signal: cluster.SignalMetrics, Name: "bad", Kind: "prometheus", Service: "no-slash"},
		{Signal: cluster.SignalMetrics, Name: "none", Kind: "prometheus"},
		{Signal: cluster.SignalLogs, Name: "logs", Kind: "loki", URL: "https://loki.example"},
	})
	if len(got) != 2 || got[0].Name != "u" || got[1].Name != "s" {
		t.Fatalf("stores = %+v", got)
	}
	if got[0].ext == nil || got[0].ext.baseURL != "https://prom.example" || got[0].ext.authHeader != "Bearer x" || got[0].ext.tenant != "" || !got[0].ext.registered {
		t.Errorf("the URL store: %+v", got[0].ext)
	}
	if got[1].svc == nil || got[1].svc.Namespace != "monitoring" || got[1].svc.Name != "prom" || got[1].source().proxy == nil {
		t.Errorf("the Service store: %+v", got[1].svc)
	}
}

func TestPromStoresListTheDefaultFirstAndSayWhichAreShared(t *testing.T) {
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{promStores: promStoresOf("c1", []cluster.Store{
		{Signal: cluster.SignalMetrics, Name: "b", Kind: "prometheus", URL: "https://b.example", ClusterValue: "alpha"},
		{Signal: cluster.SignalMetrics, Name: "a", Kind: "prometheus", URL: "https://a.example"},
		{Signal: cluster.SignalMetrics, Name: "z", Kind: "prometheus", URL: "https://z.example", IsDefault: true, DisplayName: "Main"},
	})})
	got := s.PromStores(context.Background())
	if len(got) != 3 || got[0].Name != "z" || got[1].Name != "a" || got[2].Name != "b" {
		t.Fatalf("stores = %+v", got)
	}
	if got[0].DisplayName != "Main" || got[0].Shared || got[1].Shared || !got[2].Shared {
		t.Errorf("flags = %+v", got)
	}
}

// A name that only another cluster's metrics store has reads nothing on this cluster: it is not found there, and no read
// reaches the other cluster's store (each cluster's stores live on its own bundle).
func TestAMetricsStoreNameOfAnotherClusterReadsNothingHere(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	c1Def, c2Def, c2Own := &countingStore{}, &countingStore{}, &countingStore{}
	c1URL, c2URL, c2OwnURL := c1Def.server(t).URL, c2Def.server(t).URL, c2Own.server(t).URL
	bundle := func(id cluster.ID, stores ...cluster.Store) *clientBundle {
		named := promStoresOf(id, stores)
		for _, n := range named {
			n.ext.registered = false // the fake stores listen on the loopback
		}
		return &clientBundle{id: id, promStores: named}
	}
	s := &Service{promQ: newPromQueryCache(0)}
	s.pool().Add("c1", bundle("c1", cluster.Store{Signal: cluster.SignalMetrics, Name: "default", Kind: "prometheus", URL: c1URL, IsDefault: true}))
	s.pool().Add("c2", bundle("c2",
		cluster.Store{Signal: cluster.SignalMetrics, Name: "default", Kind: "prometheus", URL: c2URL, IsDefault: true},
		cluster.Store{Signal: cluster.SignalMetrics, Name: "mimir", Kind: "prometheus", URL: c2OwnURL}))

	c1 := WithPromSource(cluster.WithID(context.Background(), "c1"), "mimir")
	if s.PrometheusAvailable(c1) {
		t.Error("c1 answers for a store only c2 has")
	}
	if res, err := s.PrometheusQuery(c1, "up"); err != nil || res != nil {
		t.Errorf("read = %v, %v; want nothing", res, err)
	}
	var missing *PromSourceMissingError
	if err := s.PromSourceProblem(c1, "mimir"); !errors.As(err, &missing) || strings.Join(missing.Have, ",") != "default" {
		t.Errorf("PromSourceProblem = %v, want a missing store with the c1 stores only", err)
	}
	if n := c1Def.count() + c2Def.count() + c2Own.count(); n != 0 {
		t.Errorf("%d reads reached a store", n)
	}
	c2 := WithPromSource(cluster.WithID(context.Background(), "c2"), "mimir")
	if _, err := s.PrometheusQuery(c2, "up"); err != nil || c2Own.count() != 1 {
		t.Errorf("c2 reads its own store: err %v, reads %d", err, c2Own.count())
	}
}
