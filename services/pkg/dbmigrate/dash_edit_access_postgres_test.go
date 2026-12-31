package dbmigrate

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/stdlib"
)

// 00072 gives dash_dashboards edit_access: a dashboard stored before it, or by the release before (which names its
// columns), is 'inherit'; no other value is taken; Down drops the column and keeps the dashboards; Up puts it back.
func TestPostgresDashboardsEditAccessColumn(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 71); err != nil {
		t.Fatalf("UpTo 71: %v", err)
	}
	insert := func(id, slug string) {
		t.Helper()
		if _, err := pool.Exec(ctx, `INSERT INTO dash_dashboards (id, slug, title, scope_cluster, owner_user_id, api_version, spec)
			VALUES ($1, $2, 'T', 'c1', 'u1', 'kubeast.io/dashboards/v1alpha1', '{}')`, id, slug); err != nil {
			t.Fatalf("insert %s: %v", slug, err)
		}
	}
	insert("00000000-0000-4000-8000-000000000001", "old")
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up = %d, %v; want %d", v, err, Required)
	}
	insert("00000000-0000-4000-8000-000000000002", "by-the-release-before")
	var n int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM dash_dashboards WHERE edit_access = 'inherit'`).Scan(&n); err != nil || n != 2 {
		t.Fatalf("%d inherit, %v; want 2", n, err)
	}
	if _, err := pool.Exec(ctx, `UPDATE dash_dashboards SET edit_access = 'anyone'`); err == nil {
		t.Fatal("a value that is neither was taken")
	}
	if _, err := p.DownTo(ctx, 71); err != nil {
		t.Fatalf("DownTo 71: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM dash_dashboards`).Scan(&n); err != nil || n != 2 {
		t.Fatalf("Down kept %d dashboards, %v; want 2", n, err)
	}
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up after Down = %d, %v; want %d", v, err, Required)
	}
}
