package store

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
)

// The delete of a library panel holds its row first and a dashboard save that links it comes while that waits: the
// save must wait for the delete and then not find the panel, so no use of a deleted library panel is left. The order is
// fixed here; the race test beside it leaves the order to the scheduler and passes without the row lock in syncUses.
func TestPostgres_ASaveThatLinksWaitsForTheDeleteHoldingTheRowFirst(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	l := newLibrary(t, s, "order"+uuid.NewString()[:8], "")
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := holdLibrary(ctx, tx, l.ID, nil); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := s.Create(ctx, Dashboard{Doc: linkedTestDoc("o"+uuid.NewString()[:8], map[string]string{"p": l.ID}), Owner: "u1", Visibility: Shared}, "x", keepAll)
		done <- err
	}()
	select {
	case err := <-done:
		t.Fatalf("the save did not wait for the delete holding the row: %v", err)
	case <-time.After(500 * time.Millisecond):
	}
	if _, err := tx.Exec(ctx, `UPDATE dash_library_panels SET deleted_at = now() WHERE id = $1`, l.ID); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err == nil {
		t.Fatal("the save linked a library panel deleted while it waited")
	}
	var n int
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM dash_library_panel_uses WHERE library_panel_id = $1`, l.ID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("%d uses of a deleted library panel", n)
	}
}
