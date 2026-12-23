package dbmigrate

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/stdlib"
)

// 0.8.4 ends at 00043 (team sync). A database it left there goes on with 00044 and the rest of 0.9.0's files: none of
// the dashboards' tables is there before, the team sync's table is, and Up ends at Required without a migration left out.
func TestPostgresUpgradeFrom084StopsAt43ThenGoesOn(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 43); err != nil {
		t.Fatalf("UpTo 43: %v", err)
	}
	has := func(table string) bool {
		var ok bool
		if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = $1)`, table).Scan(&ok); err != nil {
			t.Fatal(err)
		}
		return ok
	}
	if v, err := Version(ctx, pool); err != nil || v != 43 {
		t.Fatalf("Version = %d, %v; want 43", v, err)
	}
	if !has("auth_user_teams") || has("dash_dashboards") || has("cluster_stores") {
		t.Fatal("at 43: auth_user_teams must be there, dash_dashboards and cluster_stores not")
	}
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up from 43 = %d, %v; want %d", v, err, Required)
	}
	for _, table := range []string{"auth_user_teams", "dash_dashboards", "dash_versions", "cluster_stores", "dash_ai_feedback"} {
		if !has(table) {
			t.Errorf("after Up from 43 the table %s is missing", table)
		}
	}
}
