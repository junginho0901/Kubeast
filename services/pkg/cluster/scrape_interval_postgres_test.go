package cluster

import (
	"context"
	"testing"
)

// A metrics store's scrape interval is written, read back, and cleared.
func TestPostgres_AStoresScrapeIntervalIsKept(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `INSERT INTO clusters (id, display_name, mode) VALUES ('c1', 'c1', 'external')`); err != nil {
		t.Fatal(err)
	}
	added, err := r.AddStore(ctx, Store{ClusterID: "c1", Signal: SignalMetrics, Name: "main", Kind: "prometheus", URL: "http://a", ScrapeInterval: "1m"}, SecretWrites{})
	if err != nil {
		t.Fatal(err)
	}
	if added.ScrapeInterval != "1m" {
		t.Fatalf("added = %q", added.ScrapeInterval)
	}
	added.ScrapeInterval = ""
	replaced, err := r.ReplaceStore(ctx, *added, SecretWrites{})
	if err != nil {
		t.Fatal(err)
	}
	if replaced.ScrapeInterval != "" {
		t.Fatalf("cleared = %q", replaced.ScrapeInterval)
	}
}
