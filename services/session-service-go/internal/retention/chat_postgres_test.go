package retention

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Against PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (freshMigratedDatabase; skipped when unset).

// waitForLockWait waits until a statement that starts with query waits for a lock in the test database.
func waitForLockWait(t *testing.T, pool *pgxpool.Pool, query string) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		var n int
		if err := pool.QueryRow(context.Background(),
			`SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND starts_with(query, $1)`,
			query).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n > 0 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("no %q waited for a lock", query)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// A conversation written to while the purge waits for its row has a new last activity: the purge leaves it with its
// messages and context, and deletes the next expired one.
func TestPostgresAConversationWrittenToWhileThePurgeWaitsForItStays(t *testing.T) {
	pool := freshMigratedDatabase(t)
	ctx := context.Background()
	now := time.Date(2026, 11, 26, 3, 0, 0, 0, time.UTC)
	seedRows(t, pool, now.AddDate(0, 0, -300),
		`INSERT INTO sessions (id, user_id, title, created_at, updated_at) VALUES ('s-again', 'u1', 't', $1, $1)`,
		`INSERT INTO session_contexts (session_id, state, cache, updated_at) VALUES ('s-again', '{}', '{}', $1)`)
	seedRows(t, pool, now.AddDate(0, 0, -200),
		`INSERT INTO sessions (id, user_id, title, created_at, updated_at) VALUES ('s-idle', 'u1', 't', $1, $1)`,
		`INSERT INTO messages (session_id, role, content, created_at) VALUES ('s-idle', 'user', 'x', $1)`)

	// what session-service's AddMessage runs
	write, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer write.Rollback(ctx)
	if _, err := write.Exec(ctx, `INSERT INTO messages (session_id, role, content, created_at) VALUES ('s-again', 'user', 'still there?', $1)`, now); err != nil {
		t.Fatal(err)
	}
	if _, err := write.Exec(ctx, `UPDATE sessions SET updated_at = $1 WHERE id = 's-again'`, now); err != nil {
		t.Fatal(err)
	}
	type answer struct {
		res Result
		err error
	}
	done := make(chan answer, 1)
	go func() {
		res, err := Purger{Pool: pool, Cfg: Config{ChatDays: 180}}.Purge(ctx, now)
		done <- answer{res, err}
	}()
	waitForLockWait(t, pool, "SELECT id FROM sessions WHERE updated_at <")
	if err := write.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if got := <-done; got.err != nil || got.res.Sessions != 1 {
		t.Fatalf("purge = %+v, %v; want one session", got.res, got.err)
	}
	var left string
	if err := pool.QueryRow(ctx, `SELECT string_agg(s.id || ' ' || m.content, ',') FROM sessions s JOIN messages m ON m.session_id = s.id JOIN session_contexts c ON c.session_id = s.id`).Scan(&left); err != nil || left != "s-again still there?" {
		t.Fatalf("left %q, %v; want s-again with its message and context", left, err)
	}
}

// A card made for a conversation whose batch is under way waits for the batch and is refused, as its conversation is
// gone: tool_approvals does not cascade, so one added after the batch deleted the others would refuse the conversation's
// delete, and the batch with it.
func TestPostgresACardMadeDuringItsConversationsBatchIsRefusedAndTheBatchGoesOn(t *testing.T) {
	pool := freshMigratedDatabase(t)
	ctx := context.Background()
	now := time.Date(2026, 11, 26, 3, 0, 0, 0, time.UTC)
	const card = `INSERT INTO tool_approvals (id, session_id, user_id, user_email, cluster, tool, args, status, created_at, expires_at)
		VALUES ('a-late', 's-old', 'u1', 'u1@example.com', 'self', 'k8s_scale', '{}', 'pending', $1, $1)`
	seedRows(t, pool, now.AddDate(0, 0, -200),
		`INSERT INTO sessions (id, user_id, title, created_at, updated_at) VALUES ('s-old', 'u1', 't', $1, $1)`,
		`INSERT INTO messages (session_id, role, content, created_at) VALUES ('s-old', 'user', 'x', $1)`)

	// the batch is held at its messages, past the delete of the conversation's approvals
	held, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer held.Rollback(ctx)
	if _, err := held.Exec(ctx, `SELECT id FROM messages WHERE session_id = 's-old' FOR UPDATE`); err != nil {
		t.Fatal(err)
	}
	purged := make(chan error, 1)
	go func() {
		_, err := Purger{Pool: pool, Cfg: Config{ChatDays: 180}}.Purge(ctx, now)
		purged <- err
	}()
	waitForLockWait(t, pool, "DELETE FROM messages")
	made := make(chan error, 1)
	go func() {
		_, err := pool.Exec(ctx, card, now)
		made <- err
	}()
	waitForLockWait(t, pool, "INSERT INTO tool_approvals")
	if err := held.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-purged; err != nil {
		t.Fatalf("purge: %v", err)
	}
	var pgErr *pgconn.PgError
	if err := <-made; !errors.As(err, &pgErr) || pgErr.Code != "23503" {
		t.Fatalf("the card made meanwhile: %v, want its conversation missing (23503)", err)
	}
	for _, table := range []string{"sessions", "messages", "tool_approvals"} {
		if n := count(t, pool, table); n != 0 {
			t.Errorf("%s left = %d, want 0", table, n)
		}
	}
}
