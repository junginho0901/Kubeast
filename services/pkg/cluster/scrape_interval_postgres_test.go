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

// The interval is the store's at its address: the old cluster columns moving the address take it off, another change does not.
func TestPostgres_AScrapeIntervalDoesNotFollowANewAddress(t *testing.T) {
	r, pool := migratedRegistry(t)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `INSERT INTO clusters (id, display_name, mode) VALUES ('c1', 'c1', 'external')`); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: "c1", Signal: SignalMetrics, Name: "main", Kind: "prometheus", URL: "http://a", IsDefault: true, ScrapeInterval: "1m"}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	after := func(set string) string {
		t.Helper()
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(ctx) }()
		if _, err := tx.Exec(ctx, `UPDATE clusters SET `+set+` WHERE id = 'c1'`); err != nil {
			t.Fatal(err)
		}
		if _, err := syncDefaultFromLegacy(ctx, tx, "c1", SignalMetrics, 10, true); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		var every string
		if err := pool.QueryRow(ctx, `SELECT COALESCE(scrape_interval, '') FROM cluster_stores WHERE cluster_id = 'c1' AND is_default`).Scan(&every); err != nil {
			t.Fatal(err)
		}
		return every
	}
	if got := after(`prometheus_tenant = 'team'`); got != "1m" {
		t.Fatalf("after a tenant change = %q", got)
	}
	if got := after(`prometheus_url = 'http://b'`); got != "" {
		t.Fatalf("after the address moved = %q", got)
	}
}
