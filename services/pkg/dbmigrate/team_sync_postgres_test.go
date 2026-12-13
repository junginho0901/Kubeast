package dbmigrate

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
)

func columnExists(t *testing.T, pool *pgxpool.Pool, table, column string) bool {
	t.Helper()
	var ok bool
	if err := pool.QueryRow(context.Background(), `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = $2)`, table, column).Scan(&ok); err != nil {
		t.Fatal(err)
	}
	return ok
}

// 00043 goes up, down and up again; down drops the table and the column but leaves the synced teams' rows, which a
// build before it never reads (it lists type 'team' only), so the hand-made teams list is the same before and after.
func TestPostgresTeamSyncMigrationUpDownUp(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	if _, err := Up(ctx, pool); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO organizations (type, name) VALUES ('team', 'hand')`); err != nil {
		t.Fatal(err)
	}
	handTeams := func() int {
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM organizations WHERE type = 'team'`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	before := handTeams()
	if _, err := pool.Exec(ctx, `INSERT INTO organizations (type, name, external_id) VALUES ('oidc_team', 'sso', 'g')`); err != nil {
		t.Fatal(err)
	}
	if handTeams() != before {
		t.Fatal("a synced team shows in the hand-made teams")
	}
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.DownTo(ctx, 42); err != nil {
		t.Fatalf("down: %v", err)
	}
	if columnExists(t, pool, "organizations", "external_id") || handTeams() != before {
		t.Fatal("after down: the column stays or the hand-made teams changed")
	}
	var tables int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.tables WHERE table_name = 'auth_user_teams'`).Scan(&tables)
	if tables != 0 {
		t.Fatal("auth_user_teams stays after down")
	}
	if _, err := p.Up(ctx); err != nil {
		t.Fatalf("up again: %v", err)
	}
	if !columnExists(t, pool, "organizations", "external_id") || handTeams() != before {
		t.Fatal("after up again")
	}
	// the synced team's group value is unique among synced teams only
	if _, err := pool.Exec(ctx, `INSERT INTO organizations (type, name, external_id) VALUES ('oidc_team', 'a', 'x'), ('oidc_team', 'b', 'x')`); err == nil {
		t.Fatal("two synced teams of one group value")
	}
	if _, err := pool.Exec(ctx, `INSERT INTO organizations (type, name, external_id) VALUES ('oidc_team', 'c', 'y'), ('team', 'y', 'y')`); err != nil {
		t.Fatalf("a hand-made team may carry any external_id: %v", err)
	}
}
