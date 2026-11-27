package sharedwatch

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
)

// Runs against PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (each test makes and drops its own database); skipped
// when unset.
func freshDB(t *testing.T) *pgxpool.Pool {
	t.Helper()
	raw := os.Getenv("DBMIGRATE_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("DBMIGRATE_TEST_DATABASE_URL not set: needs a PostgreSQL server")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatal(err)
	}
	name := fmt.Sprintf("sharedwatch_test_%d", time.Now().UnixNano())
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatal(err)
	}
	u, _ := url.Parse(raw)
	u.Path = "/" + name
	pool, err := pgxpool.New(ctx, u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		_, _ = admin.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)")
		admin.Close(ctx)
	})
	if _, err := dbmigrate.Up(ctx, pool); err != nil {
		t.Fatal(err)
	}
	return pool
}

func TestPostgres_TheOffListIsOneRowWithANewVersionEachWrite(t *testing.T) {
	pool := freshDB(t)
	ctx := context.Background()
	store := PGStore{Pool: pool}
	version, off, err := store.ReadOff(ctx)
	if err != nil || version != 0 || off.All || len(off.Groups) != 0 {
		t.Fatalf("no row: version %d off %+v err %v", version, off, err)
	}
	v1, before, err := store.WriteOff(ctx, Off{Groups: []string{GroupNodes}}, "a bug", "admin@example.com")
	if err != nil || v1 <= 0 || len(before.Groups) != 0 {
		t.Fatalf("first write: %d %+v %v", v1, before, err)
	}
	v2, before, err := store.WriteOff(ctx, Off{Clusters: []string{"c1"}}, "only c1", "admin@example.com")
	if err != nil || v2 <= v1 || len(before.Groups) != 1 || before.Groups[0] != GroupNodes {
		t.Fatalf("second write: %d after %d, before %+v, %v", v2, v1, before, err)
	}
	version, off, err = store.ReadOff(ctx)
	if err != nil || version != v2 || len(off.Clusters) != 1 || off.Clusters[0] != "c1" || len(off.Groups) != 0 {
		t.Fatalf("read: %d %+v %v", version, off, err)
	}
	var rows int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM shared_watch_switch`).Scan(&rows); err != nil || rows != 1 {
		t.Fatalf("rows %d (%v)", rows, err)
	}
	if _, err := pool.Exec(ctx, `UPDATE shared_watch_switch SET off = '"not a list"'::jsonb`); err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.ReadOff(ctx); !errors.Is(err, ErrBadDoc) {
		t.Fatalf("a stored value that is no list: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO shared_watch_switch (id, version, off, reason, updated_by) VALUES (2, 1, '{}', 'r', 'a')`); err == nil {
		t.Fatal("a second row was taken")
	}
}
