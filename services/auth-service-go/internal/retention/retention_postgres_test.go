package retention

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/auditsink"
	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
)

// Runs the real purge against PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL
// (same variable as services/pkg/dbmigrate; skipped when unset). A throwaway
// database is created, migrated with the real migrations, seeded with old and
// recent rows, purged, and dropped.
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
	name := fmt.Sprintf("retention_test_%d", time.Now().UnixNano())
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

func TestPostgresPurgeDeletesOnlyExpiredRows(t *testing.T) {
	pool := freshMigratedDatabase(t)
	ctx := context.Background()
	now := time.Date(2026, 9, 28, 12, 0, 0, 0, time.UTC)
	old := now.AddDate(0, 0, -400)    // beyond the audit window (365)
	middle := now.AddDate(0, 0, -200) // within it
	recent := now.AddDate(0, 0, -10)  // within it

	// One statement per Exec: the extended protocol does not take several
	// parameterised statements in one call.
	seed := []string{
		`INSERT INTO auth_users (id, name, email, password_hash) VALUES ('u1', 'U', 'u1@example.com', 'x')`,
		`INSERT INTO auth_audit_logs (service, action, created_at) VALUES
		   ('auth', 'user.login.success', $1), ('auth', 'user.login.success', $2), ('auth', 'user.login.success', $3)`,
		`INSERT INTO sessions (id, user_id, title, created_at, updated_at) VALUES
		   ('s-old', 'u1', 'old', $1, $1), ('s-mid', 'u1', 'mid', $2, $2), ('s-new', 'u1', 'new', $3, $3)`,
		`INSERT INTO messages (session_id, role, content, created_at) VALUES
		   ('s-old', 'user', 'a', $1), ('s-mid', 'user', 'b', $2), ('s-new', 'user', 'c', $3)`,
		`INSERT INTO session_contexts (session_id, state, cache, updated_at) VALUES
		   ('s-old', '{}', '{}', $1), ('s-mid', '{}', '{}', $2), ('s-new', '{}', '{}', $3)`,
		`INSERT INTO tool_approvals (id, session_id, user_id, user_email, cluster, tool, args, status, created_at, expires_at) VALUES
		   ('t-old', 's-old', 'u1', 'u1@example.com', 'self', 'k8s_scale', '{}', 'approved', $1, $1),
		   ('t-mid-in-new', 's-new', 'u1', 'u1@example.com', 'self', 'k8s_scale', '{}', 'approved', $2, $2),
		   ('t-new', 's-new', 'u1', 'u1@example.com', 'self', 'k8s_scale', '{}', 'pending', $3, $3)`,
	}
	for _, stmt := range seed {
		args := []any{old, middle, recent}
		if !strings.Contains(stmt, "$1") {
			args = nil
		}
		if _, err := pool.Exec(ctx, stmt, args...); err != nil {
			t.Fatalf("seed %q: %v", stmt[:40], err)
		}
	}

	res, err := Purger{Pool: pool, Cfg: Config{AuditDays: 365}}.Purge(ctx, now)
	if err != nil {
		t.Fatalf("purge: %v", err)
	}
	// audit: only the 400-day row. Every chat row stays, the old ones too: session-service purges them.
	if res.AuditRows != 1 {
		t.Fatalf("result = %+v, want audit 1", res)
	}
	for table, want := range map[string]int64{"auth_audit_logs": 2, "sessions": 3, "messages": 3, "session_contexts": 3, "tool_approvals": 3} {
		if n := count(t, pool, table); n != want {
			t.Fatalf("%s left = %d, want %d", table, n, want)
		}
	}

	// A second run finds nothing.
	again, err := Purger{Pool: pool, Cfg: Config{AuditDays: 365}}.Purge(ctx, now)
	if err != nil || !reflect.DeepEqual(again, Result{}) {
		t.Fatalf("second purge = %+v, %v; want zero", again, err)
	}
}

