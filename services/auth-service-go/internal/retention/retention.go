// Package retention deletes rows whose retention period has passed.
//
// auth-service owns the schema and purges the audit, review and investigation
// rows; session-service purges the AI chats past retention.chatDays (its
// internal/retention). Three independent windows, in days, 0 = keep forever;
// the first is off by default and the other two on (1095 and 90 days):
//
//   - AuditDays: auth_audit_logs older than the cutoff. The stdout copy of
//     every record (services/pkg/audit StdoutTee) lives in the cluster log
//     pipeline with its own retention, so the database is not the only copy.
//     Finished session recordings go with it.
//   - ReviewDays and InvestigationDays: see Config.
//
// Deletes run in batches so a first purge on an old database does not hold a
// long lock; a batch the database cuts at statement_timeout is tried again with
// fewer rows. PostgreSQL's autovacuum reclaims the space for reuse. Each window
// runs whether or not one before it failed. Every run is recorded as an audit
// record admin.retention.purge (actor "system") naming the windows that failed.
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

// BatchSize bounds the rows one DELETE statement takes.
const BatchSize = 5000

// recordWait bounds the row of a run that was stopped part way, which has a context of its own.
const recordWait = 5 * time.Second

// Config is the retention policy. Zero means keep forever. ReviewDays covers
// sign-offs with their snapshots: access reviews (access_reviews) and cluster
// hygiene reviews (hygiene_reviews). InvestigationDays covers the alert
// investigation reports (alert_investigations), which can quote pod logs, and
// the alert inbox rows (alert_inbox) by the last notification, and the incidents (alert_incidents) left without one.
type Config struct {
	AuditDays         int
	ReviewDays        int
	InvestigationDays int
}

// Enabled reports whether any window is set.
func (c Config) Enabled() bool {
	return c.AuditDays > 0 || c.ReviewDays > 0 || c.InvestigationDays > 0
}

// Validate rejects negative windows.
func (c Config) Validate() error {
	if c.AuditDays < 0 || c.ReviewDays < 0 || c.InvestigationDays < 0 {
		return fmt.Errorf("retention: days must be 0 or positive (audit=%d review=%d investigation=%d)", c.AuditDays, c.ReviewDays, c.InvestigationDays)
	}
	return nil
}

// ReviewCutoff returns the timestamp before which sign-offs are deleted (zero when off).
// Every cut-off is in UTC, as the TIMESTAMP columns it is compared with hold it.
func (c Config) ReviewCutoff(now time.Time) time.Time {
	if c.ReviewDays > 0 {
		return now.UTC().AddDate(0, 0, -c.ReviewDays)
	}
	return time.Time{}
}

// InvestigationCutoff returns the timestamp before which alert investigations
// are deleted (zero when off).
func (c Config) InvestigationCutoff(now time.Time) time.Time {
	if c.InvestigationDays > 0 {
		return now.UTC().AddDate(0, 0, -c.InvestigationDays)
	}
	return time.Time{}
}

// AuditCutoff returns the timestamp before which audit rows are deleted (zero when off).
func (c Config) AuditCutoff(now time.Time) time.Time {
	if c.AuditDays > 0 {
		return now.UTC().AddDate(0, 0, -c.AuditDays)
	}
	return time.Time{}
}

// Result counts what one run deleted.
type Result struct {
	AuditRows         int64 `json:"audit_rows"`
	SessionRecordings int64 `json:"session_recordings"` // index rows (and database-stored parts); objects in S3/files are the store's to expire
	AccessReviews     int64 `json:"access_reviews"`
	HygieneReviews    int64 `json:"hygiene_reviews"`
	Investigations    int64 `json:"alert_investigations"`
	InboxAlerts       int64 `json:"alert_inbox"`
	Incidents         int64 `json:"alert_incidents"`
}

// DB is what the purge uses of the database: the service's *pgxpool.Pool.
type DB interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// Purger executes the policy against a database.
type Purger struct {
	Pool  DB
	Cfg   Config
	Audit audit.Writer // may be nil (tests)
	Now   func() time.Time
	// AuditFloor, when set, caps audit deletion at the highest id every audit
	// sink has sent (auditsink.Floor): rows a sink has not copied out yet stay
	// past their window.
	AuditFloor func(ctx context.Context) (int64, error)
}

// Run purges once immediately and then every `every`, until ctx is done. Each
// run is a turn taken through lock (turn): of several replicas one purges at a
// time, and a replica whose turn comes while another's run goes leaves it.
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

