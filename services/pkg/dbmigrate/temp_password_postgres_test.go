package dbmigrate

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/stdlib"
)

// 00071 leaves the accounts that exist with no temporary mark, and goes down and up again.
func TestPostgresTempPasswordUpDownUp(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 70); err != nil {
		t.Fatal(err)
	}
	for _, sql := range []string{
		`INSERT INTO roles (id, name) VALUES (900, 'r')`,
		`INSERT INTO auth_users (id, name, email, role_id, password_hash) VALUES ('u1','u1','u1@x',900,'h')`,
	} {
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	check := func() {
		t.Helper()
		var unmarked bool
		if err := pool.QueryRow(ctx, `SELECT temp_password_set_at IS NULL AND temp_password_of IS NULL FROM auth_users WHERE id = 'u1'`).Scan(&unmarked); err != nil {
			t.Fatal(err)
		}
		if !unmarked {
			t.Fatal("an account that existed before is marked temporary")
		}
	}
	if _, err := p.UpTo(ctx, 71); err != nil {
		t.Fatal(err)
	}
	check()
	if _, err := p.DownTo(ctx, 70); err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 71); err != nil {
		t.Fatal(err)
	}
	check()
}
