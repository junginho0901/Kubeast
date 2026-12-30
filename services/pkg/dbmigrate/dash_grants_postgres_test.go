package dbmigrate

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/stdlib"
)

// 00076 adds one table: Down takes only it and Up puts it back, the dashboards untouched.
func TestPostgresDashboardGrantsTable(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up = %d, %v; want %d", v, err, Required)
	}
	has := func() (table bool) {
		if err := pool.QueryRow(ctx, `SELECT to_regclass('dash_dashboard_grants') IS NOT NULL`).Scan(&table); err != nil {
			t.Fatal(err)
		}
		return
	}
	if !has() {
		t.Fatal("after Up: no table")
	}
	if _, err := p.DownTo(ctx, 75); err != nil {
		t.Fatalf("DownTo 75: %v", err)
	}
	if has() {
		t.Fatal("after Down: the table is still there")
	}
	if v, err := Up(ctx, pool); err != nil || v != Required || !has() {
		t.Fatalf("Up after Down = %d, %v; want %d with the table", v, err, Required)
	}
}
