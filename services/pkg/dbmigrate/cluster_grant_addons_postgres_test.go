package dbmigrate

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/stdlib"
)

// 00073 gives user_cluster_roles addons, NULL on the grants there are and on those the release before writes. Down ends
// the tokens of whoever had something added, keeps the grants and drops the column; Up puts it back.
func TestPostgresClusterGrantAddonsColumn(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 72); err != nil {
		t.Fatalf("UpTo 72: %v", err)
	}
	run := func(sql string) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	run(`INSERT INTO roles (id, name) VALUES (901, 'addons-role')`)
	run(`INSERT INTO auth_users (id, name, email, password_hash, role_id) VALUES ('added', 'a', 'a@example.com', 'x', 901), ('plain', 'p', 'p@example.com', 'x', 901)`)
	run(`INSERT INTO clusters (id, display_name, mode) VALUES ('c1', 'c1', 'external')`)
	run(`INSERT INTO user_cluster_roles (user_id, cluster_id, role_id) VALUES ('added', 'c1', 901)`)
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up = %d, %v; want %d", v, err, Required)
	}
	run(`INSERT INTO user_cluster_roles (user_id, cluster_id, role_id) VALUES ('plain', 'c1', 901)`)
	count := func(what, sql string, want int) {
		t.Helper()
		var n int
		if err := pool.QueryRow(ctx, sql).Scan(&n); err != nil || n != want {
			t.Fatalf("%s: %d, %v; want %d", what, n, err, want)
		}
	}
	count("grants with nothing added", `SELECT count(*) FROM user_cluster_roles WHERE addons IS NULL`, 2)
	run(`UPDATE user_cluster_roles SET addons = ARRAY['dashboard-write'] WHERE user_id = 'added'`)
	if _, err := p.DownTo(ctx, 72); err != nil {
		t.Fatalf("DownTo 72: %v", err)
	}
	count("grants kept by Down", `SELECT count(*) FROM user_cluster_roles WHERE role_id = 901`, 2)
	count("tokens ended of the one with something added", `SELECT token_version FROM auth_users WHERE id = 'added'`, 1)
	count("tokens of the other", `SELECT token_version FROM auth_users WHERE id = 'plain'`, 0)
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up after Down = %d, %v; want %d", v, err, Required)
	}
	count("grants with nothing added after Up", `SELECT count(*) FROM user_cluster_roles WHERE addons IS NULL`, 2)
}
