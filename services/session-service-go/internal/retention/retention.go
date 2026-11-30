// Package retention deletes the AI chats whose retention period has passed.
//
// session-service writes the chat tables, so it also deletes them past their
// window; auth-service purges the audit, review and investigation rows (its
// internal/retention). One window, in days, off (0) by default:
//
//   - ChatDays: AI chat sessions by last activity (sessions.updated_at) with
//     their messages, session_contexts and tool approvals, and tool approval
//     requests by created_at (their decisions are already in the audit log as
//     ai.tool.approve / ai.tool.reject; one deleted while still approved had
//     no outcome of its call written, and the run's record names it in
//     open_approvals).
//
// Deletes run in batches so a first purge on an old database does not hold a
// long lock; a batch the database cuts at statement_timeout is tried again with
// fewer rows. PostgreSQL's autovacuum reclaims the space for reuse. Every run is
// recorded as an audit record admin.retention.purge (actor "system"), the
// action auth-service records its own runs with, holding the chat window's
// fields only.
package retention

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// Action is the audit action written for every purge run.
const Action = "admin.retention.purge"

// BatchSize bounds the rows one DELETE statement takes (for a batch of conversations, the conversations).
const BatchSize = 5000

// recordWait bounds the row of a run that was stopped part way, which has a context of its own.
const recordWait = 5 * time.Second

// window is the name the run's record gives the chat window in failed_windows when its deletes failed, as
// auth-service names its own; a run that failed before them (its lock could not be asked, no pool) names none.
const window = "chat"

// Config is the retention policy. Zero keeps the chats forever.
type Config struct {
	ChatDays int
}

// Enabled reports whether the window is set.
func (c Config) Enabled() bool { return c.ChatDays > 0 }

// Validate rejects a negative window.
func (c Config) Validate() error {
	if c.ChatDays < 0 {
		return fmt.Errorf("retention: days must be 0 or positive (chat=%d)", c.ChatDays)
	}
	return nil
}

// Cutoff returns the timestamp before which chats are deleted (zero when off), in UTC, as the TIMESTAMP columns it
// is compared with hold it.
func (c Config) Cutoff(now time.Time) time.Time {
	if c.ChatDays > 0 {
		return now.UTC().AddDate(0, 0, -c.ChatDays)
	}
	return time.Time{}
}

// Result counts what one run deleted.
type Result struct {
	Sessions      int64 `json:"sessions"`
	ToolApprovals int64 `json:"tool_approvals"`
	// the tool approvals deleted while still approved: no outcome of their calls had been written
	OpenApprovals []OpenApproval `json:"open_approvals,omitempty"`
}

// OpenApproval names a tool approval by ids and names only, never the call's arguments.
type OpenApproval struct {
	ID         string     `json:"id"`
	SessionID  string     `json:"session_id"`
	Tool       string     `json:"tool"`
	Cluster    string     `json:"cluster"`
	ApprovedAt *time.Time `json:"approved_at"`
}

// DB is what the purge uses of the database: the service's *pgxpool.Pool.
type DB interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	Begin(ctx context.Context) (pgx.Tx, error)
}

// Purger executes the policy against a database.
type Purger struct {
	Pool  DB
	Cfg   Config
	Audit audit.Writer // may be nil (tests)
	Now   func() time.Time
}

// Run purges once immediately and then every `every`, until ctx is done. Each run is a turn taken through lock
// (turn): of several replicas one purges at a time, and a replica whose turn comes while another's run goes leaves it.
func Run(ctx context.Context, p Purger, lock Locker, every time.Duration) {
	if !p.Cfg.Enabled() {
		return
	}
	p.turn(ctx, lock)
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			p.turn(ctx, lock)
		}
	}
}

// RunOnce purges once and records the run in the audit log, also one ctx ended part way; errors are logged, never fatal
// for the service. It takes no lock: Run calls it through turn.
func (p Purger) RunOnce(ctx context.Context) Result {
	now := time.Now()
	if p.Now != nil {
		now = p.Now()
	}
	res, failed, err := p.purge(ctx, now)
	if err != nil {
		slog.Error("retention: chat purge failed", "error", err, "failed_windows", failed, "sessions", res.Sessions, "tool_approvals", res.ToolApprovals)
	} else {
		slog.Info("retention: chat purge done", "sessions", res.Sessions, "tool_approvals", res.ToolApprovals, "chat_days", p.Cfg.ChatDays)
	}
	p.record(ctx, now, res, failed, err)
	return res
}

