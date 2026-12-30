package dbmigrate

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/stdlib"
)

// 00079 gives the playlists edit_access: a row stored before it, or by the release before (which names its columns), is
// 'inherit'; no other value is taken; Down drops the column and keeps the rows; Up puts it back.
func TestPostgresDashboardsPlaylistEditAccessColumn(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 78); err != nil {
		t.Fatalf("UpTo 78: %v", err)
	}
	insert := func(id, name string) {
		t.Helper()
		if _, err := pool.Exec(ctx, `INSERT INTO dash_playlists (id, name, scope_cluster, owner_user_id, visibility, interval_seconds)
			VALUES ($1, $2, 'c1', 'u1', 'shared', 60)`, id, name); err != nil {
			t.Fatalf("insert: %v", err)
		}
	}
	insert("00000000-0000-4000-8000-000000000001", "old")
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up = %d, %v; want %d", v, err, Required)
	}
	count := func(where string) (n int) {
		t.Helper()
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM dash_playlists`+where).Scan(&n); err != nil {
			t.Fatalf("count: %v", err)
		}
		return n
	}
	insert("00000000-0000-4000-8000-000000000002", "by-the-release-before")
	if n := count(` WHERE edit_access = 'inherit'`); n != 2 {
		t.Fatalf("%d inherit, want 2", n)
	}
	if _, err := pool.Exec(ctx, `UPDATE dash_playlists SET edit_access = 'anyone'`); err == nil {
		t.Fatal("took a value that is neither")
	}
	if _, err := p.DownTo(ctx, 78); err != nil {
		t.Fatalf("DownTo 78: %v", err)
	}
	if n := count(""); n != 2 {
		t.Fatalf("Down kept %d rows, want 2", n)
	}
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up after Down = %d, %v; want %d", v, err, Required)
	}
}