// RunOnce purges once and records the run in the audit log, also one ctx ended
// part way; errors are logged, never fatal for the service. It takes no lock:
// Run calls it through turn.
func (p Purger) RunOnce(ctx context.Context) Result {
	now := time.Now()
	if p.Now != nil {
		now = p.Now()
	}
	res, failed, err := p.purge(ctx, now)
	if err != nil {
		slog.Error("retention: purge failed", "error", err, "failed_windows", failed, "deleted", res)
	} else {
		slog.Info("retention: purge done", "audit_rows", res.AuditRows, "session_recordings", res.SessionRecordings,
			"access_reviews", res.AccessReviews, "hygiene_reviews", res.HygieneReviews, "alert_investigations", res.Investigations, "alert_inbox", res.InboxAlerts, "alert_incidents", res.Incidents,
			"audit_days", p.Cfg.AuditDays, "review_days", p.Cfg.ReviewDays, "investigation_days", p.Cfg.InvestigationDays)
	}
	p.record(ctx, now, res, failed, err)
	return res
}

// Purge deletes everything older than the configured windows as of now. The
// windows run apart: the error joins those of the windows that failed, and a
// window after a failed one still runs.
func (p Purger) Purge(ctx context.Context, now time.Time) (Result, error) {
	res, _, err := p.purge(ctx, now)
	return res, err
}

// purge is Purge that also names the windows that failed, in the order they ran.
func (p Purger) purge(ctx context.Context, now time.Time) (res Result, failed []string, err error) {
	if err := p.Cfg.Validate(); err != nil {
		return res, nil, err
	}
	if !p.Cfg.Enabled() {
		return res, nil, nil
	}
	if p.Pool == nil {
		return res, nil, errors.New("retention: no database pool")
	}
	var errs []error
	for _, w := range []struct {
		name   string
		cutoff time.Time
		purge  func(context.Context, time.Time, *Result) error
	}{
		{"audit", p.Cfg.AuditCutoff(now), p.purgeAudit},
		{"review", p.Cfg.ReviewCutoff(now), p.purgeReviews},
		{"investigation", p.Cfg.InvestigationCutoff(now), p.purgeInvestigations},
	} {
		if w.cutoff.IsZero() {
			continue
		}
		if err := w.purge(ctx, w.cutoff, &res); err != nil {
			failed = append(failed, w.name)
			errs = append(errs, err)
		}
	}
	return res, failed, errors.Join(errs...)
}

func (p Purger) purgeAudit(ctx context.Context, cutoff time.Time, res *Result) error {
	// Only the prefix of the hash chain goes: a row sealed after newer rows
	// (chain_seq above the oldest kept one) stays until the chain reaches it,
	// so the kept range verifies without a gap (internal/auditchain).
	var minKept int64
	if err := p.Pool.QueryRow(ctx, `SELECT COALESCE(MIN(chain_seq), 9223372036854775807) FROM auth_audit_logs WHERE created_at >= $1`, cutoff).Scan(&minKept); err != nil {
		return fmt.Errorf("audit log: chain floor: %w", err)
	}
	var err error
	if p.AuditFloor != nil {
		floor, ferr := p.AuditFloor(ctx)
		if ferr != nil {
			return fmt.Errorf("audit log: sink floor: %w", ferr)
		}
		res.AuditRows, err = deleteBatched(ctx, p.Pool,
			`DELETE FROM auth_audit_logs WHERE id IN (SELECT id FROM auth_audit_logs WHERE created_at < $1 AND id <= $3 AND (chain_seq IS NULL OR chain_seq < $4) ORDER BY id LIMIT $2)`, cutoff, floor, minKept)
	} else {
		res.AuditRows, err = deleteBatched(ctx, p.Pool,
			`DELETE FROM auth_audit_logs WHERE id IN (SELECT id FROM auth_audit_logs WHERE created_at < $1 AND (chain_seq IS NULL OR chain_seq < $3) ORDER BY id LIMIT $2)`, cutoff, minKept)
	}
	if err != nil {
		return fmt.Errorf("audit log: %w", err)
	}
	// Terminal recordings follow the audit window; finished ones only.
	res.SessionRecordings, err = deleteBatched(ctx, p.Pool,
		`DELETE FROM session_recordings WHERE id IN (SELECT id FROM session_recordings WHERE started_at < $1 AND status IN ('uploaded', 'interrupted') ORDER BY started_at LIMIT $2)`, cutoff)
	if err != nil {
		return fmt.Errorf("session recordings: %w", err)
	}
	return nil
}

