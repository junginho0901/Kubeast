package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

func TestSharedStoreMessage(t *testing.T) {
	infos := []cluster.Info{
		{ID: "c1", PrometheusURL: "https://vm.example", PrometheusClusterLabel: "c1", LogSearchURL: "victorialogs+https://loki.example"},
		{ID: "c2"},
	}
	stores := map[cluster.ID][]cluster.Store{"c1": {{Signal: cluster.SignalMetrics, Name: "m", URL: "https://mimir.example", Tenant: "t", ClusterValue: "c1"}}}
	metrics := cluster.StoreUses(cluster.SignalMetrics, infos, stores, "", "")
	logs := cluster.StoreUses(cluster.SignalLogs, infos, stores, "", "")

	cases := []struct {
		name   string
		uses   []cluster.StoreUse
		signal cluster.Signal
		url    string
		tenant string
		value  string
		want   string
	}{
		{"column without a value", metrics, cluster.SignalMetrics, "https://vm.example/", "", "", "prometheus_cluster_label: required"},
		{"column with a value", metrics, cluster.SignalMetrics, "https://vm.example", "", "c2", ""},
		{"another address", metrics, cluster.SignalMetrics, "https://other.example", "", "", ""},
		{"another tenant", metrics, cluster.SignalMetrics, "https://mimir.example", "u", "", ""},
		{"row without a value", metrics, cluster.SignalMetrics, "https://mimir.example", "t", "", "prometheus_cluster_label: required"},
		{"log with its kind prefix", logs, cluster.SignalLogs, "victorialogs+https://loki.example", "", "", "prometheus_cluster_label: required"},
		{"a Service has no address", metrics, cluster.SignalMetrics, "", "", "", ""},
		{"traces are checked by their own rule", metrics, cluster.SignalTraces, "https://vm.example", "", "", ""},
	}
	for _, c := range cases {
		field := "prometheus_cluster_label"
		got := sharedStoreMessage(c.uses, "c2", c.signal, "", field, c.url, c.tenant, c.value, false)
		if c.want == "" && got != "" || c.want != "" && !strings.Contains(got, c.want) {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
	if got := sharedStoreMessage(metrics, "c2", cluster.SignalMetrics, "", "cluster_value", "https://vm.example", "", "", false); !strings.Contains(got, "also read by cluster c1") {
		t.Errorf("the message does not name the other cluster: %q", got)
	}
}

type fakeUses struct {
	infos []cluster.Info
	rows  map[cluster.ID][]cluster.Store
}

func (f fakeUses) List(context.Context) ([]cluster.Info, error) { return f.infos, nil }
func (f fakeUses) ListStores(_ context.Context, id cluster.ID) ([]cluster.Store, error) {
	return f.rows[id], nil
}

// A second cluster saved at a store another cluster reads with no value would turn that read into a refusal: it is a 400
// that names the first cluster, with a value or without. The first cluster's value, once set, opens it.
func TestASecondClusterAtAStoreAnotherReadsWithNoValueIsRefused(t *testing.T) {
	t.Setenv("LOG_SEARCH_ENABLED", "")
	t.Setenv("PROMETHEUS_URL", "")
	h := &ClustersHandler{usesSource: fakeUses{infos: []cluster.Info{
		{ID: "c1", PrometheusURL: "https://vm.example"},
		{ID: "c2"},
	}}}
	r := httptest.NewRequest(http.MethodPost, "/", nil)
	for _, value := range []string{"", "c2"} {
		err := h.checkStoreShared(r, cluster.Store{ClusterID: "c2", Signal: cluster.SignalMetrics, Name: "m", URL: "https://VM.example:443/", ClusterValue: value})
		if err == nil || !strings.Contains(err.Error(), "c1") {
			t.Errorf("value %q: %v, want a 400 naming c1", value, err)
		}
	}
	h.usesSource = fakeUses{infos: []cluster.Info{{ID: "c1", PrometheusURL: "https://vm.example", PrometheusClusterLabel: "c1"}, {ID: "c2"}}}
	if err := h.checkStoreShared(r, cluster.Store{ClusterID: "c2", Signal: cluster.SignalMetrics, Name: "m", URL: "https://vm.example", ClusterValue: "c2"}); err != nil {
		t.Errorf("c1 names itself in the store: %v", err)
	}
}

// The kind of a row decides how its tenant is read: VictoriaLogs 1 and 1:0 are one tenant, Loki 1 and 01 are two.
func TestTheKindOfARowDecidesHowItsTenantIsRead(t *testing.T) {
	t.Setenv("LOG_SEARCH_ENABLED", "")
	h := &ClustersHandler{usesSource: fakeUses{
		infos: []cluster.Info{{ID: "c1"}, {ID: "c2"}},
		rows: map[cluster.ID][]cluster.Store{"c1": {
			{ClusterID: "c1", Signal: cluster.SignalLogs, Name: "vl", Kind: "victorialogs", URL: "http://store.invalid:9428", Tenant: "1", ClusterValue: "c1"},
			{ClusterID: "c1", Signal: cluster.SignalLogs, Name: "loki", Kind: "loki", URL: "http://store.invalid:9428/loki", Tenant: "1", ClusterValue: "c1"},
		}},
	}}
	r := httptest.NewRequest(http.MethodPost, "/", nil)
	if err := h.checkStoreShared(r, cluster.Store{ClusterID: "c2", Signal: cluster.SignalLogs, Name: "vl", Kind: "victorialogs", URL: "http://store.invalid:9428", Tenant: "1:0"}); err == nil {
		t.Error("VictoriaLogs tenant 1:0 is tenant 1 and c1 reads it")
	}
	if err := h.checkStoreShared(r, cluster.Store{ClusterID: "c2", Signal: cluster.SignalLogs, Name: "loki", Kind: "loki", URL: "http://store.invalid:9428/loki", Tenant: "01"}); err != nil {
		t.Errorf("Loki tenant 01 is not tenant 1: %v", err)
	}
}

// A row's kind is its own: a VictoriaLogs row with tenant 01 is tenant 1 of the store c1 reads, where it would be another
// tenant if its kind were lost to the install's Loki.
func TestARowOfTheVictoriaLogsKindReadsItsTenantAsOne(t *testing.T) {
	t.Setenv("LOG_SEARCH_ENABLED", "")
	t.Setenv("LOG_SEARCH_BACKEND", "")
	h := &ClustersHandler{usesSource: fakeUses{
		infos: []cluster.Info{{ID: "c1"}, {ID: "c2"}},
		rows: map[cluster.ID][]cluster.Store{"c1": {
			{ClusterID: "c1", Signal: cluster.SignalLogs, Name: "vl", Kind: "victorialogs", URL: "http://store.invalid:9428", Tenant: "1", ClusterValue: "c1"},
		}},
	}}
	r := httptest.NewRequest(http.MethodPost, "/", nil)
	if err := h.checkStoreShared(r, cluster.Store{ClusterID: "c2", Signal: cluster.SignalLogs, Name: "vl", Kind: "victorialogs", URL: "http://store.invalid:9428", Tenant: "01"}); err == nil {
		t.Error("VictoriaLogs tenant 01 is tenant 1 and c1 reads it")
	}
}

// A column's kind is the prefix of its address: with a Loki install, a victorialogs+ column at tenant 01 is the tenant 1
// that c1's victorialogs+ column reads.
func TestAColumnWithAVictoriaLogsPrefixReadsItsTenantAsOne(t *testing.T) {
	t.Setenv("LOG_SEARCH_ENABLED", "")
	t.Setenv("LOG_SEARCH_BACKEND", "")
	const addr = "victorialogs+http://store.invalid:9428"
	h := &ClustersHandler{usesSource: fakeUses{infos: []cluster.Info{
		{ID: "c1", LogSearchURL: addr, LogSearchTenant: "1", LogSearchClusterLabel: "c1"},
		{ID: "c2"},
	}}}
	msg, err := h.sharedStoreRefusal(context.Background(), "c2", cluster.SignalLogs, "", "log_search_cluster_label", addr, "01", "")
	if err != nil || !strings.Contains(msg, "c1") {
		t.Errorf("a victorialogs+ column at tenant 01 is c1's store: %q, %v", msg, err)
	}
}

// The install has no cluster label name (Loki): a store of the other kind has its own default names, so two clusters with
// values in one victorialogs+ store are saved, and a cluster of the install's kind is read with no name, so its value is
// none, also the value the saving cluster gives.
func TestAMissingInstallLabelNameIsNoNameOfTheInstallsKindOnlyAtSave(t *testing.T) {
	t.Setenv("LOG_SEARCH_ENABLED", "true")
	t.Setenv("LOG_SEARCH_URL", "")
	t.Setenv("LOG_SEARCH_BACKEND", "loki")
	t.Setenv("LOG_SEARCH_LABEL_CLUSTER", "")
	const vl = "victorialogs+http://vl.invalid:9428"
	h := &ClustersHandler{usesSource: fakeUses{infos: []cluster.Info{
		{ID: "c1", LogSearchURL: vl, LogSearchClusterLabel: "c1"},
		{ID: "c2"},
	}}}
	msg, err := h.sharedStoreRefusal(context.Background(), "c2", cluster.SignalLogs, "", "log_search_cluster_label", vl, "", "c2")
	if err != nil || msg != "" {
		t.Errorf("c1 reads the victorialogs+ store by its value, which names it there: %q, %v", msg, err)
	}

	const loki = "http://loki.invalid:3100"
	h = &ClustersHandler{usesSource: fakeUses{infos: []cluster.Info{
		{ID: "c1", LogSearchURL: loki, LogSearchClusterLabel: "c1"},
		{ID: "c3", LogSearchURL: loki, LogSearchClusterLabel: "c3"},
		{ID: "c2"},
	}}}
	msg, err = h.sharedStoreRefusal(context.Background(), "c2", cluster.SignalLogs, "", "log_search_cluster_label", loki, "", "c2")
	if err != nil || !strings.Contains(msg, "label_names.logs.cluster") || strings.Contains(msg, "must name its own series") {
		t.Errorf("c2's value names nothing in a store with no label name, c1 and c3 read it: %q, %v", msg, err)
	}
	// with no value at all the message asks for the value
	msg, err = h.sharedStoreRefusal(context.Background(), "c2", cluster.SignalLogs, "", "log_search_cluster_label", loki, "", "")
	if err != nil || !strings.Contains(msg, "must name its own series") || strings.Contains(msg, "label_names.logs.cluster") {
		t.Errorf("c2 has no value: %q, %v", msg, err)
	}
	own := `{"logs":{"kind":"loki","cluster":"my_cluster"}}`
	h = &ClustersHandler{usesSource: fakeUses{infos: []cluster.Info{
		{ID: "c1", LogSearchURL: loki, LogSearchClusterLabel: "c1", LabelNames: own},
		{ID: "c3", LogSearchURL: loki, LogSearchClusterLabel: "c3", LabelNames: own},
		{ID: "c2", LabelNames: own},
	}}}
	msg, err = h.sharedStoreRefusal(context.Background(), "c2", cluster.SignalLogs, "", "log_search_cluster_label", loki, "", "c2")
	if err != nil || msg != "" {
		t.Errorf("each cluster has a label name of its own: %q, %v", msg, err)
	}
}

// A loki+ row or column at the address of a VictoriaLogs install, with no tenant, is the store the install's clusters
// read: saved with no value it is a 400 naming them, and with a value it is saved.
func TestALokiRowAtAVictoriaLogsInstallsAddressIsRefusedWithNoValue(t *testing.T) {
	const addr = "http://vl.invalid:9428"
	t.Setenv("LOG_SEARCH_ENABLED", "true")
	t.Setenv("LOG_SEARCH_BACKEND", "victorialogs")
	t.Setenv("LOG_SEARCH_URL", addr)
	t.Setenv("LOG_SEARCH_TENANT", "")
	t.Setenv("LOG_SEARCH_CLUSTERS", "c1=c1,c2=c2")
	h := &ClustersHandler{usesSource: fakeUses{infos: []cluster.Info{{ID: "c1"}, {ID: "c2"}, {ID: "c3"}}}}
	r := httptest.NewRequest(http.MethodPost, "/", nil)
	for _, tenant := range []string{"", "0", "0:0"} {
		err := h.checkStoreShared(r, cluster.Store{ClusterID: "c3", Signal: cluster.SignalLogs, Name: "l", Kind: "loki", URL: addr, Tenant: tenant})
		if err == nil || !strings.Contains(err.Error(), "c1") {
			t.Errorf("loki row, tenant %q, no value: %v, want a 400 naming c1", tenant, err)
		}
		msg, serr := h.sharedStoreRefusal(context.Background(), "c3", cluster.SignalLogs, "", "log_search_cluster_label", "loki+"+addr, tenant, "")
		if serr != nil || !strings.Contains(msg, "c1") {
			t.Errorf("loki+ column, tenant %q, no value: %q, %v", tenant, msg, serr)
		}
	}
	if err := h.checkStoreShared(r, cluster.Store{ClusterID: "c3", Signal: cluster.SignalLogs, Name: "l", Kind: "loki", URL: addr, Tenant: "", ClusterValue: "c3"}); err != nil {
		t.Errorf("c3 names itself in the store: %v", err)
	}
}

// A cluster the install's log store lists with a value, and that has a label name of its own, is named in the install's
// store with no label name of its own: a second cluster with a label name of its own saved there is not refused for it.
func TestAClusterWithItsOwnLabelNameIsNamedAtTheInstallsStoreAtSave(t *testing.T) {
	const addr = "http://loki.invalid:3100"
	t.Setenv("LOG_SEARCH_ENABLED", "true")
	t.Setenv("LOG_SEARCH_BACKEND", "loki")
	t.Setenv("LOG_SEARCH_URL", addr)
	t.Setenv("LOG_SEARCH_LABEL_CLUSTER", "")
	t.Setenv("LOG_SEARCH_CLUSTERS", "c1=x")
	own := `{"logs":{"kind":"loki","cluster":"my_cluster"}}`
	h := &ClustersHandler{usesSource: fakeUses{infos: []cluster.Info{{ID: "c1", LabelNames: own}, {ID: "c2", LabelNames: own}}}}
	msg, err := h.sharedStoreRefusal(context.Background(), "c2", cluster.SignalLogs, "", "log_search_cluster_label", addr, "", "c2")
	if err != nil || msg != "" {
		t.Errorf("c1 is named by its own label name in the install's store: %q, %v", msg, err)
	}
	h = &ClustersHandler{usesSource: fakeUses{infos: []cluster.Info{{ID: "c1"}, {ID: "c2", LabelNames: own}}}}
	msg, err = h.sharedStoreRefusal(context.Background(), "c2", cluster.SignalLogs, "", "log_search_cluster_label", addr, "", "c2")
	if err != nil || !strings.Contains(msg, "c1") {
		t.Errorf("c1 has no label name of its own and the install has none, so it reads with no name: %q, %v", msg, err)
	}
}

// A label name of a cluster's own that is the install's namespace label names no cluster in a read, so a value does not
// either: the save is refused where the read would be.
func TestAnOwnLabelNameThatCollidesIsRefusedAtSave(t *testing.T) {
	t.Setenv("LOG_SEARCH_ENABLED", "true")
	t.Setenv("LOG_SEARCH_URL", "")
	t.Setenv("LOG_SEARCH_BACKEND", "loki")
	t.Setenv("LOG_SEARCH_LABEL_CLUSTER", "")
	const loki = "http://loki.invalid:3100"
	clash := `{"logs":{"kind":"loki","cluster":"k8s_namespace_name"}}`
	h := &ClustersHandler{usesSource: fakeUses{infos: []cluster.Info{
		{ID: "c1", LogSearchURL: loki, LogSearchClusterLabel: "c1"},
		{ID: "c3", LogSearchURL: loki, LogSearchClusterLabel: "c3"},
		{ID: "c2", LabelNames: clash},
	}}}
	msg, err := h.sharedStoreRefusal(context.Background(), "c2", cluster.SignalLogs, "", "log_search_cluster_label", loki, "", "c2")
	if err != nil || msg == "" {
		t.Errorf("c2's name is the install's namespace label, so its value names nothing: %q, %v", msg, err)
	}
}

// What the cluster read today with no name needs differs: one with no value is asked for its value, one with a value and
// no label name to carry it is asked for a label name.
func TestTheRefusalNamesWhatTheOtherClusterLacks(t *testing.T) {
	t.Setenv("LOG_SEARCH_ENABLED", "true")
	t.Setenv("LOG_SEARCH_URL", "")
	t.Setenv("LOG_SEARCH_BACKEND", "loki")
	t.Setenv("LOG_SEARCH_LABEL_CLUSTER", "")
	const loki = "http://loki.invalid:3100"
	own := `{"logs":{"kind":"loki","cluster":"my_cluster"}}`
	for _, c := range []struct {
		name, label, want, notWant string
	}{
		{"has a value", "c1", "label_names.logs.cluster) first", "set the cluster value of cluster c1"},
		{"has no value", "", "set the cluster value of cluster c1 in the store first", "label_names.logs.cluster"},
	} {
		h := &ClustersHandler{usesSource: fakeUses{infos: []cluster.Info{
			{ID: "c1", LogSearchURL: loki, LogSearchClusterLabel: c.label},
			{ID: "c2", LabelNames: own},
		}}}
		msg, err := h.sharedStoreRefusal(context.Background(), "c2", cluster.SignalLogs, "", "log_search_cluster_label", loki, "", "c2")
		if err != nil || !strings.Contains(msg, c.want) || strings.Contains(msg, c.notWant) {
			t.Errorf("c1 %s: %q, %v, want %q and not %q", c.name, msg, err, c.want, c.notWant)
		}
	}
}

// The install's address counts: a cluster that reads it with no value of its own is a reader, and a log store the install
// lists is read by the clusters it lists.
func TestTheInstallsStoresCountAsReadersAtSave(t *testing.T) {
	t.Setenv("PROMETHEUS_URL", "https://vm.example/")
	t.Setenv("LOG_SEARCH_ENABLED", "true")
	t.Setenv("LOG_SEARCH_URL", "http://loki.example:3100")
	t.Setenv("LOG_SEARCH_CLUSTERS", "c1=c1,c2=c2")
	h := &ClustersHandler{usesSource: fakeUses{infos: []cluster.Info{{ID: "c1"}, {ID: "c2", PrometheusURL: "https://other.example"}, {ID: "c3", PrometheusService: "monitoring/prometheus:9090"}}}}
	r := httptest.NewRequest(http.MethodPost, "/", nil)
	if err := h.checkStoreShared(r, cluster.Store{ClusterID: "c3", Signal: cluster.SignalMetrics, Name: "m", URL: "https://vm.example", ClusterValue: "c3"}); err == nil {
		t.Error("c1 reads the install's metrics store with no value and c3 was saved there")
	}
	if err := h.checkStoreShared(r, cluster.Store{ClusterID: "c3", Signal: cluster.SignalLogs, Name: "l", Kind: "loki", URL: "http://LOKI.example:3100/"}); err == nil || !strings.Contains(err.Error(), "c1") {
		t.Errorf("c3 with no value at the install's log store: %v", err)
	}
	if err := h.checkStoreShared(r, cluster.Store{ClusterID: "c3", Signal: cluster.SignalLogs, Name: "l", Kind: "loki", URL: "http://loki.example:3100", ClusterValue: "c3"}); err != nil {
		t.Errorf("c1 and c2 name themselves in the install's log store: %v", err)
	}
}