// Purge deletes the chats older than the window as of now.
func (p Purger) Purge(ctx context.Context, now time.Time) (Result, error) {
	res, _, err := p.purge(ctx, now)
	return res, err
}

// purge is Purge that also names the window when its deletes failed.
func (p Purger) purge(ctx context.Context, now time.Time) (res Result, failed []string, err error) {
	if err := p.Cfg.Validate(); err != nil {
		return res, nil, err
	}
	cutoff := p.Cfg.Cutoff(now)
	if cutoff.IsZero() {
		return res, nil, nil
	}
	if p.Pool == nil {
		return res, nil, errors.New("retention: no database pool")
	}
	if err := p.purgeChat(ctx, cutoff, &res); err != nil {
		return res, []string{window}, err
	}
	return res, nil, nil
}

func (p Purger) purgeChat(ctx context.Context, cutoff time.Time, res *Result) error {
	n, err := deleteApprovalsBatched(ctx, p.Pool, res,
		`DELETE FROM tool_approvals WHERE id IN (SELECT id FROM tool_approvals WHERE created_at < $1 ORDER BY id LIMIT $2)`+approvalReturning, cutoff)
	res.ToolApprovals += n
	if err != nil {
		return fmt.Errorf("tool approvals: %w", err)
	}
	sessions, approvals, err := deleteExpiredSessions(ctx, p.Pool, res, cutoff)
	res.Sessions += sessions
	res.ToolApprovals += approvals
	if err != nil {
		return fmt.Errorf("sessions: %w", err)
	}
	return nil
}

// expiredSessionStatements delete a batch of conversations ($1, their ids), the rows that name them first:
// tool_approvals reference sessions without ON DELETE CASCADE, and tables the SQLAlchemy ORM created before the
// migrations lack it on messages and session_contexts too (as DeleteSession in internal/repository). The
// tool_approvals statement is first and the sessions one last, as deleteSessionBatch counts them.
var expiredSessionStatements = []string{
	`DELETE FROM tool_approvals WHERE session_id = ANY($1)`,
	`DELETE FROM session_contexts WHERE session_id = ANY($1)`,
	`DELETE FROM messages WHERE session_id = ANY($1)`,
	`DELETE FROM sessions WHERE id = ANY($1)`,
}

// inBatches calls batch with a number of rows, BatchSize at first, until one takes fewer. A batch cut by the
// connection's statement_timeout (dbsession, 30 s by default) has deleted nothing: it is tried again with half of what
// it took, and the run goes on at that size. A conversation takes others with it that its own count does not say (its
// messages hold the tools' answers), so a batch that is too much today would be too much again every day. batch
// returns what it took also with its error, 0 when it cannot know. auth-service's internal/retention has the same rule.
func inBatches(batch func(size int) (taken int, err error)) error {
	size := BatchSize
	for {
		taken, err := batch(size)
		if err == nil && taken < size {
			return nil
		}
		if err != nil {
			tried := size
			if taken > 0 {
				tried = min(size, taken)
			}
			if tried <= 1 || !statementTimedOut(err) {
				return err
			}
			size = tried / 2
			slog.Warn("retention: a chat batch reached statement_timeout; trying fewer rows", "tried", tried, "next", size)
		}
	}
}

// statementTimedOut reports whether the database ended the statement with query_canceled, as statement_timeout does. A
// run whose context ended (SIGTERM) has that context's error instead.
func statementTimedOut(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "57014"
}

// deleteExpiredSessions deletes the conversations last active before cutoff, in batches.
func deleteExpiredSessions(ctx context.Context, db DB, res *Result, cutoff time.Time) (sessions, approvals int64, err error) {
	err = inBatches(func(size int) (int, error) {
		taken, s, a, err := deleteSessionBatch(ctx, db, res, cutoff, size)
		sessions += s
		approvals += a
		return taken, err
	})
	return sessions, approvals, err
}

