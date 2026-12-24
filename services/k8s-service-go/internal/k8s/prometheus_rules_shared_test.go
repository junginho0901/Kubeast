package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// On a shared store the alerts a rule shows are this cluster's own and the rule's state is worked out from them, while the
// definitions stay whole and the answer says so (shared = true): the screen words it as "may cover every cluster". This
// holds today's behaviour so a change of it is a decision, not a side effect.
func TestRulesOfASharedStoreKeepOnlyThisClustersAlertsAndSayTheDefinitionsAreShared(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_TENANT", "")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"success","data":{"groups":[{"name":"g","rules":[
			{"name":"HighLoad","type":"alerting","query":"load > 1","state":"firing","alerts":[
				{"labels":{"cluster":"c2","alertname":"HighLoad"},"state":"firing","activeAt":"2026-12-15T00:00:00Z","value":"2"}]},
			{"name":"OnlyC2Rule","type":"alerting","query":"x > 1","state":"inactive"}]}]}}`))
	}))
	t.Cleanup(srv.Close)
	t.Setenv("PROMETHEUS_URL", srv.URL)
	s := newTestService(t, sharedClusters("c1", "c2"))

	rules, shared, err := s.PrometheusRules(cluster.WithID(context.Background(), "c1"), "", "")
	if err != nil || !shared {
		t.Fatalf("shared=%v err=%v", shared, err)
	}
	if len(rules) != 2 {
		t.Fatalf("the definitions are whole on a shared store: %d rules", len(rules))
	}
	for _, r := range rules {
		if len(r.Alerts) != 0 {
			t.Errorf("c1 was shown c2's alerts: %+v", r.Alerts)
		}
		if r.State != "inactive" {
			t.Errorf("%s: c2's firing alert gave c1's rule the state %s", r.Name, r.State)
		}
	}
}
