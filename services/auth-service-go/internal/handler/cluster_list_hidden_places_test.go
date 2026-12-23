package handler

import (
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// Whoever may not register, update or list clusters gets no place of the cluster's API server or stores in a row, a
// Service in the cluster included.
func TestHideStoreAddressesLeavesNoPlace(t *testing.T) {
	m := cluster.Meta{
		ID: "c1", DisplayName: "prod", APIServerURL: "https://10.0.0.1:6443",
		PrometheusURL: "http://p:9090", PrometheusService: "monitoring/prometheus:9090",
		LogSearchURL: "http://l:3100", LogSearchService: "logging/loki:3100",
		TraceStoreURL: "tempo+http://t:3200", TraceStoreService: "tempo+tracing/tempo:3200",
		PrometheusTenant: "t1",
	}
	hideStoreAddresses(&m)
	if m.APIServerURL+m.PrometheusURL+m.LogSearchURL+m.TraceStoreURL+m.PrometheusService+m.LogSearchService+m.TraceStoreService != "" {
		t.Fatalf("a place is left: %+v", m)
	}
	if m.ID != "c1" || m.DisplayName != "prod" || m.PrometheusTenant != "t1" {
		t.Fatalf("the rest of the row changed: %+v", m)
	}
}
