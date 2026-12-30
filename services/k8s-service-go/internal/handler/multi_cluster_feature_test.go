package handler

import (
	"encoding/json"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
)

// /cluster/features names the cluster limit with or without the dashboards module, and the pool's reads a minute only
// with the module on and where the chart gave this server the limit.
func TestMultiClusterFeature(t *testing.T) {
	for _, c := range []struct {
		modules, max, perMinute, want string
	}{
		{"", "4", "240", `{"maxClustersPerPanel":4}`},
		{"", "", "", `{"maxClustersPerPanel":10}`},
		{"dashboards", "", "", `{"maxClustersPerPanel":10}`},
		{"dashboards", "4", "120", `{"maxClustersPerPanel":4,"perPersonPerMinute":120}`},
		{"dashboards", "0", "", `{"maxClustersPerPanel":10}`},
	} {
		t.Setenv("MODULES_ON", c.modules)
		t.Setenv("MC_MAX_CLUSTERS_PER_PANEL", c.max)
		t.Setenv("QUERY_POOL_PER_PERSON_PER_MINUTE", c.perMinute)
		got, err := json.Marshal((&Handler{cfg: config.Load()}).multiClusterFeature())
		if err != nil {
			t.Fatal(err)
		}
		if string(got) != c.want {
			t.Errorf("MODULES_ON=%q max=%q per minute=%q: %s, want %s", c.modules, c.max, c.perMinute, got, c.want)
		}
	}
}
