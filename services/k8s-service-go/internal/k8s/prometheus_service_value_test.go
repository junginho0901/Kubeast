package k8s

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A metrics Service registered with a cluster value or a tenant, which only an older registration can be: a query
// through the API server's proxy carries neither. It is read with a warning, and refused to a person held to
// namespaces; on the default store and on a store a read names.
func TestAMetricsServiceWithAClusterValueIsReadWithAWarningAndRefusedToALimitedPerson(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	const svc = "monitoring/thanos-query:9090"
	limited := context.WithValue(context.Background(), auth.TokenPayloadContextKey(),
		auth.TokenPayload{UserID: "u", Namespaces: map[string][]string{"a": {"shop"}}})
	whole := context.WithValue(context.Background(), auth.TokenPayloadContextKey(), auth.TokenPayload{UserID: "u"})
	for name, info := range map[string]cluster.Info{
		"a cluster value": {ID: "a", PrometheusService: svc, PrometheusClusterLabel: "alpha"},
		"a tenant":        {ID: "a", PrometheusService: svc, PrometheusTenant: "team-a"},
	} {
		_, promSvc := promSourceFromInfo(info)
		s := &Service{promQ: newPromQueryCache(0)}
		s.defaultBundle.Store(&clientBundle{id: "a", prom: &promCache{}, promSvc: promSvc, promStores: promStoresOf("a", []cluster.Store{
			{Signal: cluster.SignalMetrics, Name: "central", Kind: "prometheus", Service: svc, ClusterValue: info.PrometheusClusterLabel, Tenant: info.PrometheusTenant},
		})})
		if got := s.PrometheusStoreNames(whole); !slices.Equal(got, []string{"central"}) {
			t.Errorf("%s: stores %v", name, got)
		}
		for _, named := range []string{"", "central"} {
			in := func(ctx context.Context) context.Context { return WithPromSource(ctx, named) }
			src := s.getPromSource(in(whole))
			if src.refused != nil || !slices.Equal(s.warned(in(whole), src, []string{"w"}), []string{promServiceValueWarning, "w"}) ||
				s.PrometheusSharedProblem(in(whole)) != "" || s.PrometheusSharedWarning(in(whole)) != promServiceValueWarning {
				t.Errorf("%s %q: a person of the whole cluster: %v", name, named, src.refused)
			}
			for _, ctx := range []context.Context{limited, WithPromNamespaces(whole, []string{"shop"})} {
				// no API server stands behind the bundle: a read that went out would fail some other way
				if _, err := s.PrometheusQuery(in(ctx), "up"); !errors.Is(err, ErrPrometheusServiceValue) || !errors.Is(err, cluster.ErrSharedStoreNoValue) {
					t.Errorf("%s %q: query: %v", name, named, err)
				}
				if _, err := s.PrometheusInstantCut(in(ctx), "up", time.Time{}, false, 200); !errors.Is(err, ErrPrometheusServiceValue) {
					t.Errorf("%s %q: pool query: %v", name, named, err)
				}
				claim := []map[string]interface{}{{"namespace": "shop", "name": "data"}}
				s.addPVCUsage(in(ctx), claim)
				if claim[0]["usage_blocked"] != true {
					t.Errorf("%s %q: the claim does not say its usage is refused: %v", name, named, claim[0])
				}
				if why := s.PrometheusSharedProblem(in(ctx)); why != ErrPrometheusServiceValue.Error() {
					t.Errorf("%s %q: connection check says %q", name, named, why)
				}
			}
		}
	}
	_, plain := promSourceFromInfo(cluster.Info{ID: "a", PrometheusService: svc})
	if plain.valueNotApplied {
		t.Error("a Service with neither is marked")
	}
}
