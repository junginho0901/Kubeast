package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

// The GPU numbers and the PVC usage are worked out here, so a store of several clusters is said beside them.
func TestScreensWorkedOutHereSayTheStoreHoldsSeveralClusters(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	for name, groups := range map[string]string{
		"two clusters": `{"metric":{"cluster":"a"},"value":[1,"3"]},{"metric":{"cluster":"b"},"value":[1,"2"]}`,
		"one cluster":  `{"metric":{"cluster":"a"},"value":[1,"3"]}`,
	} {
		store := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			result := ""
			switch q := r.URL.Query().Get("query"); {
			case strings.HasPrefix(q, "count by (cluster) (kube_node_info"):
				result = groups
			case strings.HasPrefix(q, "DCGM_FI_DEV_GPU_UTIL"):
				result = `{"metric":{"UUID":"GPU-1","gpu":"0"},"value":[1,"5"]}`
			case strings.Contains(q, "kubelet_volume_stats_used_bytes"), strings.Contains(q, "kubelet_volume_stats_capacity_bytes"):
				result = `{"metric":{"namespace":"shop","persistentvolumeclaim":"data"},"value":[1,"10"]}`
			}
			_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[` + result + `]}}`))
		}))
		s := storeCluster(t)
		bundle := s.defaultBundle.Load()
		bundle.promExt, bundle.prom = &promExternal{baseURL: store.URL}, &promCache{}
		mixed := name == "two clusters"

		gpu, err := s.GetGPUMetrics(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if said, _ := gpu["warnings"].([]string); slices.Contains(said, PrometheusStoreMixedWarning) != mixed {
			t.Errorf("%s: GPU warnings %v", name, gpu["warnings"])
		}
		claims := []map[string]interface{}{{"namespace": "shop", "name": "data"}, {"namespace": "shop", "name": "other"}}
		s.addPVCUsage(context.Background(), claims)
		if said, _ := claims[0]["usage_store_warning"].(string); (said == PrometheusStoreMixedWarning) != mixed {
			t.Errorf("%s: claim %v", name, claims[0])
		}
		if _, ok := claims[1]["usage_store_warning"]; ok {
			t.Errorf("%s: a claim with no usage warned: %v", name, claims[1])
		}
		store.Close()
	}
}
