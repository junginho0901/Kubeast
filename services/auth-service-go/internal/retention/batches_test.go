package retention

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// What PostgreSQL answers a statement that ran past statement_timeout.
var statementTimeout = &pgconn.PgError{Severity: "ERROR", Code: "57014", Message: "canceling statement due to statement timeout"}

// limitedDB holds rows past their window, rows[table] of them, and answers refusal when one statement deletes more than
// limit of cutTable's. tried keeps the number of rows each batch of cutTable asked for, and deleted what it deleted, 0
// for a batch that was refused. A statement after the context ended gets the context's error, as from the pool.
type limitedDB struct {
	rows     map[string]int
	cutTable string
	limit    int
	refusal  error
	tried    []int
	deleted  []int
	// afterBatch, when set, is called after each batch of cutTable that deleted rows
	afterBatch func()
}

var deletedTable = regexp.MustCompile(`^DELETE FROM (\w+) `)

// take deletes at most size rows of the statement's table, as many as are left.
func (d *limitedDB) take(sql string, size int) (int, error) {
	table := deletedTable.FindStringSubmatch(sql)[1]
	n := min(size, d.rows[table])
	if table == d.cutTable {
		d.tried = append(d.tried, size)
		if n > d.limit {
			d.deleted = append(d.deleted, 0)
			return 0, d.refusal
		}
		d.deleted = append(d.deleted, n)
		if n > 0 && d.afterBatch != nil {
			defer d.afterBatch()
		}
	}
	d.rows[table] -= n
	return n, nil
}

func (d *limitedDB) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	if err := ctx.Err(); err != nil {
		return pgconn.CommandTag{}, err
	}
	n, err := d.take(sql, args[1].(int))
	if err != nil {
		return pgconn.CommandTag{}, err
	}
	return pgconn.NewCommandTag(fmt.Sprintf("DELETE %d", n)), nil
}

func (d *limitedDB) QueryRow(context.Context, string, ...any) pgx.Row { return fakeRow{} }

func sum(ns []int) (total int) {
	for _, n := range ns {
		total += n
	}
	return total
}

// A batch the database cuts at statement_timeout is tried again with half of what it took, and the run goes on at that
// size until nothing is left: no window fails and the counts are those of one that was never cut.
func TestABatchCutByTheStatementLimitIsTriedAgainWithFewerRows(t *testing.T) {
	now := time.Date(2026, 11, 26, 0, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name     string
		cfg      Config
		rows     map[string]int
		cutTable string
		limit    int
		tried    []int // the first batches
		total    int
		count    func(Result) int64
	}{
		{"audit rows", Config{AuditDays: 365}, map[string]int{"auth_audit_logs": 12_000}, "auth_audit_logs", 2000,
			[]int{5000, 2500, 1250, 1250}, 12_000, func(r Result) int64 { return r.AuditRows }},
		{"recordings", Config{AuditDays: 365}, map[string]int{"session_recordings": 12_000}, "session_recordings", 2000,
			[]int{5000, 2500, 1250, 1250}, 12_000, func(r Result) int64 { return r.SessionRecordings }},
		{"recordings nothing cuts", Config{AuditDays: 365}, map[string]int{"session_recordings": 12_000}, "session_recordings", 12_000,
			[]int{5000, 5000, 5000}, 12_000, func(r Result) int64 { return r.SessionRecordings }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := &limitedDB{rows: tc.rows, cutTable: tc.cutTable, limit: tc.limit, refusal: statementTimeout}
			res, failed, err := Purger{Pool: db, Cfg: tc.cfg}.purge(context.Background(), now)
			if err != nil || len(failed) != 0 {
				t.Fatalf("failed windows %v, error %v; want none", failed, err)
			}
			if got := tc.count(res); got != int64(tc.total) || sum(db.deleted) != tc.total {
				t.Errorf("counted %d, deleted %d, want %d", got, sum(db.deleted), tc.total)
			}
			if len(db.tried) < len(tc.tried) || !slices.Equal(db.tried[:len(tc.tried)], tc.tried) {
				t.Errorf("batches of %v, want %v first", db.tried, tc.tried)
			}
		})
	}
}

// A row the database cuts by itself, and an error of another kind at any size, fail the window at once; what the
// batches before deleted is counted.
func TestABatchThatCannotBeMadeSmallerFailsItsWindow(t *testing.T) {
	now := time.Date(2026, 11, 26, 0, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name    string
		refusal error
		tried   []int
	}{
		{"one recording alone past the limit", statementTimeout, []int{5000, 2500, 1250, 625, 312, 156, 78, 39, 19, 9, 4, 2, 1}},
		{"a refused delete", errors.New("refused"), []int{5000}},
		{"a lock that was not given", &pgconn.PgError{Severity: "ERROR", Code: "55P03", Message: "canceling statement due to lock timeout"}, []int{5000}},
		{"a run that was stopped", context.Canceled, []int{5000}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := &limitedDB{rows: map[string]int{"session_recordings": 3}, cutTable: "session_recordings", refusal: tc.refusal}
			res, failed, err := Purger{Pool: db, Cfg: Config{AuditDays: 365}}.purge(context.Background(), now)
			if !errors.Is(err, tc.refusal) || !slices.Equal(failed, []string{"audit"}) {
				t.Fatalf("failed windows %v, error %v; want [audit] and %v", failed, err, tc.refusal)
			}
			if !slices.Equal(db.tried, tc.tried) || res.SessionRecordings != 0 || db.rows["session_recordings"] != 3 {
				t.Errorf("batches of %v (want %v), counted %d, left %d", db.tried, tc.tried, res.SessionRecordings, db.rows["session_recordings"])
			}
		})
	}
}
