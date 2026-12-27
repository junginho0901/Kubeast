package dbmigrate

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/stdlib"
)

// 00068 adds a metrics store's scrape interval: the rows of before read none, the statement of the release before still
// saves a row, and Down takes the column alone.
func TestPostgresStoreScrapeIntervalUpDownUp(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 67); err != nil {
		t.Fatal(err)
	}
	const before = `INSERT INTO cluster_stores (cluster_id, signal, name, kind, url, is_default) VALUES `
	if _, err := pool.Exec(ctx, `INSERT INTO clusters (id, display_name, mode) VALUES ('c1', 'c1', 'external')`); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, before+`('c1','metrics','a','prometheus','http://a',true)`); err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 68); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, before+`('c1','metrics','b','prometheus','http://b',false)`); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE cluster_stores SET scrape_interval = '1m' WHERE name = 'a'`); err != nil {
		t.Fatal(err)
	}
	if _, err := p.DownTo(ctx, 67); err != nil {
		t.Fatal(err)
	}
	var names string
	if err := pool.QueryRow(ctx, `SELECT string_agg(name, ',' ORDER BY name) FROM cluster_stores WHERE signal = 'metrics'`).Scan(&names); err != nil || names != "a,b" {
		t.Fatalf("metrics stores after Down = %q, %v", names, err)
	}
	var columns int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_name = 'cluster_stores' AND column_name = 'scrape_interval'`).Scan(&columns); err != nil || columns != 0 {
		t.Fatalf("scrape_interval columns after Down = %d, %v", columns, err)
	}
	if _, err := p.UpTo(ctx, 68); err != nil {
		t.Fatal(err)
	}
}