// deleteSessionBatch deletes one batch of at most size conversations in one transaction. Its sessions are locked first,
// so no row naming one is added before it goes, whether or not the tables cascade. The tool approvals' delete returns
// its rows (approvalReturning); those deleted while approved go to res.OpenApprovals once the batch has committed.
// taken is how many conversations it locked, also when it failed after that; sessions and approvals are what it deleted.
func deleteSessionBatch(ctx context.Context, db DB, res *Result, cutoff time.Time, size int) (taken int, sessions, approvals int64, err error) {
	tx, err := db.Begin(ctx)
	if err != nil {
		return 0, 0, 0, err
	}
	defer tx.Rollback(ctx)
	rows, err := tx.Query(ctx, `SELECT id FROM sessions WHERE updated_at < $1 ORDER BY updated_at LIMIT $2 FOR UPDATE`, cutoff, size)
	if err != nil {
		return 0, 0, 0, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil || len(ids) == 0 {
		return 0, 0, 0, err
	}
	deleted := make([]int64, len(expiredSessionStatements))
	var open []OpenApproval
	for i, stmt := range expiredSessionStatements {
		if i == 0 {
			rows, err := tx.Query(ctx, stmt+approvalReturning, ids)
			if err != nil {
				return len(ids), 0, 0, err
			}
			if deleted[i], open, err = readApprovals(rows); err != nil {
				return len(ids), 0, 0, err
			}
			continue
		}
		tag, err := tx.Exec(ctx, stmt, ids)
		if err != nil {
			return len(ids), 0, 0, err
		}
		deleted[i] = tag.RowsAffected()
	}
	if err := tx.Commit(ctx); err != nil {
		return len(ids), 0, 0, err
	}
	res.OpenApprovals = append(res.OpenApprovals, open...)
	return len(ids), deleted[len(deleted)-1], deleted[0], nil
}

// approvalReturning returns each tool approval as it was deleted, after any write to it that committed first.
const approvalReturning = ` RETURNING id, session_id, tool, cluster, status, decided_at`

// deleteApprovalsBatched repeats a batched delete of tool approvals until it deletes fewer rows than it asked for,
// adding those deleted while approved to res.OpenApprovals.
func deleteApprovalsBatched(ctx context.Context, db DB, res *Result, sql string, cutoff time.Time) (int64, error) {
	var total int64
	err := inBatches(func(size int) (int, error) {
		rows, err := db.Query(ctx, sql, cutoff, size)
		if err != nil {
			return 0, err
		}
		n, open, err := readApprovals(rows)
		if err != nil {
			return 0, err
		}
		total += n
		res.OpenApprovals = append(res.OpenApprovals, open...)
		return int(n), nil
	})
	return total, err
}

// readApprovals reads the rows of a tool approvals' delete with approvalReturning: how many it deleted, and those
// deleted while approved.
func readApprovals(rows pgx.Rows) (n int64, open []OpenApproval, err error) {
	for rows.Next() {
		var a OpenApproval
		var status string
		if err := rows.Scan(&a.ID, &a.SessionID, &a.Tool, &a.Cluster, &status, &a.ApprovedAt); err != nil {
			rows.Close()
			return 0, nil, err
		}
		n++
		if status == "approved" {
			open = append(open, a)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, nil, err
	}
	return n, open, nil
}

// record writes the run's admin.retention.purge row: the chat window's fields, which auth-service's row for its
// windows does not hold.
func (p Purger) record(ctx context.Context, now time.Time, res Result, failed []string, runErr error) {
	if p.Audit == nil {
		return
	}
	if failed == nil {
		failed = []string{}
	}
	fields := map[string]any{
		"chat_days":      p.Cfg.ChatDays,
		"chat_cutoff":    nullableTime(p.Cfg.Cutoff(now)),
		"sessions":       res.Sessions,
		"tool_approvals": res.ToolApprovals,
		"failed_windows": failed,
	}
	if len(res.OpenApprovals) > 0 {
		fields["open_approvals"] = res.OpenApprovals
	}
	after, _ := json.Marshal(fields)
	rec := audit.Record{
		Service:    audit.ServiceAdmin,
		Action:     Action,
		ActorEmail: "system",
		TargetType: "retention",
		TargetID:   "database",
		After:      audit.MaskSensitive(after),
		Result:     audit.ResultSuccess,
	}
	if runErr != nil {
		rec.Result = audit.ResultFailure
		rec.Error = runErr.Error()
	}
	if ctx.Err() != nil { // stopped part way (SIGTERM): what the run deleted is recorded all the same
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(context.WithoutCancel(ctx), recordWait)
		defer cancel()
	}
	if _, err := p.Audit.Write(ctx, rec); err != nil {
		slog.Error("retention: audit write failed", "error", err)
	}
}

func nullableTime(t time.Time) any {
	if t.IsZero() {
		return nil
	}
	return t.UTC().Format(time.RFC3339)
}
