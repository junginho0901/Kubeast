package dbmigrate

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
)

const chatIndex = "idx_messages_session_id_created_at_id"

// A chat's reads as the services send them: ai-service's last messages of a turn (app/database.py get_messages,
// SQLAlchemy) and session-service's pages (internal/repository GetMessages, GetMessagesBefore).
const (
	aiLastMessages = `SELECT messages.id, messages.session_id, messages.role, messages.content, messages.tool_calls, messages.usage, messages.created_at
FROM messages
WHERE messages.session_id = $1::VARCHAR ORDER BY messages.created_at DESC, messages.id DESC
 LIMIT $2::INTEGER`
	chatPage = `SELECT id, session_id, role, content, tool_calls, usage, created_at
		FROM messages
		WHERE session_id = $1
		ORDER BY created_at DESC, id DESC
		LIMIT $2`
	chatPageBefore = `SELECT id, session_id, role, content, tool_calls, usage, created_at
		FROM messages
		WHERE session_id = $1
		  AND (created_at, id) < (SELECT created_at, id FROM messages WHERE id = $2 AND session_id = $1)
		ORDER BY created_at DESC, id DESC
		LIMIT $3`
)

// After 00045 a chat's newest page and the page before one of its messages come from the new index in the order they
// are answered, with no sort and no read of the chat's other messages, in a table of 2 001 chats whose rows lie mixed
// as chats written at the same time leave them: 2 000 of about 50 messages and one of 5 000 ("s-long"). The reads
// that went through idx_messages_session_id go through the new index, the old one is gone, and Down puts it back.
func TestPostgresChatReadsUseTheSessionTimeIndex(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 44); err != nil {
		t.Fatalf("UpTo 44: %v", err)
	}
	for _, seed := range []string{
		`INSERT INTO sessions (id, user_id, title) SELECT 's-' || g, 'u-' || (g % 20), 'chat' FROM generate_series(1, 2000) g`,
		`INSERT INTO sessions (id, user_id, title) VALUES ('s-long', 'u-1', 'chat')`,
		`INSERT INTO messages (session_id, role, content, created_at)
		 SELECT CASE WHEN g % 21 = 0 THEN 's-long' ELSE 's-' || (1 + g % 2000) END,
		        (ARRAY['user', 'assistant'])[1 + g % 2], 'message ' || g,
		        localtimestamp - (105000 - g) * interval '1 second'
		 FROM generate_series(1, 105000) g`,
		`ANALYZE sessions`,
		`ANALYZE messages`,
	} {
		if _, err := pool.Exec(ctx, seed); err != nil {
			t.Fatalf("seed: %v", err)
		}
	}
	t.Logf("at 44,ai-service's last 100 of s-long:\n%s", explainAnalyze(t, ctx, pool, aiLastMessages, "s-long", 100))

	start := time.Now()
	if _, err := p.UpTo(ctx, 45); err != nil {
		t.Fatalf("UpTo 45: %v", err)
	}
	t.Logf("00045 on 105 000 messages took %s", time.Since(start).Round(time.Millisecond))
	if got, want := messageIndexes(t, ctx, pool), chatIndex+" messages_pkey"; got != want {
		t.Fatalf("indexes of messages after Up: %s, want %s", got, want)
	}
	if valid, def := indexState(t, ctx, pool, chatIndex); !valid || !strings.HasSuffix(def, "(session_id, created_at DESC, id DESC)") {
		t.Fatalf("%s valid=%v %q", chatIndex, valid, def)
	}
	t.Logf("at 45,ai-service's last 100 of s-long:\n%s", explainAnalyze(t, ctx, pool, aiLastMessages, "s-long", 100))

	var middle int
	if err := pool.QueryRow(ctx,
		`SELECT id FROM messages WHERE session_id = 's-long' ORDER BY created_at DESC, id DESC OFFSET 2500 LIMIT 1`,
	).Scan(&middle); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name        string
		sql         string
		args        []any
		inOrder     bool // the index gives the rows in the order asked: no Sort
		bothColumns bool // (created_at, id) < … is a condition of the index, not a filter on its rows
	}{
		{"ai-service's last 100 of a long chat", aiLastMessages, []any{"s-long", 100}, true, false},
		{"ai-service's last 100 of a chat of 50", aiLastMessages, []any{"s-7", 100}, false, false},
		{"session-service's newest page of a long chat (GetMessages)", chatPage, []any{"s-long", 100}, true, false},
		{"session-service's page before a message in the middle of a long chat (GetMessagesBefore)", chatPageBefore, []any{"s-long", middle, 100}, true, true},
		{"session-service's newest message of a chat of 50 (stillAsked)", chatPage, []any{"s-7", 1}, true, false},
		{"session-service's count of a chat (GetMessageCount)", `SELECT COUNT(*) FROM messages WHERE session_id = $1`, []any{"s-7"}, false, false},
		{"a chat's delete (DeleteSession)", `DELETE FROM messages WHERE session_id = $1`, []any{"s-7"}, false, false},
		{"the retention purge's delete", `DELETE FROM messages WHERE session_id = ANY($1)`, []any{[]string{"s-1", "s-2", "s-3"}}, false, false},
	} {
		plan := explain(t, ctx, pool, c.sql, c.args...)
		t.Logf("%s:\n%s", c.name, plan)
		if !strings.Contains(plan, chatIndex) || strings.Contains(plan, "Seq Scan on messages") {
			t.Errorf("%s: want a read through %s, not the whole table; plan:\n%s", c.name, chatIndex, plan)
		}
		if c.inOrder && strings.Contains(plan, "Sort") {
			t.Errorf("%s: want the rows in the index's order, not sorted; plan:\n%s", c.name, plan)
		}
		if c.bothColumns && !indexCondHolds(plan, "ROW(created_at, id) <") {
			t.Errorf("%s: want (created_at, id) as a condition of the index; plan:\n%s", c.name, plan)
		}
	}

	if _, err := p.DownTo(ctx, 44); err != nil {
		t.Fatalf("DownTo 44: %v", err)
	}
	if got, want := messageIndexes(t, ctx, pool), "idx_messages_session_id messages_pkey"; got != want {
		t.Fatalf("indexes of messages after Down: %s, want %s", got, want)
	}
	if v, err := Version(ctx, pool); err != nil || v != 44 {
		t.Fatalf("Version after Down = %d, %v; want 44", v, err)
	}
	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up after Down = %d, %v; want %d", v, err, Required)
	}
}

