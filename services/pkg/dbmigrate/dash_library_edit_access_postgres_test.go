package dbmigrate

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/stdlib"
)

// 00074 gives the library panels and variables edit_access: a row stored before it, or by the release before (which
// names its columns), is 'inherit'; no other value is taken; Down drops the column and keeps the rows; Up puts it back.
func TestPostgresDashboardsLibraryEditAccessColumns(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 73); err != nil {
		t.Fatalf("UpTo 73: %v", err)
	}
	tables := []string{"dash_library_panels", "dash_library_variables"}
	insert := func(table, id, name string) {
		t.Helper()
		if _, err := pool.Exec(ctx, `INSERT INTO `+table+` (id, name, scope_cluster, owner_user_id, visibility, kind, model)
			VALUES ($1, $2, 'c1', 'u1', 'shared', 'stat', '{}')`, id, name); err != nil {
			t.Fatalf("insert into %s: %v", table, err)
		}
	}
	for _, table := range tables {
		insert(table, "00000000-0000-4000-8000-000000000001", "old")
	}
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up = %d, %v; want %d", v, err, Required)
	}
	count := func(table, where string) (n int) {
		t.Helper()
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM `+table+where).Scan(&n); err != nil {
			t.Fatalf("count %s: %v", table, err)
		}
		return n
	}
	for _, table := range tables {
		insert(table, "00000000-0000-4000-8000-000000000002", "by-the-release-before")
		if n := count(table, ` WHERE edit_access = 'inherit'`); n != 2 {
			t.Fatalf("%s: %d inherit, want 2", table, n)
		}
		if _, err := pool.Exec(ctx, `UPDATE `+table+` SET edit_access = 'anyone'`); err == nil {
			t.Fatalf("%s took a value that is neither", table)
		}
	}
	if _, err := p.DownTo(ctx, 73); err != nil {
		t.Fatalf("DownTo 73: %v", err)
	}
	for _, table := range tables {
		if n := count(table, ""); n != 2 {
			t.Fatalf("Down kept %d rows of %s, want 2", n, table)
		}
	}
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up after Down = %d, %v; want %d", v, err, Required)
	}
}
