package k8s

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// rowsRegistry is a registry that also lists the stores each cluster registered.
type rowsRegistry struct {
	*mockRegistry
	rows map[cluster.ID][]cluster.Store
}

func (r *rowsRegistry) ListStores(_ context.Context, id cluster.ID) ([]cluster.Store, error) {
	return r.rows[id], nil
}

// logSearcherOf is the searcher of the install's environment with the service's refusal attached as main does.
func logSearcherOf(t *testing.T, s *Service) *logsearch.Searcher {
	t.Helper()
	sr, err := logsearch.New(logsearch.LoadConfig())
	if err != nil {
		t.Fatal(err)
	}
	sr.OwnStore = s.LogStore
	sr.OwnStoreClusters = s.LogStoreClusters
	s.AttachSharedRefusal(sr)
	return sr
}

func logsOf(t *testing.T, sr *logsearch.Searcher, id string) error {
	t.Helper()
	_, err := sr.Labels(context.Background(), logsearch.LabelsRequest{Cluster: id, Start: time.Now().Add(-time.Hour), End: time.Now()})
	return err
}

func logClusters(url string, labels map[cluster.ID]string) *mockRegistry {
	reg := &mockRegistry{def: "c1", clusters: map[cluster.ID]cluster.Info{}}
	for id, label := range labels {
		info := extCluster(id)
		info.LogSearchURL, info.LogSearchClusterLabel = url, label
		reg.clusters[id] = info
	}
	return reg
}

func setLogInstall(t *testing.T, url, clusters string, label *string) {
	t.Helper()
	t.Setenv("LOG_SEARCH_ENABLED", "true")
	t.Setenv("LOG_SEARCH_URL", url)
	t.Setenv("LOG_SEARCH_CLUSTERS", clusters)
	t.Setenv("LOG_SEARCH_TENANT", "")
	if label != nil {
		t.Setenv("LOG_SEARCH_LABEL_CLUSTER", *label)
	}
}

// The install's store is read by c1 and c2 by their values; c3 registers the same address without a value and without
// the install's address being written in its own settings by anyone else: c3 is refused, c1 is not.
func TestALogStoreAtTheInstallAddressSharedWithAClusterWithoutAValueIsNotRead(t *testing.T) {
	const addr = "http://loki.invalid:3100"
	setLogInstall(t, addr, "c1=c1,c2=c2", nil)
	reg := logClusters("", nil)
	for _, id := range []cluster.ID{"c1", "c2", "c3"} {
		reg.clusters[id] = extCluster(id)
	}
	c3 := reg.clusters["c3"]
	c3.LogSearchURL = addr + "/"
	reg.clusters["c3"] = c3
	s := newTestService(t, reg)
	sr := logSearcherOf(t, s)

	if err := logsOf(t, sr, "c3"); !errors.Is(err, cluster.ErrSharedStoreNoValue) {
		t.Fatalf("c3 has no value and the install's clusters read the store: %v", err)
	}
	if err := logsOf(t, sr, "c1"); errors.Is(err, cluster.ErrSharedStoreNoValue) {
		t.Fatalf("c1 names itself in the store: %v", err)
	}
}

// The clusters the install lists read its store (?source=install, or by default) even when each has a store of its own: c3
// with no value at the install's address is refused.
func TestAClusterListedByTheInstallIsAReaderOfItsStoreWhateverStoreItAlsoHas(t *testing.T) {
	const addr = "http://loki.invalid:3100"
	setLogInstall(t, addr, "c1=c1,c2=c2", nil)
	reg := logClusters("", nil)
	for id, own := range map[cluster.ID]string{"c1": "http://own1.invalid:3100", "c2": "http://own2.invalid:3100", "c3": addr} {
		info := extCluster(id)
		info.LogSearchURL = own
		reg.clusters[id] = info
	}
	s := newTestService(t, reg)
	if err := logsOf(t, logSearcherOf(t, s), "c3"); !errors.Is(err, cluster.ErrSharedStoreNoValue) {
		t.Fatalf("c3 with no value at the install's address, c1 and c2 with stores of their own: %v", err)
	}
}

