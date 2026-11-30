package retention

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// What PostgreSQL answers a statement that ran past statement_timeout.
var statementTimeout = &pgconn.PgError{Severity: "ERROR", Code: "57014", Message: "canceling statement due to statement timeout"}

// limitedDB holds rows past their window, rows[table] of them, and answers refusal when one statement deletes more than
// limit of cutTable's (messages: those of more than limit conversations, one each). tried keeps the number of rows each
// batch asked for, and deleted what it deleted, 0 for a batch that was refused.
type limitedDB struct {
	rows     map[string]int
	cutTable string
	limit    int
	refusal  error
	tried    []int
	deleted  []int
	// committed, when set, is called after each batch of conversations
	committed func()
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
	}
	d.rows[table] -= n
	return n, nil
}

func (d *limitedDB) Exec(_ context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	n, err := d.take(sql, args[1].(int))
	if err != nil {
		return pgconn.CommandTag{}, err
	}
	return pgconn.NewCommandTag(fmt.Sprintf("DELETE %d", n)), nil
}

// Query answers the tool approvals' delete by age, which returns its rows.
func (d *limitedDB) Query(_ context.Context, sql string, args ...any) (pgx.Rows, error) {
	n, err := d.take(sql, args[1].(int))
	if err != nil {
		return nil, err
	}
	return &fakeRows{approvals: slices.Repeat([]returnedApproval{{status: "approved"}}, n)}, nil
}

func (d *limitedDB) QueryRow(context.Context, string, ...any) pgx.Row { return fakeRow{} }
func (d *limitedDB) Begin(ctx context.Context) (pgx.Tx, error)        { return &limitedTx{db: d}, ctx.Err() }

type limitedTx struct {
	pgx.Tx
	db  *limitedDB
	ids []string
}

func (t *limitedTx) Query(_ context.Context, sql string, args ...any) (pgx.Rows, error) {
	if deletedTable.MatchString(sql) {
		return &fakeRows{}, nil
	}
	size := args[1].(int)
	t.db.tried = append(t.db.tried, size)
	t.db.deleted = append(t.db.deleted, 0)
	for i := range min(size, t.db.rows["sessions"]) {
		t.ids = append(t.ids, "s-"+strconv.Itoa(i))
	}
	return &fakeRows{ids: slices.Clone(t.ids)}, nil
}

func (t *limitedTx) Exec(_ context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	ids := args[0].([]string)
	if deletedTable.FindStringSubmatch(sql)[1] == t.db.cutTable && len(ids) > t.db.limit {
		return pgconn.CommandTag{}, t.db.refusal
	}
	return pgconn.NewCommandTag(fmt.Sprintf("DELETE %d", len(ids))), nil
}

func (t *limitedTx) Commit(context.Context) error {
	t.db.rows["sessions"] -= len(t.ids)
	t.db.deleted[len(t.db.deleted)-1] = len(t.ids)
	if t.db.committed != nil {
		t.db.committed()
	}
	return nil
}

func (*limitedTx) Rollback(context.Context) error { return nil }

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
		{"conversations", Config{ChatDays: 180}, map[string]int{"sessions": 12_000}, "messages", 1000,
			[]int{5000, 2500, 1250, 625, 625}, 12_000, func(r Result) int64 { return r.Sessions }},
		{"fewer conversations than a batch", Config{ChatDays: 180}, map[string]int{"sessions": 40}, "messages", 15,
			[]int{5000, 20, 10, 10, 10, 10, 10}, 40, func(r Result) int64 { return r.Sessions }},
		{"conversations nothing cuts", Config{ChatDays: 180}, map[string]int{"sessions": 12_000}, "messages", 12_000,
			[]int{5000, 5000, 5000}, 12_000, func(r Result) int64 { return r.Sessions }},
		{"recordings", Config{AuditDays: 365}, map[string]int{"session_recordings": 12_000}, "session_recordings", 2000,
			[]int{5000, 2500, 1250, 1250}, 12_000, func(r Result) int64 { return r.SessionRecordings }},
		{"tool approvals by age", Config{ChatDays: 180}, map[string]int{"tool_approvals": 12_000}, "tool_approvals", 2000,
			[]int{5000, 2500, 1250, 1250}, 12_000, func(r Result) int64 { return min(r.ToolApprovals, int64(len(r.OpenApprovals))) }},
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

// A conversation the database cuts by itself, and an error of another kind at any size, fail the window at once; what
// the batches before deleted is counted.
func TestABatchThatCannotBeMadeSmallerFailsItsWindow(t *testing.T) {
	now := time.Date(2026, 11, 26, 0, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name    string
		refusal error
		tried   []int
	}{
		{"one conversation alone past the limit", statementTimeout, []int{5000, 1}},
		{"a refused delete", sessionsStillNamed, []int{5000}},
		{"a lock that was not given", &pgconn.PgError{Severity: "ERROR", Code: "55P03", Message: "canceling statement due to lock timeout"}, []int{5000}},
		{"a run that was stopped", context.Canceled, []int{5000}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := &limitedDB{rows: map[string]int{"sessions": 3}, cutTable: "messages", refusal: tc.refusal}
			res, failed, err := Purger{Pool: db, Cfg: Config{ChatDays: 180}}.purge(context.Background(), now)
			if !errors.Is(err, tc.refusal) || !slices.Equal(failed, []string{"chat"}) {
				t.Fatalf("failed windows %v, error %v; want [chat] and %v", failed, err, tc.refusal)
			}
			if !slices.Equal(db.tried, tc.tried) || res.Sessions != 0 || db.rows["sessions"] != 3 {
				t.Errorf("batches of %v (want %v), counted %d, left %d", db.tried, tc.tried, res.Sessions, db.rows["sessions"])
			}
		})
	}
}
