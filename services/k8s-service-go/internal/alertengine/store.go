package alertengine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// LoadState is what the last evaluation of a rule left; a rule never evaluated has unknown health.
// A resolved instance counts as notified when no firing list of the notify log names it. The annotations of an
// instance that is not active are not read: nothing is judged by them, and they would be most of what is held.
func LoadState(ctx context.Context, tx pgx.Tx, ruleID string) (State, error) {
	s := State{Health: RuleHealth{Health: HealthUnknown}}
	var lastEval *time.Time
	err := tx.QueryRow(ctx, `SELECT health, consecutive_errors, last_eval_at, last_error, rule_version FROM alert_rule_health WHERE rule_id = $1`, ruleID).
		Scan(&s.Health.Health, &s.Health.ConsecutiveErrors, &lastEval, &s.Health.LastError, &s.Health.RuleVersion)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return State{}, fmt.Errorf("read alert rule health: %w", err)
	}
	s.Health.LastEvalAt = timeOf(lastEval)

	rows, err := tx.Query(ctx, `SELECT i.fingerprint, i.labels, CASE WHEN i.state = 'normal' THEN '{}'::jsonb ELSE i.annotations END,
		i.state, i.active_at, i.fired_at, i.resolved_at, i.keep_since, COALESCE(i.last_value, 0),
		i.fingerprint IN (SELECT jsonb_array_elements_text(firing) FROM alert_notify_log)
		FROM alert_instances i WHERE i.rule_id = $1 ORDER BY i.fingerprint COLLATE "C"`, ruleID)
	if err != nil {
		return State{}, fmt.Errorf("read alert instances: %w", err)
	}
	s.Instances, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Instance, error) {
		var in Instance
		var active, fired, resolved, keep *time.Time
		err := row.Scan(&in.Fingerprint, &in.Labels, &in.Annotations, &in.Phase, &active, &fired, &resolved, &keep, &in.Value, &in.Sent)
		in.ActiveAt, in.FiredAt, in.ResolvedAt, in.KeepSince = timeOf(active), timeOf(fired), timeOf(resolved), timeOf(keep)
		in.ResolvedNotified = resolved != nil && !in.Sent
		return in, err
	})
	if err != nil {
		return State{}, fmt.Errorf("read alert instances: %w", err)
	}
	return s, nil
}

// SaveState replaces what is stored for a rule with s, in the caller's transaction. A row is written only when its
// labels, state or times differ: a new value or annotation alone waits for that write.
func SaveState(ctx context.Context, tx pgx.Tx, ruleID string, s State) error {
	h := s.Health
	if h.Health == "" {
		h.Health = HealthUnknown
	}
	// The health row goes first: its lock puts two writers of one rule in turn.
	if _, err := tx.Exec(ctx, `INSERT INTO alert_rule_health (rule_id, health, consecutive_errors, last_eval_at, last_error, rule_version, last_duration_ms)
		VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (rule_id) DO UPDATE SET health=excluded.health, consecutive_errors=excluded.consecutive_errors,
		last_eval_at=excluded.last_eval_at, last_error=excluded.last_error, rule_version=excluded.rule_version, last_duration_ms=excluded.last_duration_ms`,
		ruleID, h.Health, h.ConsecutiveErrors, nullable(h.LastEvalAt), storableText(h.LastError), h.RuleVersion, h.Duration.Milliseconds()); err != nil {
		return fmt.Errorf("write alert rule health: %w", err)
	}

	n := len(s.Instances)
	// Not nil: a NULL array would delete nothing.
	fingerprints, labels, annotations, phases := make([]string, n), make([]string, n), make([]string, n), make([]string, n)
	active, fired, resolved, keep := make([]*time.Time, n), make([]*time.Time, n), make([]*time.Time, n), make([]*time.Time, n)
	values := make([]float64, n)
	for i, in := range s.Instances {
		l, err := json.Marshal(storableMap(in.Labels))
		if err != nil {
			return err
		}
		a, err := json.Marshal(storableMap(in.Annotations))
		if err != nil {
			return err
		}
		// The fingerprint stays that of the labels as they came, so the next evaluation finds the row.
		fingerprints[i], labels[i], annotations[i], phases[i], values[i] = in.Fingerprint, string(l), string(a), string(in.Phase), in.Value
		active[i], fired[i], resolved[i], keep[i] = &in.ActiveAt, nullable(in.FiredAt), nullable(in.ResolvedAt), nullable(in.KeepSince)
	}
	if _, err := tx.Exec(ctx, `DELETE FROM alert_instances WHERE rule_id = $1 AND fingerprint <> ALL($2)`, ruleID, fingerprints); err != nil {
		return fmt.Errorf("delete alert instances: %w", err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO alert_instances (rule_id, fingerprint, labels, annotations, state, active_at, fired_at, resolved_at, keep_since, last_value)
		SELECT $1, u.fp, u.lb::jsonb, u.an::jsonb, u.ph, u.act, u.fi, u.re, u.ke, u.va
		FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::timestamptz[], $7::timestamptz[], $8::timestamptz[], $9::timestamptz[], $10::float8[])
			AS u(fp, lb, an, ph, act, fi, re, ke, va)
		LEFT JOIN alert_instances o ON o.rule_id = $1 AND o.fingerprint = u.fp
		WHERE o.fingerprint IS NULL OR (o.labels, o.state, o.active_at, o.fired_at, o.resolved_at, o.keep_since)
			IS DISTINCT FROM (u.lb::jsonb, u.ph, u.act, u.fi, u.re, u.ke)
		ON CONFLICT (rule_id, fingerprint) DO UPDATE SET labels=excluded.labels, annotations=excluded.annotations, state=excluded.state,
			active_at=excluded.active_at, fired_at=excluded.fired_at, resolved_at=excluded.resolved_at, keep_since=excluded.keep_since, last_value=excluded.last_value`,
		ruleID, fingerprints, labels, annotations, phases, active, fired, resolved, keep, values); err != nil {
		return fmt.Errorf("write alert instances: %w", err)
	}
	return nil
}

// storableText is s as PostgreSQL takes it: U+FFFD for what is not UTF-8 and for 0x00, which is not dropped so that two
// label names stay two. Every text of an evaluation written to a table goes through it.
func storableText(s string) string {
	return strings.ReplaceAll(strings.ToValidUTF8(s, "\uFFFD"), "\x00", "\uFFFD")
}

// storableMap is a copy of m with storable names and values, never nil.
func storableMap(m map[string]string) map[string]string {
	out := make(map[string]string, len(m))
	for k, v := range m {
		out[storableText(k)] = storableText(v)
	}
	return out
}

func nullable(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	return &t
}

func timeOf(t *time.Time) time.Time {
	if t == nil {
		return time.Time{}
	}
	return t.UTC()
}
