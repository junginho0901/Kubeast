package dbmigrate

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/stdlib"
)

// The migration goes up, down and up again: goose runs the Down of the library variables as written, whose data half is
// held by internal/store of dashboards-service.
func TestPostgresLibraryVariablesDownAndUpAgain(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	if _, err := Up(ctx, pool); err != nil {
		t.Fatalf("Up: %v", err)
	}
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.DownTo(ctx, 62); err != nil {
		t.Fatalf("DownTo 62: %v", err)
	}
	var tables int
	const count = `SELECT count(*) FROM information_schema.tables WHERE table_name IN ('dash_library_variables', 'dash_library_variable_uses')`
	if err := pool.QueryRow(ctx, count).Scan(&tables); err != nil || tables != 0 {
		t.Fatalf("after Down: %d tables (%v)", tables, err)
	}
	if _, err := Up(ctx, pool); err != nil {
		t.Fatalf("Up again: %v", err)
	}
	if err := pool.QueryRow(ctx, count).Scan(&tables); err != nil || tables != 2 {
		t.Fatalf("after Up again: %d tables (%v)", tables, err)
	}
}
