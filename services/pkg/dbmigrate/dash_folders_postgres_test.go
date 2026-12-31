package dbmigrate

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/stdlib"
)

// 00077 adds the folder lists and the visibility "folder". Down takes them, and a row stored as "folder" becomes its
// owner's alone, never everyone's.
func TestPostgresDashboardFolders(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up = %d, %v; want %d", v, err, Required)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO dash_dashboards (id, slug, title, scope_cluster, owner_user_id, visibility, api_version, spec, version)
		VALUES ('00000000-0000-4000-8000-000000000001', 'a', 'A', 'c1', 'u1', 'folder', 'v1', '{}', 1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := p.DownTo(ctx, 76); err != nil {
		t.Fatalf("DownTo 76: %v", err)
	}
	var visibility string
	var lists bool
	if err := pool.QueryRow(ctx, `SELECT visibility, to_regclass('dash_folders') IS NOT NULL FROM dash_dashboards`).Scan(&visibility, &lists); err != nil {
		t.Fatal(err)
	}
	if visibility != "private" || lists {
		t.Fatalf("after Down: visibility %q, lists %v; want private and no table", visibility, lists)
	}
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up after Down = %d, %v", v, err)
	}
}
