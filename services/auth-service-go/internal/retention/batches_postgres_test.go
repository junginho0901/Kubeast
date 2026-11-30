package retention

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/dbsession"
)

// Against PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (freshMigratedDatabase; skipped when unset).

// Conversations whose messages take longer to delete than statement_timeout (40 ms a message here, 64 of them, with a
// limit of 1 s) are deleted in smaller batches by the same run. The recent conversation stays.
func TestPostgresConversationsPastTheStatementLimitAreDeletedInSmallerBatches(t *testing.T) {
	pool := freshMigratedDatabase(t)
	ctx := context.Background()
	now := time.Date(2026, 11, 26, 3, 0, 0, 0, time.UTC)
	for _, stmt := range []string{
		`INSERT INTO sessions (id, user_id, title, created_at, updated_at) SELECT 's-' || g, 'u1', 't', $1, $1 FROM generate_series(1, 64) g`,
		`INSERT INTO messages (session_id, role, content, created_at) SELECT 's-' || g, 'assistant', 'x', $1 FROM generate_series(1, 64) g`,
		`INSERT INTO session_contexts (session_id, state, cache, updated_at) SELECT 's-' || g, '{}', '{}', $1 FROM generate_series(1, 64) g`,
	} {
		seedRows(t, pool, now.AddDate(0, 0, -200), stmt)
	}
	seedRows(t, pool, now.AddDate(0, 0, -1),
		`INSERT INTO sessions (id, user_id, title, created_at, updated_at) VALUES ('s-recent', 'u1', 't', $1, $1)`,
		`INSERT INTO messages (session_id, role, content, created_at) VALUES ('s-recent', 'user', 'x', $1)`)
	seedRows(t, pool, now,
		`CREATE FUNCTION slow_delete() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN PERFORM pg_sleep(0.04); RETURN OLD; END'`,
		`CREATE TRIGGER slow_delete BEFORE DELETE ON messages FOR EACH ROW EXECUTE FUNCTION slow_delete()`)
	cfg := pool.Config()
	dbsession.Limits{StatementTimeout: time.Second}.Apply(&cfg.ConnConfig.Config)
	limited, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(limited.Close)

	w := &captureWriter{}
	res := Purger{Pool: limited, Cfg: Config{ChatDays: 180}, Audit: w, Now: func() time.Time { return now }}.RunOnce(ctx)
	if res.Sessions != 64 || len(w.recs) != 1 || w.recs[0].Result != audit.ResultSuccess {
		t.Fatalf("result %+v, records %+v; want 64 sessions and one success", res, w.recs)
	}
	var after struct {
		FailedWindows []string `json:"failed_windows"`
		Sessions      int64    `json:"sessions"`
	}
	if err := json.Unmarshal(w.recs[0].After, &after); err != nil || len(after.FailedWindows) != 0 || after.Sessions != 64 {
		t.Fatalf("record after %s (%v)", w.recs[0].After, err)
	}
	for table, want := range map[string]int64{"sessions": 1, "messages": 1, "session_contexts": 0} {
		if n := count(t, pool, table); n != want {
			t.Errorf("%s left = %d, want %d", table, n, want)
		}
	}
}

// stoppingDB ends the run's context as its second batch of conversations begins, as SIGTERM would.
type stoppingDB struct {
	*pgxpool.Pool
	stop    context.CancelFunc
	batches int
}

func (d *stoppingDB) Begin(ctx context.Context) (pgx.Tx, error) {
	if d.batches++; d.batches == 2 {
		d.stop()
	}
	return d.Pool.Begin(ctx)
}

// A run the service's stop cuts after its first batch leaves a row with what that batch deleted, written by the
// service's audit store.
func TestPostgresARunStoppedBetweenBatchesWritesItsRow(t *testing.T) {
	pool := freshMigratedDatabase(t)
	now := time.Date(2026, 11, 26, 3, 0, 0, 0, time.UTC)
	seedRows(t, pool, now.AddDate(0, 0, -300),
		`INSERT INTO sessions (id, user_id, title, created_at, updated_at) VALUES ('s-first', 'u1', 't', $1, $1)`)
	seedRows(t, pool, now.AddDate(0, 0, -1),
		`INSERT INTO tool_approvals (id, session_id, user_id, user_email, cluster, tool, args, status, created_at, expires_at, decided_at)
		 VALUES ('a-open', 's-first', 'u1', 'u1@example.com', 'self', 'k8s_scale', '{}', 'approved', $1, $1, $1)`)
	if _, err := pool.Exec(context.Background(),
		`INSERT INTO sessions (id, user_id, title, created_at, updated_at) SELECT 's-' || g, 'u1', 't', $1, $1 FROM generate_series(1, $2) g`,
		now.AddDate(0, 0, -200), BatchSize); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	Purger{Pool: &stoppingDB{Pool: pool, stop: cancel}, Cfg: Config{ChatDays: 180}, Audit: audit.NewPostgresStore(pool, audit.ServiceAuth),
		Now: func() time.Time { return now }}.turn(ctx, PGLock{Pool: pool})

	if n := count(t, pool, "sessions"); n != 1 {
		t.Fatalf("sessions left = %d, want 1 (one batch deleted)", n)
	}
	var result, after string
	if err := pool.QueryRow(context.Background(), `SELECT result, after::text FROM auth_audit_logs WHERE action = $1`, Action).Scan(&result, &after); err != nil {
		t.Fatalf("the stopped run's row: %v", err)
	}
	var got struct {
		Sessions      int64          `json:"sessions"`
		OpenApprovals []OpenApproval `json:"open_approvals"`
	}
	if err := json.Unmarshal([]byte(after), &got); err != nil {
		t.Fatal(err)
	}
	if result != audit.ResultFailure || got.Sessions != BatchSize || len(got.OpenApprovals) != 1 || got.OpenApprovals[0].ID != "a-open" {
		t.Fatalf("row %s %s, want a failure with %d sessions and a-open", result, after, BatchSize)
	}
}
