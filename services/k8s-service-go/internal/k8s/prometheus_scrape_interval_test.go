package k8s

import (
	"maps"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// The interval a query is worked out with is that of the store it reads.
func TestPromScrapeIntervalsBySource(t *testing.T) {
	stores := promStoresOf("c", []cluster.Store{
		{Signal: cluster.SignalMetrics, Name: "main", IsDefault: true, URL: "http://a", ScrapeInterval: "1m"},
		{Signal: cluster.SignalMetrics, Name: "fast", URL: "http://b"},
	})
	if got := promScrapeIntervals(stores, "30s"); !maps.Equal(got, map[string]string{"": "1m", "main": "1m", cluster.InstallStoreName: "1m"}) {
		t.Fatalf("with a registered default: %v", got)
	}
	// a registered default with none set reads as 15s, not as the install's Prometheus
	stores[0].ScrapeInterval = ""
	if got := promScrapeIntervals(stores, "30s"); got[""] != "" {
		t.Fatalf("the default took the install's interval: %v", got)
	}
	if got := promScrapeIntervals(nil, "30s"); got[""] != "30s" || got[cluster.InstallStoreName] != "30s" {
		t.Fatalf("no registered store: %v", got)
	}
	if got := promScrapeIntervals(nil, ""); got != nil {
		t.Fatalf("none set: %v", got)
	}
}