// A store with no cluster label holds one cluster: the install's single cluster reads it without a matcher, so a second
// cluster at the same address, with a value or not, is refused for the first and for itself.
func TestASingleClusterInstallStoreWithoutALabelIsNotReadOnceAnotherClusterIsAtItsAddress(t *testing.T) {
	const addr = "http://loki.invalid:3100"
	empty := ""
	setLogInstall(t, addr, "c1", &empty)
	reg := &mockRegistry{def: "c1", clusters: map[cluster.ID]cluster.Info{"c1": extCluster("c1"), "c2": extCluster("c2")}}
	c2 := reg.clusters["c2"]
	c2.LogSearchURL, c2.LogSearchClusterLabel = addr, "c2"
	reg.clusters["c2"] = c2
	s := newTestService(t, reg)
	sr := logSearcherOf(t, s)

	for _, id := range []string{"c1", "c2"} {
		if err := logsOf(t, sr, id); !errors.Is(err, cluster.ErrSharedStoreNoValue) {
			t.Errorf("%s reads a store with no cluster label that another cluster reads too: %v", id, err)
		}
	}
}

// A value is no condition when the install has no cluster label: two clusters with values in one such store are both refused,
// and one alone is read.
func TestAValueWithoutALabelNameIsNoConditionOnTheRead(t *testing.T) {
	const addr = "http://loki.invalid:3100"
	empty := ""
	setLogInstall(t, "", "", &empty)
	reg := logClusters(addr, map[cluster.ID]string{"c2": "c2", "c3": "c3"})
	s := newTestService(t, reg)
	sr := logSearcherOf(t, s)
	for _, id := range []string{"c2", "c3"} {
		if err := logsOf(t, sr, id); !errors.Is(err, cluster.ErrSharedStoreNoValue) {
			t.Errorf("%s has a value but the store has no label to carry it: %v", id, err)
		}
	}

	alone := newTestService(t, logClusters(addr, map[cluster.ID]string{"c2": "c2"}))
	if err := logsOf(t, logSearcherOf(t, alone), "c2"); errors.Is(err, cluster.ErrSharedStoreNoValue) {
		t.Errorf("a cluster alone in the store was refused: %v", err)
	}
}

// What a cluster registered as a store row (not its columns) counts as its read of the store.
func TestARegisteredLogStoreRowCountsAsAReadOfTheStore(t *testing.T) {
	const addr = "http://loki.invalid:3100"
	setLogInstall(t, "", "", nil)
	reg := &rowsRegistry{
		mockRegistry: logClusters("", nil),
		rows: map[cluster.ID][]cluster.Store{
			"c1": {{ClusterID: "c1", Signal: cluster.SignalLogs, Name: "app", URL: addr, ClusterValue: "c1", IsDefault: true}},
		},
	}
	reg.clusters["c1"], reg.clusters["c2"] = extCluster("c1"), extCluster("c2")
	s := newTestService(t, reg)

	// the only place that says c1 reads the address is its row
	if err := s.LogStoreSharedRefusal(context.Background(), "c2", "", addr, "", false); !errors.Is(err, cluster.ErrSharedStoreNoValue) {
		t.Fatalf("c2 with no value at the address of c1's row: %v", err)
	}
	if err := s.LogStoreSharedRefusal(context.Background(), "c2", "", "http://other.invalid:3100", "", false); err != nil {
		t.Fatalf("c2 at an address no row names: %v", err)
	}
}

