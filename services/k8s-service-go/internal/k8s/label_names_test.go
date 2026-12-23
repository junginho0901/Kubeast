package k8s

import (
	"bytes"
	"context"
	"log/slog"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// Each cluster of a shared store may carry its value under a label of its own: the cluster's queries, the namespace list,
// the explore selectors, the rules' alerts and the status all use it; a cluster with none uses the install's.
func TestNames_PromClusterLabelPerCluster(t *testing.T) {
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_URL", "")
	info := cluster.Info{ID: "a", PrometheusURL: "http://m.example", PrometheusClusterLabel: "alpha", LabelNames: `{"metrics":{"cluster":"k8s_cluster_name"}}`}
	src := &promSource{ext: externalFromInfo(info)}
	if got := src.ext.clusterLabelName(); got != "k8s_cluster_name" {
		t.Fatalf("name %q", got)
	}
	if q, _ := src.scoped(context.Background(), "up"); q != `up{k8s_cluster_name="alpha"}` {
		t.Errorf("scoped: %q", q)
	}
	if q, _ := src.scoped(WithPromNamespaces(context.Background(), []string{"web"}), "up"); q != `up{k8s_cluster_name="alpha",namespace="web"}` {
		t.Errorf("scoped to a namespace: %q", q)
	}
	if got, err := src.matchParam(context.Background(), ""); err != nil || got != `{k8s_cluster_name="alpha"}` {
		t.Errorf("match: %q %v", got, err)
	}
	if got, err := src.matchParam(WithPromNamespaces(context.Background(), []string{"web"}), ""); err != nil || got != `{k8s_cluster_name="alpha",namespace="web"}` {
		t.Errorf("match with namespaces: %q %v", got, err)
	}
	// the same store, another cluster, no names: the install's label
	other := &promSource{ext: externalFromInfo(cluster.Info{ID: "b", PrometheusURL: "http://m.example", PrometheusClusterLabel: "beta"})}
	if q, _ := other.scoped(context.Background(), "up"); q != `up{cluster="beta"}` {
		t.Errorf("a cluster with no names: %q", q)
	}
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "k8s_cluster")
	if q, _ := other.scoped(context.Background(), "up"); q != `up{k8s_cluster="beta"}` {
		t.Errorf("the install's label: %q", q)
	}
	if q, _ := src.scoped(context.Background(), "up"); q != `up{k8s_cluster_name="alpha"}` {
		t.Errorf("the cluster's label over the install's: %q", q)
	}
}

type storesRegistry struct {
	cluster.Registry
	stores []cluster.Store
}

func (r storesRegistry) GetStores(context.Context, cluster.ID) ([]cluster.Store, error) {
	return r.stores, nil
}

// The cluster's own cluster label applies to each of its named metrics stores too: a read that names a store (source=)
// narrows by it as the default read does.
func TestNames_PromNamedStoresUseTheClustersLabelName(t *testing.T) {
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_NAMESPACE_LABEL", "")
	stores := []cluster.Store{
		{Signal: cluster.SignalMetrics, Name: "central", Kind: "prometheus", URL: "https://c.example", ClusterValue: "alpha", IsDefault: true},
		{Signal: cluster.SignalMetrics, Name: "own", Kind: "prometheus", URL: "https://o.example"},
	}
	build := func(names string) *clientBundle {
		info := cluster.Info{ID: "a", LabelNames: names}
		b := &clientBundle{id: "a", labelNames: labelNamesOf(info, false)}
		(&Service{registry: storesRegistry{stores: stores}}).loadStores(context.Background(), b, "a")
		return b
	}
	b := build(`{"metrics":{"cluster":"k8s_cluster_name"}}`)
	central, ok := b.promStoreNamed("central")
	if !ok {
		t.Fatal("no central store")
	}
	if q, _ := central.source().scoped(WithPromSource(context.Background(), "central"), "up"); q != `up{k8s_cluster_name="alpha"}` {
		t.Errorf("source=central: %q", q)
	}
	// a store of this cluster alone has no cluster value to narrow by
	if own, _ := b.promStoreNamed("own"); own.ext.labelName != "k8s_cluster_name" || own.ext.labelValue != "" {
		t.Errorf("own: %+v", own.ext)
	}
	none := build("")
	if c, _ := none.promStoreNamed("central"); c.ext.labelName != "" {
		t.Errorf("a cluster with no names: %q", c.ext.labelName)
	}
	// the namespace label of the scope cannot be the cluster label
	clash := build(`{"metrics":{"cluster":"namespace"}}`)
	if c, _ := clash.promStoreNamed("central"); c.ext.labelName != "" {
		t.Errorf("the namespace label was taken as the cluster label: %q", c.ext.labelName)
	}
}

// With no names, and with names that are the install's, the source is the one of before.
func TestNames_EmptyScopedQueryIsTheBytesItWas(t *testing.T) {
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_URL", "")
	for _, names := range []string{"", `{}`, `{"metrics":{"cluster":"cluster"}}`, `{"logs":{"kind":"loki","namespace":"namespace"}}`, `{"metrics":{"cluster":"a\"}"}}`} {
		info := cluster.Info{ID: "a", PrometheusURL: "http://m.example", PrometheusClusterLabel: "alpha", LabelNames: names}
		ext := externalFromInfo(info)
		if ext.labelName != "" {
			t.Errorf("%q: the label name was set: %q", names, ext.labelName)
		}
		if q, _ := (&promSource{ext: ext}).scoped(context.Background(), "up"); q != `up{cluster="alpha"}` {
			t.Errorf("%q: %q", names, q)
		}
	}
}

// A cached answer is of the query as it was written, and the query holds the label's name: another name is another key.
func TestNames_PromCacheKeyChangesWithTheName(t *testing.T) {
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	plain := &promSource{ext: &promExternal{baseURL: "x", labelValue: "alpha"}}
	named := &promSource{ext: &promExternal{baseURL: "x", labelValue: "alpha", labelName: "k8s_cluster_name"}}
	ctx := context.Background()
	qa, _ := plain.scoped(ctx, "up")
	qb, _ := named.scoped(ctx, "up")
	if promCacheKey(ctx, plain, "/api/v1/query?query="+qa) == promCacheKey(ctx, named, "/api/v1/query?query="+qb) {
		t.Fatal("two names, one key")
	}
}

// A row that does not pass the rules (changed by hand) is left out with one line each: the others stay, and a row with
// no names logs nothing.
func TestNames_InvalidRowIgnoredWithAWarning(t *testing.T) {
	var buf bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })
	info := cluster.Info{ID: "a", LabelNames: `{"logs":{"kind":"loki","namespace":"ns\"}"},"traces":{"namespace":"namespace"},"metrics":{"cluster":"__x"}}`}
	got := labelNamesOf(info, true)
	if got == nil || got.Logs != nil || got.Metrics != nil || got.Traces == nil || got.Traces.Namespace != "namespace" {
		t.Fatalf("got %+v", got)
	}
	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) != 2 || !strings.Contains(buf.String(), "cluster label names ignored") || !strings.Contains(buf.String(), "signal=logs") || !strings.Contains(buf.String(), "signal=metrics") {
		t.Errorf("log: %q", buf.String())
	}
	buf.Reset()
	if labelNamesOf(cluster.Info{ID: "a"}, true) != nil || labelNamesOf(info, false) == nil || buf.Len() != 0 {
		t.Errorf("a row with none logged %q", buf.String())
	}
}
