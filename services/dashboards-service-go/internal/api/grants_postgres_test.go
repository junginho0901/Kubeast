package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// A save of a private dashboard and a giving of it that cross: whichever holds the row first, the other sees what it left
// and is refused.
func TestPostgres_ASaveAndAGivingThatCross(t *testing.T) {
	for _, c := range []struct {
		name string
		// held is what the one that came first does in its transaction
		held string
		give bool // the one that waits is the giving, not the save
	}{
		{"given first", `INSERT INTO dash_dashboard_grants (dashboard_id, kind, principal, origin, level, created_by)
			VALUES ($1, 'user', 'u-in', 'share', 'view', 'u-writer')`, false},
		{"saved first", `UPDATE dash_dashboards SET version = version + 1 WHERE id = $1`, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			pool := freshMigratedDatabase(t)
			execSQL(t, pool, `INSERT INTO auth_users (id, name, email, password_hash) VALUES ($1, 'In', 'in@example.com', 'x')`, reader.UserID)
			hs := provisionedHarness(pool, t)
			e := hs.create(writer, doc("web"), "private")
			id := e.Dashboard.Metadata.ID
			ctx := context.Background()
			tx, err := pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = tx.Rollback(ctx) }()
			if _, err := tx.Exec(ctx, `SELECT 1 FROM dash_dashboards WHERE id = $1 FOR UPDATE`, id); err != nil {
				t.Fatal(err)
			}
			if _, err := tx.Exec(ctx, c.held, id); err != nil {
				t.Fatal(err)
			}
			done := make(chan *httptest.ResponseRecorder, 1)
			go func() {
				if c.give {
					done <- hs.giveTo(writer, id, "user", reader.UserID, "view")
					return
				}
				done <- hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": e.Dashboard})
			}()
			select {
			case rec := <-done:
				t.Fatalf("it did not wait for the row: %d %s", rec.Code, rec.Body.String())
			case <-time.After(500 * time.Millisecond):
			}
			if err := tx.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			if rec := <-done; rec.Code != http.StatusConflict {
				t.Fatalf("= %d %s, want 409", rec.Code, rec.Body.String())
			}
		})
	}
}