func TestPostgresPurgeBatches(t *testing.T) {
	pool := freshMigratedDatabase(t)
	ctx := context.Background()
	now := time.Now()
	total := BatchSize*2 + 7
	if _, err := pool.Exec(ctx,
		`INSERT INTO auth_audit_logs (service, action, created_at) SELECT 'auth', 'x', $1 FROM generate_series(1, $2)`,
		now.AddDate(0, 0, -400), total); err != nil {
		t.Fatal(err)
	}
	res, err := Purger{Pool: pool, Cfg: Config{AuditDays: 365}}.Purge(ctx, now)
	if err != nil || res.AuditRows != int64(total) {
		t.Fatalf("batched purge = %+v, %v; want %d rows", res, err, total)
	}
	if n := count(t, pool, "auth_audit_logs"); n != 0 {
		t.Fatalf("auth_audit_logs rows left = %d", n)
	}
}

// With audit sinks, rows past their window stay until every configured sink
// has sent them (auditsink.Floor); a configured sink with no cursor yet keeps
// everything.
func TestPostgresPurgeKeepsRowsSinksHaveNotSent(t *testing.T) {
	pool := freshMigratedDatabase(t)
	ctx := context.Background()
	now := time.Date(2026, 10, 5, 12, 0, 0, 0, time.UTC)
	old := now.AddDate(0, 0, -100)
	for i := 0; i < 4; i++ {
		if _, err := pool.Exec(ctx, `INSERT INTO auth_audit_logs (service, action, created_at) VALUES ('auth', 'user.login.success', $1)`, old); err != nil {
			t.Fatal(err)
		}
	}
	var first int64
	if err := pool.QueryRow(ctx, `SELECT min(id) FROM auth_audit_logs`).Scan(&first); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO audit_sink_cursors (sink_name, last_id) VALUES ('archive', $1), ('chat', $2)`, first+1, first+3); err != nil {
		t.Fatal(err)
	}
	purge := func(sinks ...string) Result {
		t.Helper()
		res, err := Purger{Pool: pool, Cfg: Config{AuditDays: 30},
			AuditFloor: func(ctx context.Context) (int64, error) { return auditsink.Floor(ctx, pool, sinks) }}.Purge(ctx, now)
		if err != nil {
			t.Fatalf("purge: %v", err)
		}
		return res
	}
	// a configured sink without a cursor: nothing goes
	if res := purge("archive", "chat", "new-sink"); res.AuditRows != 0 {
		t.Fatalf("deleted %d rows with a sink that has no cursor yet", res.AuditRows)
	}
	// floor = the slower sink (archive at first+1): two rows go, two stay
	if res := purge("archive", "chat"); res.AuditRows != 2 {
		t.Fatalf("deleted %d rows, want 2 (up to the slowest sink)", res.AuditRows)
	}
	var minLeft int64
	if err := pool.QueryRow(ctx, `SELECT min(id) FROM auth_audit_logs`).Scan(&minLeft); err != nil || minLeft != first+2 {
		t.Fatalf("lowest remaining id = %d (%v), want %d", minLeft, err, first+2)
	}
}

// Recordings past the audit window go with it — finished ones only.
func TestPostgresPurgeDropsOldFinishedRecordings(t *testing.T) {
	pool := freshMigratedDatabase(t)
	ctx := context.Background()
	now := time.Date(2026, 10, 5, 12, 0, 0, 0, time.UTC)
	old, recent := now.AddDate(0, 0, -100), now.AddDate(0, 0, -5)
	for _, row := range []struct {
		id, status string
		at         time.Time
	}{{"old-done", "uploaded", old}, {"old-cut", "interrupted", old}, {"old-live", "recording", old}, {"new-done", "uploaded", recent}} {
		if _, err := pool.Exec(ctx, `INSERT INTO session_recordings (id, kind, cluster, target, storage, started_at, status) VALUES ($1, 'exec', 'default', 'p', 'database', $2, $3)`, row.id, row.at, row.status); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := pool.Exec(ctx, `INSERT INTO session_recording_parts (recording_id, part_no, data) VALUES ('old-done', 0, 'x')`); err != nil {
		t.Fatal(err)
	}
	res, err := Purger{Pool: pool, Cfg: Config{AuditDays: 30}}.Purge(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	if res.SessionRecordings != 2 {
		t.Fatalf("deleted %d recordings, want 2 (old uploaded + old interrupted)", res.SessionRecordings)
	}
	if n := count(t, pool, "session_recordings"); n != 2 {
		t.Fatalf("left %d, want the live one and the recent one", n)
	}
	if n := count(t, pool, "session_recording_parts"); n != 0 {
		t.Fatalf("parts left %d, want 0 (cascade)", n)
	}
}

func TestPostgresPurgeDropsOldInvestigations(t *testing.T) {
	pool := freshMigratedDatabase(t)
	ctx := context.Background()
	now := time.Now().UTC()
	for i, at := range []time.Time{now.AddDate(0, 0, -120), now.AddDate(0, 0, -91), now.AddDate(0, 0, -10)} {
		if _, err := pool.Exec(ctx, `INSERT INTO alert_investigations (id, cluster, fingerprint, status, received_at) VALUES ($1, 'self', $2, 'done', $3)`,
			fmt.Sprintf("inv-%d", i), fmt.Sprintf("fp-%d", i), at); err != nil {
			t.Fatal(err)
		}
	}
	for i, at := range []time.Time{now.AddDate(0, 0, -100), now.AddDate(0, 0, -1)} {
		if _, err := pool.Exec(ctx, `INSERT INTO alert_inbox (id, cluster, fingerprint, starts_at, state, last_received_at) VALUES ($1, 'self', $2, $3, 'resolved', $3)`,
			fmt.Sprintf("al-%d", i), fmt.Sprintf("fp-%d", i), at); err != nil {
			t.Fatal(err)
		}
	}
	res, err := Purger{Pool: pool, Cfg: Config{InvestigationDays: 90}}.Purge(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	if res.Investigations != 2 || count(t, pool, "alert_investigations") != 1 {
		t.Fatalf("deleted %d, left %d; want 2 and 1", res.Investigations, count(t, pool, "alert_investigations"))
	}
	if res.InboxAlerts != 1 || count(t, pool, "alert_inbox") != 1 {
		t.Fatalf("inbox deleted %d, left %d; want 1 and 1", res.InboxAlerts, count(t, pool, "alert_inbox"))
	}
}

// An incident goes with the last of its alerts, once it has not changed for the window; one that still has an alert, or
// that changed within the window, stays.
func TestPostgresPurgeDropsIncidentsLeftWithoutAlerts(t *testing.T) {
	pool := freshMigratedDatabase(t)
	ctx := context.Background()
	now := time.Now().UTC()
	old, recent := now.AddDate(0, 0, -120), now.AddDate(0, 0, -1)
	for id, at := range map[string]time.Time{"inc-empty-old": old, "inc-kept": old, "inc-empty-recent": recent} {
		if _, err := pool.Exec(ctx, `INSERT INTO alert_incidents (id, cluster, updated_at) VALUES ($1, 'self', $2)`, id, at); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := pool.Exec(ctx, `INSERT INTO alert_inbox (id, cluster, fingerprint, starts_at, state, last_received_at, incident_id, incident_state) VALUES ('al-1', 'self', 'fp-1', $1, 'firing', $1, 'inc-kept', 'auto')`, recent); err != nil {
		t.Fatal(err)
	}
	res, err := Purger{Pool: pool, Cfg: Config{InvestigationDays: 90}}.Purge(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	if res.Incidents != 1 || count(t, pool, "alert_incidents") != 2 {
		t.Fatalf("incidents deleted %d, left %d; want 1 and 2", res.Incidents, count(t, pool, "alert_incidents"))
	}
}