// A build of 00045 cut short leaves an invalid index of its name and no version recorded, so goose runs the file
// again at the next start: it drops that index and builds it whole.
func TestPostgresChatIndexCutShortIsBuiltAgain(t *testing.T) {
	pool := freshDatabase(t)
	ctx := context.Background()
	p, err := newProvider(stdlib.OpenDBFromPool(pool))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.UpTo(ctx, 44); err != nil {
		t.Fatalf("UpTo 44: %v", err)
	}
	for _, seed := range []string{
		`INSERT INTO sessions (id, user_id, title) VALUES ('s-1', 'u-1', 'chat')`,
		`INSERT INTO messages (session_id, role, content) VALUES ('s-1', 'user', 'one'), ('s-1', 'assistant', 'two')`,
	} {
		if _, err := pool.Exec(ctx, seed); err != nil {
			t.Fatalf("seed: %v", err)
		}
	}
	// A unique build fails on the chat's two messages and leaves its index invalid, as a build cut short does.
	if _, err := pool.Exec(ctx, `CREATE UNIQUE INDEX CONCURRENTLY `+chatIndex+` ON messages (session_id)`); err == nil {
		t.Fatal("the unique build on two messages of one chat succeeded")
	}
	if valid, def := indexState(t, ctx, pool, chatIndex); valid || def == "" {
		t.Fatalf("before Up: %s valid=%v %q, want an invalid index", chatIndex, valid, def)
	}

	if v, err := Up(ctx, pool); err != nil || v != Required {
		t.Fatalf("Up = %d, %v; want %d", v, err, Required)
	}
	if valid, def := indexState(t, ctx, pool, chatIndex); !valid || !strings.HasSuffix(def, "(session_id, created_at DESC, id DESC)") {
		t.Fatalf("after Up: %s valid=%v %q", chatIndex, valid, def)
	}
	if got, want := messageIndexes(t, ctx, pool), chatIndex+" messages_pkey"; got != want {
		t.Fatalf("indexes of messages after Up: %s, want %s", got, want)
	}
}

// messageIndexes names the indexes of messages in order, one space between.
func messageIndexes(t *testing.T, ctx context.Context, pool *pgxpool.Pool) string {
	t.Helper()
	rows, err := pool.Query(ctx, `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'messages' ORDER BY indexname`)
	if err != nil {
		t.Fatal(err)
	}
	names, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	return strings.Join(names, " ")
}

// indexState says whether the index is valid and how it is defined; "" when there is none.
func indexState(t *testing.T, ctx context.Context, pool *pgxpool.Pool, name string) (bool, string) {
	t.Helper()
	var valid bool
	var def string
	err := pool.QueryRow(ctx,
		`SELECT i.indisvalid, pg_get_indexdef(i.indexrelid) FROM pg_index i WHERE i.indexrelid = to_regclass($1)`, name,
	).Scan(&valid, &def)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, ""
	}
	if err != nil {
		t.Fatal(err)
	}
	return valid, def
}

// indexCondHolds says whether one Index Cond line of the plan holds text.
func indexCondHolds(plan, text string) bool {
	for _, line := range strings.Split(plan, "\n") {
		if strings.Contains(line, "Index Cond:") && strings.Contains(line, text) {
			return true
		}
	}
	return false
}

// explainAnalyze runs the read and returns its plan with the rows and pages it read (no timing, which varies).
func explainAnalyze(t *testing.T, ctx context.Context, pool *pgxpool.Pool, sql string, args ...any) string {
	t.Helper()
	rows, err := pool.Query(ctx, "EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, SUMMARY OFF) "+sql, args...)
	if err != nil {
		t.Fatalf("EXPLAIN ANALYZE %s: %v", sql, err)
	}
	lines, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	return strings.Join(lines, "\n")
}
