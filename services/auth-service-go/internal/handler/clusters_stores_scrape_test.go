package handler

import (
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A metrics store takes a scrape interval, another signal's store none.
func TestCheckStoreScrapeInterval(t *testing.T) {
	metrics := cluster.Store{Signal: cluster.SignalMetrics, Name: "main", Kind: "prometheus", URL: "https://prometheus.example.com", ScrapeInterval: "1m"}
	if err := checkStore(metrics, true, storeNeeds{}); err != nil {
		t.Fatal(err)
	}
	metrics.ScrapeInterval = "soon"
	if err := checkStore(metrics, true, storeNeeds{}); err == nil || !strings.HasPrefix(err.Error(), "scrape_interval: ") {
		t.Fatalf("a text that is no interval: %v", err)
	}
	logs := cluster.Store{Signal: cluster.SignalLogs, Name: "main", Kind: "loki", URL: "https://loki.example.com", ScrapeInterval: "1m"}
	if err := checkStore(logs, true, storeNeeds{}); err == nil || !strings.HasPrefix(err.Error(), "scrape_interval: ") {
		t.Fatalf("a log store: %v", err)
	}
}
