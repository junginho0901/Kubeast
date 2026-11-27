package retention

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
	"github.com/junginho0901/kubeast/services/session-service-go/internal/schemaref"
)

// Runs the real purge against PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (same variable as
// services/pkg/dbmigrate; skipped when unset): a throwaway database migrated with the real migrations, seeded with old
// and recent rows, purged, and dropped.
const testDatabaseURLEnv = "DBMIGRATE_TEST_DATABASE_URL"

func freshMigratedDatabase(t *testing.T) *pgxpool.Pool {
	t.Helper()
	raw := os.Getenv(testDatabaseURLEnv)
	if raw == "" {
		t.Skipf("%s not set: needs a PostgreSQL server", testDatabaseURLEnv)
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	name := fmt.Sprintf("chat_retention_test_%d", time.Now().UnixNano())
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatalf("create database: %v", err)
	}
	u, _ := url.Parse(raw)
	u.Path = "/" + name
	pool, err := pgxpool.New(ctx, u.String())
	if err != nil {
		t.Fatalf("pool: %v", err)
	}
	t.Cleanup(func() {
		pool.Close()
		_, _ = admin.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)")
		admin.Close(ctx)
	})
	if _, err := dbmigrate.Up(ctx, pool); err != nil {
		t.Fatalf("migrations: %v", err)
	}
	return pool
}

