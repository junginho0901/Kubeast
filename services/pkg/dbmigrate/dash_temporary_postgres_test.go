package dbmigrate

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/stdlib"
)

// 00054 gives dash_dashboards the end of a temporary dashboard and the index of the sweep that marks the ended ones. A
// dashboard stored before it has no end (NULL, so it never ends); Down takes the column and the index away and keeps the
// dashboard; Up puts them back.
func TestPostgresTemporaryDashboardsColumn(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 48); err != nil {
		t.Fatalf("UpTo 48: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO dash_dashboards (id, slug, title, scope_cluster, owner_user_id, api_version, spec)
		VALUES ('00000000-0000-4000-8000-000000000001', 'old', 'Old', 'c1', 'u1', 'kubeast.io/dashboards/v1alpha1', '{}')`); err != nil {
		t.Fatalf("seed: %v", err)
	}
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up = %d, %v; want %d", v, err, Required)
	}
	var ends *string
	if err := pool.QueryRow(ctx, `SELECT expires_at::text FROM dash_dashboards WHERE slug = 'old'`).Scan(&ends); err != nil || ends != nil {
		t.Fatalf("a dashboard stored before 00054: expires_at = %v, %v; want NULL", ends, err)
	}
	has := func() (column, index bool) {
		if err := pool.QueryRow(ctx, `SELECT
			EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'dash_dashboards' AND column_name = 'expires_at'),
			EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'dash_dashboards' AND indexname = 'dash_dashboards_expires')`).Scan(&column, &index); err != nil {
			t.Fatal(err)
		}
		return
	}
	if c, i := has(); !c || !i {
		t.Fatalf("after Up: column %v, index %v", c, i)
	}
	if _, err := p.DownTo(ctx, 48); err != nil {
		t.Fatalf("DownTo 48: %v", err)
	}
	if c, i := has(); c || i {
		t.Fatalf("after Down: column %v, index %v; want neither", c, i)
	}
	var n int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM dash_dashboards`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("Down kept %d dashboards, %v; want 1", n, err)
	}
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up after Down = %d, %v; want %d", v, err, Required)
	}
}
