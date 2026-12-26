package k8s

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// On a shared store a rule is listed only when its own cluster label is this cluster's value: the definitions of the
// others, and of a rule without the label, would show their expressions. Its alerts and state are this cluster's own.
func TestRulesOfASharedStoreAreThisClustersOnly(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_TENANT", "")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"success","data":{"groups":[{"name":"g","rules":[
			{"name":"HighLoad","type":"alerting","query":"load > 1","state":"firing","labels":{"cluster":"c1"},"alerts":[
				{"labels":{"cluster":"c2","alertname":"HighLoad"},"state":"firing","activeAt":"2026-12-15T00:00:00Z","value":"2"}]},
			{"name":"OnlyC2Rule","type":"alerting","query":"x > 1","labels":{"cluster":"c2"},"state":"inactive"},
			{"name":"Unlabelled","type":"alerting","query":"y > 1","state":"inactive"},
			{"name":"Summed","type":"alerting","query":"sum by (cluster) (secret_of_all) > 1","state":"firing","annotations":{"summary":"secret_of_all"},"lastError":"secret_of_all","alerts":[
				{"labels":{"cluster":"c1","pod":"p"},"state":"firing","annotations":{"summary":"secret_of_all"},"value":"9"},
				{"labels":{"cluster":"c2"},"state":"pending"}]}]}]}}`))
	}))
	t.Cleanup(srv.Close)
	t.Setenv("PROMETHEUS_URL", srv.URL)
	s := newTestService(t, sharedClusters("c1", "c2"))

	ctx := cluster.WithID(context.Background(), "c1")
	list, err := s.PrometheusRules(ctx, "", "")
	if err != nil || !list.Shared || !list.Read {
		t.Fatalf("%+v err=%v", list, err)
	}
	if list.Unlabelled != 2 || len(list.Rules) != 2 || list.Rules[0].Name != "HighLoad" {
		t.Fatalf("c1 was listed: %+v", list)
	}
	if r := list.Rules[0]; len(r.Alerts) != 0 || r.State != "inactive" {
		t.Errorf("c2's firing alert reached c1's rule: %+v", r)
	}
	out, _ := json.Marshal(list.Rules[1])
	want := `{"group":"g","name":"Summed","type":"alerting","query":"","state":"firing","alerts":[{"labels":{},"state":"firing"}],"hidden":true}`
	if string(out) != want {
		t.Errorf("a rule without a cluster label:\n got %s\nwant %s", out, want)
	}
	for name, is := range map[string]bool{"Unlabelled": true, "Summed": true, "HighLoad": true, "OnlyC2Rule": false} {
		if has, err := s.StoreHasAlertRule(ctx, "", name); err != nil || has != is {
			t.Errorf("same name %s: %v %v", name, has, err)
		}
	}
}