func count(t *testing.T, pool *pgxpool.Pool, table string) int64 {
	t.Helper()
	var n int64
	if err := pool.QueryRow(context.Background(), "SELECT count(*) FROM "+table).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// Only the chats past the window go: a conversation last active before the cut-off with its message and context, and
// an approval created before it in a live conversation; the live conversation and its newer approval stay.
func TestPostgresPurgeDeletesOnlyExpiredChats(t *testing.T) {
	pool := freshMigratedDatabase(t)
	ctx := context.Background()
	now := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	old, recent := now.AddDate(0, 0, -200), now.AddDate(0, 0, -10)
	seed := []string{
		`INSERT INTO sessions (id, user_id, title, created_at, updated_at) VALUES ('s-old', 'u1', 'old', $1, $1), ('s-new', 'u1', 'new', $2, $2)`,
		`INSERT INTO messages (session_id, role, content, created_at) VALUES ('s-old', 'user', 'a', $1), ('s-new', 'user', 'b', $2)`,
		`INSERT INTO session_contexts (session_id, state, cache, updated_at) VALUES ('s-old', '{}', '{}', $1), ('s-new', '{}', '{}', $2)`,
		`INSERT INTO tool_approvals (id, session_id, user_id, user_email, cluster, tool, args, status, created_at, expires_at) VALUES
		   ('t-old-in-new', 's-new', 'u1', 'u1@example.com', 'self', 'k8s_scale', '{}', 'rejected', $1, $1),
		   ('t-new-in-new', 's-new', 'u1', 'u1@example.com', 'self', 'k8s_scale', '{}', 'rejected', $2, $2)`,
	}
	for _, stmt := range seed {
		if _, err := pool.Exec(ctx, stmt, old, recent); err != nil {
			t.Fatalf("seed %q: %v", stmt[:40], err)
		}
	}

	res, err := Purger{Pool: pool, Cfg: Config{ChatDays: 180}}.Purge(ctx, now)
	if err != nil || res.Sessions != 1 || res.ToolApprovals != 1 {
		t.Fatalf("purge = %+v, %v; want sessions 1, tool_approvals 1", res, err)
	}
	for table, want := range map[string]int64{"sessions": 1, "messages": 1, "session_contexts": 1, "tool_approvals": 1} {
		if n := count(t, pool, table); n != want {
			t.Errorf("%s left = %d, want %d", table, n, want)
		}
	}
	var left string
	if err := pool.QueryRow(ctx, `SELECT string_agg(id, ',') FROM tool_approvals`).Scan(&left); err != nil || left != "t-new-in-new" {
		t.Fatalf("approvals left = %q, %v", left, err)
	}
}

// Every foreign key to sessions the migrated database has, whatever SQL made it, is cleared in a batch before the
// session rows go (TestExpiredSessionsGoAfterEveryTableThatNamesThem reads the migrations' SQL).
func TestPostgresExpiredSessionsGoAfterEveryTableThatReferencesThem(t *testing.T) {
	pool := freshMigratedDatabase(t)
	refs, err := schemaref.FromDatabase(context.Background(), pool)
	if err != nil {
		t.Fatal(err)
	}
	expiredStatementsClear(t, "the migrated database", refs)
}

// An install whose chat tables the ai-service ORM created before the migrations has no ON DELETE CASCADE on
// messages and session_contexts (the baseline's CREATE TABLE IF NOT EXISTS left them as they were).
func TestPostgresPurgeDeletesConversationsWhoseTablesDoNotCascade(t *testing.T) {
	pool := freshMigratedDatabase(t)
	ctx := context.Background()
	for _, table := range []string{"messages", "session_contexts"} {
		var name string
		if err := pool.QueryRow(ctx, `SELECT conname FROM pg_constraint WHERE conrelid = $1::regclass AND confrelid = 'sessions'::regclass AND contype = 'f'`, table).Scan(&name); err != nil {
			t.Fatalf("%s: foreign key: %v", table, err)
		}
		if _, err := pool.Exec(ctx, `ALTER TABLE `+table+` DROP CONSTRAINT `+pgx.Identifier{name}.Sanitize()+`, ADD FOREIGN KEY (session_id) REFERENCES sessions (id)`); err != nil {
			t.Fatalf("%s: foreign key as the ORM made it: %v", table, err)
		}
		var onDelete string
		if err := pool.QueryRow(ctx, `SELECT confdeltype FROM pg_constraint WHERE conrelid = $1::regclass AND confrelid = 'sessions'::regclass AND contype = 'f'`, table).Scan(&onDelete); err != nil || onDelete != "a" {
			t.Fatalf("%s: on delete %q (%v), want no action", table, onDelete, err)
		}
	}
	now := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	old, recent := now.AddDate(0, 0, -200), now.AddDate(0, 0, -10)
	seed := []string{
		`INSERT INTO sessions (id, user_id, title, created_at, updated_at) VALUES ('s-old', 'u1', 'old', $1, $1), ('s-new', 'u1', 'new', $2, $2)`,
		`INSERT INTO messages (session_id, role, content, created_at) VALUES ('s-old', 'user', 'a', $1), ('s-old', 'assistant', 'b', $1), ('s-new', 'user', 'c', $2)`,
		`INSERT INTO session_contexts (session_id, state, cache, updated_at) VALUES ('s-old', '{}', '{}', $1), ('s-new', '{}', '{}', $2)`,
	}
	for _, stmt := range seed {
		if _, err := pool.Exec(ctx, stmt, old, recent); err != nil {
			t.Fatalf("seed %q: %v", stmt[:40], err)
		}
	}
	// a recent approval in the old conversation: it goes with the conversation, not by its age
	if _, err := pool.Exec(ctx, `INSERT INTO tool_approvals (id, session_id, user_id, user_email, cluster, tool, args, status, created_at, expires_at)
		VALUES ('t-recent-in-old', 's-old', 'u1', 'u1@example.com', 'self', 'k8s_scale', '{}', 'rejected', $1, $1)`, recent); err != nil {
		t.Fatalf("seed approval: %v", err)
	}

	res, err := Purger{Pool: pool, Cfg: Config{ChatDays: 180}}.Purge(ctx, now)
	if err != nil {
		t.Fatalf("purge: %v", err)
	}
	if res.Sessions != 1 || res.ToolApprovals != 1 {
		t.Fatalf("result = %+v, want sessions 1, tool_approvals 1", res)
	}
	for table, want := range map[string]int64{"sessions": 1, "messages": 1, "session_contexts": 1, "tool_approvals": 0} {
		if n := count(t, pool, table); n != want {
			t.Errorf("%s left = %d, want %d", table, n, want)
		}
	}
	var left string
	if err := pool.QueryRow(ctx, "SELECT session_id FROM messages").Scan(&left); err != nil || left != "s-new" {
		t.Fatalf("remaining message is of %q, %v", left, err)
	}
}

// The tool approvals a purge deletes while approved, by age or with their idle conversation, are named in the run's
// record by ids and names, without the call's arguments; one deleted in another state is only counted.
func TestPostgresPurgeNamesTheApprovalsItDeletedWhileApproved(t *testing.T) {
	pool := freshMigratedDatabase(t)
	ctx := context.Background()
	now := time.Date(2026, 11, 21, 3, 0, 0, 0, time.UTC)
	old, recent := now.AddDate(0, 0, -200), now.AddDate(0, 0, -1)
	if _, err := pool.Exec(ctx, `INSERT INTO sessions (id, user_id, title, created_at, updated_at) VALUES ('s-idle', 'u1', 'idle', $1, $1), ('s-live', 'u1', 'live', $2, $2)`, old, recent); err != nil {
		t.Fatalf("seed sessions: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO tool_approvals (id, session_id, user_id, user_email, cluster, tool, args, status, created_at, expires_at, decided_at) VALUES
		   ('a-old-approved', 's-live', 'u1', 'u1@example.com', 'self', 'k8s_patch_resource', '{"env":"raw-arg-value"}', 'approved', $1, $1, $1),
		   ('a-old-executed', 's-live', 'u1', 'u1@example.com', 'self', 'k8s_scale', '{}', 'executed', $1, $1, $1),
		   ('a-idle-approved', 's-idle', 'u1', 'u1@example.com', 'prod', 'k8s_scale', '{}', 'approved', $2, $2, $2),
		   ('a-new-approved', 's-live', 'u1', 'u1@example.com', 'self', 'k8s_scale', '{}', 'approved', $2, $2, $2)`, old, recent); err != nil {
		t.Fatalf("seed approvals: %v", err)
	}

	w := &captureWriter{}
	res := Purger{Pool: pool, Cfg: Config{ChatDays: 180}, Audit: w, Now: func() time.Time { return now }}.RunOnce(ctx)
	if res.ToolApprovals != 3 || res.Sessions != 1 {
		t.Fatalf("result = %+v, want tool_approvals 3, sessions 1", res)
	}
	if len(w.recs) != 1 || w.recs[0].Result != audit.ResultSuccess {
		t.Fatalf("records = %+v", w.recs)
	}
	var after struct {
		OpenApprovals []OpenApproval `json:"open_approvals"`
	}
	if err := json.Unmarshal(w.recs[0].After, &after); err != nil {
		t.Fatal(err)
	}
	got := after.OpenApprovals
	slices.SortFunc(got, func(a, b OpenApproval) int { return strings.Compare(a.ID, b.ID) })
	want := []OpenApproval{
		{ID: "a-idle-approved", SessionID: "s-idle", Tool: "k8s_scale", Cluster: "prod", ApprovedAt: &recent},
		{ID: "a-old-approved", SessionID: "s-live", Tool: "k8s_patch_resource", Cluster: "self", ApprovedAt: &old},
	}
	if len(got) != len(want) {
		t.Fatalf("open_approvals = %+v, want %+v", got, want)
	}
	for i := range want {
		g, e := got[i], want[i]
		if g.ID != e.ID || g.SessionID != e.SessionID || g.Tool != e.Tool || g.Cluster != e.Cluster || g.ApprovedAt == nil || !g.ApprovedAt.Equal(*e.ApprovedAt) {
			t.Errorf("open_approvals[%d] = %+v, want %+v", i, g, e)
		}
	}
	if strings.Contains(string(w.recs[0].After), "raw-arg-value") {
		t.Fatalf("the record holds a call's argument: %s", w.recs[0].After)
	}
	var left string
	if err := pool.QueryRow(ctx, `SELECT string_agg(id, ',') FROM tool_approvals`).Scan(&left); err != nil || left != "a-new-approved" {
		t.Fatalf("approvals left = %q, %v", left, err)
	}
}

// More than BatchSize old conversations and approvals all go, BatchSize at a time.
func TestPostgresPurgeBatches(t *testing.T) {
	pool := freshMigratedDatabase(t)
	ctx := context.Background()
	now := time.Now()
	total := BatchSize*2 + 7
	for _, stmt := range []string{
		`INSERT INTO sessions (id, user_id, title, created_at, updated_at) SELECT 's-' || g, 'u1', 't', $1, $1 FROM generate_series(1, $2) g`,
		`INSERT INTO messages (session_id, role, content, created_at) SELECT 's-' || g, 'user', 'x', $1 FROM generate_series(1, $2) g`,
		`INSERT INTO tool_approvals (id, session_id, user_id, user_email, cluster, tool, args, status, created_at, expires_at)
		   SELECT 'a-' || g, 's-' || g, 'u1', 'u1@example.com', 'self', 'k8s_scale', '{}', 'rejected', $1, $1 FROM generate_series(1, $2) g`,
	} {
		if _, err := pool.Exec(ctx, stmt, now.AddDate(0, 0, -400), total); err != nil {
			t.Fatal(err)
		}
	}
	res, err := Purger{Pool: pool, Cfg: Config{ChatDays: 365}}.Purge(ctx, now)
	if err != nil || res.Sessions != int64(total) || res.ToolApprovals != int64(total) {
		t.Fatalf("batched purge = %+v, %v; want %d sessions and %d tool approvals", res, err, total, total)
	}
	for _, table := range []string{"sessions", "messages", "tool_approvals"} {
		if n := count(t, pool, table); n != 0 {
			t.Fatalf("%s rows left = %d", table, n)
		}
	}
}
