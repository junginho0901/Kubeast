package dbmigrate

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/stdlib"
)

// 00070 fills each account's last sign-in through single sign-on from the audit log (the newest one, with its
// provider), leaves an account with none empty, and goes down and up again.
func TestPostgresLastSSOLoginUpDownUp(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 69); err != nil {
		t.Fatal(err)
	}
	for _, sql := range []string{
		`INSERT INTO roles (id, name) VALUES (900, 'r')`,
		`INSERT INTO auth_users (id, name, email, role_id, password_hash) VALUES ('u1','u1','u1@x',900,''), ('u2','u2','u2@x',900,'')`,
		`INSERT INTO auth_audit_logs (action, actor_user_id, after, created_at) VALUES
		   ('user.login.success','u1','{"method":"oidc","issuer":"https://old"}', '2026-01-01'),
		   ('user.login.success','u1','{"method":"oidc","issuer":"https://new"}', '2026-02-01'),
		   ('user.login.success','u1', NULL, '2026-03-01'),
		   ('user.login.success','u2', NULL, '2026-03-01')`,
	} {
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	check := func() {
		t.Helper()
		var got string
		if err := pool.QueryRow(ctx, `SELECT string_agg(id || '=' || coalesce(last_sso_issuer, '-') || '@' || coalesce(to_char(last_sso_login_at, 'YYYY-MM-DD'), '-'), ' ' ORDER BY id) FROM auth_users`).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if want := "u1=https://new@2026-02-01 u2=-@-"; got != want {
			t.Fatalf("%s, want %s", got, want)
		}
	}
	if _, err := p.UpTo(ctx, 70); err != nil {
		t.Fatal(err)
	}
	check()
	if _, err := p.DownTo(ctx, 69); err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 70); err != nil {
		t.Fatal(err)
	}
	check()
}