func (p Purger) purgeReviews(ctx context.Context, cutoff time.Time, res *Result) error {
	var err error
	res.AccessReviews, err = deleteBatched(ctx, p.Pool,
		`DELETE FROM access_reviews WHERE id IN (SELECT id FROM access_reviews WHERE reviewed_at < $1 ORDER BY reviewed_at LIMIT $2)`, cutoff)
	if err != nil {
		return fmt.Errorf("access reviews: %w", err)
	}
	res.HygieneReviews, err = deleteBatched(ctx, p.Pool,
		`DELETE FROM hygiene_reviews WHERE id IN (SELECT id FROM hygiene_reviews WHERE reviewed_at < $1 ORDER BY reviewed_at LIMIT $2)`, cutoff)
	if err != nil {
		return fmt.Errorf("hygiene reviews: %w", err)
	}
	return nil
}

func (p Purger) purgeInvestigations(ctx context.Context, cutoff time.Time, res *Result) error {
	var err error
	res.Investigations, err = deleteBatched(ctx, p.Pool,
		`DELETE FROM alert_investigations WHERE id IN (SELECT id FROM alert_investigations WHERE received_at < $1 ORDER BY received_at LIMIT $2)`, cutoff)
	if err != nil {
		return fmt.Errorf("alert investigations: %w", err)
	}
	res.InboxAlerts, err = deleteBatched(ctx, p.Pool,
		`DELETE FROM alert_inbox WHERE id IN (SELECT id FROM alert_inbox WHERE last_received_at < $1 ORDER BY last_received_at LIMIT $2)`, cutoff)
	if err != nil {
		return fmt.Errorf("alert inbox: %w", err)
	}
	// an incident goes once none of its alerts is left (the alerts' own rows go by their last notification)
	res.Incidents, err = deleteBatched(ctx, p.Pool,
		`DELETE FROM alert_incidents WHERE id IN (SELECT id FROM alert_incidents i WHERE i.updated_at < $1 AND NOT EXISTS (SELECT 1 FROM alert_inbox a WHERE a.incident_id = i.id) ORDER BY i.updated_at LIMIT $2)`, cutoff)
	if err != nil {
		return fmt.Errorf("alert incidents: %w", err)
	}
	return nil
}

// inBatches calls batch with a number of rows, BatchSize at first, until one takes fewer. A batch cut by the
// connection's statement_timeout (dbsession, 30 s by default) has deleted nothing: it is tried again with half of what
// it took, and the run goes on at that size. A row takes others with it that its own count does not say (a recording
// its parts), so a batch that is too much today would be too much again every day. batch returns what it took also
// with its error, 0 when it cannot know. session-service's internal/retention has the same rule for the chats.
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
			slog.Warn("retention: a batch reached statement_timeout; trying fewer rows", "tried", tried, "next", size)
		}
	}
}

// statementTimedOut reports whether the database ended the statement with query_canceled, as statement_timeout does. A
// run whose context ended (SIGTERM) has that context's error instead.
func statementTimedOut(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "57014"
}

// deleteBatched repeats a batched DELETE until it deletes nothing.
func deleteBatched(ctx context.Context, db DB, sql string, cutoff time.Time, extra ...any) (int64, error) {
	var total int64
	err := inBatches(func(size int) (int, error) {
		tag, err := db.Exec(ctx, sql, append([]any{cutoff, size}, extra...)...)
		if err != nil {
			return 0, err
		}
		total += tag.RowsAffected()
		return int(tag.RowsAffected()), nil
	})
	return total, err
}

// record writes the run's admin.retention.purge row: the fields of the audit, review and investigation windows. The
// chat window's are in session-service's row (its internal/retention).
func (p Purger) record(ctx context.Context, now time.Time, res Result, failed []string, runErr error) {
	if p.Audit == nil {
		return
	}
	if failed == nil {
		failed = []string{}
	}
	fields := map[string]any{
		"audit_days":           p.Cfg.AuditDays,
		"audit_cutoff":         nullableTime(p.Cfg.AuditCutoff(now)),
		"audit_rows":           res.AuditRows,
		"session_recordings":   res.SessionRecordings,
		"review_days":          p.Cfg.ReviewDays,
		"review_cutoff":        nullableTime(p.Cfg.ReviewCutoff(now)),
		"access_reviews":       res.AccessReviews,
		"hygiene_reviews":      res.HygieneReviews,
		"investigation_days":   p.Cfg.InvestigationDays,
		"alert_investigations": res.Investigations,
		"alert_inbox":          res.InboxAlerts,
		"alert_incidents":      res.Incidents,
		"failed_windows":       failed,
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
