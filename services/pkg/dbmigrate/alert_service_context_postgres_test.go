package dbmigrate

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/stdlib"
)

// 00065 adds one nullable column: an investigation stored before it keeps its row with NULL there, Down takes only the
// column and Up puts it back.
func TestPostgresAlertServiceContextColumn(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 64); err != nil {
		t.Fatalf("UpTo 64: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO alert_investigations (id, cluster, fingerprint, status) VALUES ('old', 'c1', 'fp', 'done')`); err != nil {
		t.Fatalf("seed: %v", err)
	}
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up = %d, %v; want %d", v, err, Required)
	}
	var kept *string
	if err := pool.QueryRow(ctx, `SELECT service_context::text FROM alert_investigations WHERE id = 'old'`).Scan(&kept); err != nil || kept != nil {
		t.Fatalf("an investigation stored before 00065: service_context = %v, %v; want NULL", kept, err)
	}
	has := func() (column bool) {
		if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM information_schema.columns
			WHERE table_name = 'alert_investigations' AND column_name = 'service_context')`).Scan(&column); err != nil {
			t.Fatal(err)
		}
		return
	}
	if _, err := p.DownTo(ctx, 64); err != nil {
		t.Fatalf("DownTo 64: %v", err)
	}
	if has() {
		t.Fatal("after Down: the column is still there")
	}
	var n int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM alert_investigations`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("Down kept %d investigations, %v; want 1", n, err)
	}
	if v, err := Up(ctx, pool); err != nil || v != Required || !has() {
		t.Fatalf("Up after Down = %d, %v; want %d with the column", v, err, Required)
	}
}
