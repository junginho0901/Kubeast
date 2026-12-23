package handler

import (
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
)

// with_peaks sends the metric checks' queries that read by workload; without it the queries are the ones that read by pod.
func TestAnomaliesWithPeaksAskTheWorkloadQueriesOnlyWhenAsked(t *testing.T) {
	for _, c := range []struct {
		target string
		peaks  bool
	}{{"/api/v1/namespaces/shop/anomalies", false}, {"/api/v1/namespaces/shop/anomalies?with_peaks=true", true}} {
		f := &fakeAnomalies{prometheus: true}
		_, res := getAnomalies(anomalyHandler(f, config.Config{}), c.target, flowReader)
		var owners, metrics int
		for _, q := range f.queries {
			if strings.Contains(q, "kube_pod_owner") {
				owners++
			}
			if strings.Contains(q, "container_memory_working_set_bytes") || strings.Contains(q, "kube_pod_container_status_restarts_total") ||
				strings.Contains(q, "container_cpu_cfs_periods_total") {
				metrics++
			}
		}
		if (owners > 0) != c.peaks || metrics != 3 {
			t.Errorf("%s: %d queries of the owners, %d of the metrics", c.target, owners, metrics)
		}
		if res.Window.End == "" {
			t.Errorf("%s: no answer", c.target)
		}
	}
}

// The same answer is not served from one ask to the other.
func TestAnomaliesWithPeaksAreCachedApartFromThoseWithout(t *testing.T) {
	f := &fakeAnomalies{prometheus: true}
	h := anomalyHandler(f, config.Config{AnomalyRankCacheSec: 60})
	getAnomalies(h, "/api/v1/namespaces/shop/anomalies", flowReader)
	before := len(f.queries)
	getAnomalies(h, "/api/v1/namespaces/shop/anomalies?with_peaks=true", flowReader)
	if len(f.queries) == before {
		t.Fatal("answered from the answer without peaks")
	}
}