// The same address written another way is the same store.
func TestAnAddressWrittenAnotherWayIsTheSameLogStore(t *testing.T) {
	setLogInstall(t, "", "", nil)
	reg := logClusters("http://Loki.Invalid:80/", map[cluster.ID]string{"c1": "c1"})
	c2 := extCluster("c2")
	c2.LogSearchURL = "http://loki.invalid"
	reg.clusters["c2"] = c2
	s := newTestService(t, reg)
	if err := s.LogStoreSharedRefusal(context.Background(), "c2", "", "http://loki.invalid", "", false); !errors.Is(err, cluster.ErrSharedStoreNoValue) {
		t.Fatalf("the default port and the case of the host hid the shared store: %v", err)
	}
}

// A Service's short name and its full DNS name are the same log store.
func TestTheNamesOfAServiceAreTheSameLogStore(t *testing.T) {
	setLogInstall(t, "", "", nil)
	t.Setenv("POD_NAMESPACE", "monitoring")
	s := newTestService(t, logClusters("http://loki:3100", map[cluster.ID]string{"c1": "c1"}))
	for _, addr := range []string{"http://loki.monitoring.svc.cluster.local:3100", "http://loki.monitoring:3100/", "http://loki.monitoring.svc.cluster.local.:3100"} {
		if err := s.LogStoreSharedRefusal(context.Background(), "c2", "", addr, "", false); !errors.Is(err, cluster.ErrSharedStoreNoValue) {
			t.Errorf("%s was not seen as c1's store: %v", addr, err)
		}
	}
}

// A VictoriaLogs tenant written two ways is one store; a Loki tenant "01" is not "1".
func TestVictoriaLogsTenantsAreOneStoreAndLokiTenantsAreStrings(t *testing.T) {
	setLogInstall(t, "", "", nil)
	const addr = "http://store.invalid:9428"
	reg := &rowsRegistry{
		mockRegistry: logClusters("", nil),
		rows: map[cluster.ID][]cluster.Store{
			"c1": {
				{ClusterID: "c1", Signal: cluster.SignalLogs, Name: "vl", Kind: "victorialogs", URL: addr, Tenant: "1", ClusterValue: "c1", IsDefault: true},
				{ClusterID: "c1", Signal: cluster.SignalLogs, Name: "loki", Kind: "loki", URL: addr + "/loki", Tenant: "1", ClusterValue: "c1"},
			},
		},
	}
	reg.clusters["c1"], reg.clusters["c2"] = extCluster("c1"), extCluster("c2")
	s := newTestService(t, reg)
	ask := func(kind, url, tenant string) error {
		return s.LogStoreSharedRefusal(context.Background(), "c2", kind, url, tenant, false)
	}
	if err := ask("victorialogs", addr, "1:0"); !errors.Is(err, cluster.ErrSharedStoreNoValue) {
		t.Errorf("VictoriaLogs tenant 1:0 is tenant 1: %v", err)
	}
	if err := ask("loki", addr+"/loki", "01"); err != nil {
		t.Errorf("Loki tenant 01 is not tenant 1: %v", err)
	}
}

// A store that has become shared gives no cardinality kept from before.
func TestTheTSDBStatusKeptFromBeforeIsNotGivenOnceTheStoreIsShared(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_TENANT", "")
	store := &seenQueries{}
	t.Setenv("PROMETHEUS_URL", store.server(t).URL)
	s := newTestService(t, sharedClusters("c1", ""))

	tsdbMu.Lock()
	ctx := cluster.WithID(context.Background(), "c2")
	src := s.getPromSource(ctx)
	key := promCacheKey(ctx, src, "/api/v1/status/tsdb") + "|at:" + src.address()
	tsdbKept[key] = tsdbEntry{at: tsdbClock(), status: &PromTSDBStatus{}}
	tsdbMu.Unlock()
	t.Cleanup(func() { tsdbMu.Lock(); delete(tsdbKept, key); tsdbMu.Unlock() })

	status, _, err := s.PrometheusTSDBStatus(cluster.WithID(context.Background(), "c2"))
	if err == nil || status != nil {
		t.Fatalf("an earlier answer was given for a store c2 shares with no value: %v %v", status, err)
	}
	if got := store.all(); len(got) != 0 {
		t.Errorf("the store was asked %q", got)
	}
}
