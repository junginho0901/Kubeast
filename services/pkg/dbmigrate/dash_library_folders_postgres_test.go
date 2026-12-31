package dbmigrate

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/stdlib"
)

// 00078 adds the visibility "folder" to the library tables. Down makes such a row its owner's alone, never everyone's.
func TestPostgresLibraryFolders(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up = %d, %v; want %d", v, err, Required)
	}
	for _, table := range []string{"dash_library_panels", "dash_library_variables"} {
		if _, err := pool.Exec(ctx, `INSERT INTO `+table+` (id, uid, name, scope_cluster, owner_user_id, visibility, kind, model)
			VALUES ('00000000-0000-4000-8000-000000000001', 'x', 'x', 'c1', 'u1', 'folder', 'k', '{}')`); err != nil {
			t.Fatalf("%s: %v", table, err)
		}
	}
	if _, err := pool.Exec(ctx, `INSERT INTO dash_library_variables (id, uid, name, scope_cluster, owner_user_id, visibility, kind, model)
		VALUES ('00000000-0000-4000-8000-000000000002', 'x', 'y', 'c1', 'u2', 'shared', 'k', '{}')`); err == nil {
		t.Fatal("a shared variable took the uid of a narrowed one")
	}
	if _, err := p.DownTo(ctx, 77); err != nil {
		t.Fatalf("DownTo 77: %v", err)
	}
	for _, table := range []string{"dash_library_panels", "dash_library_variables"} {
		var visibility string
		if err := pool.QueryRow(ctx, `SELECT visibility FROM `+table).Scan(&visibility); err != nil {
			t.Fatal(err)
		}
		if visibility != "private" {
			t.Fatalf("after Down %s is %q, want private", table, visibility)
		}
	}
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up after Down = %d, %v", v, err)
	}
}
