package alertengine

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
)

// ErrFenced is a write of an evaluator another one has taken over from.
var ErrFenced = errors.New("another evaluator has taken over")

// errStale is a result of a rule that changed, or was stopped, since it was read.
var errStale = errors.New("the rule changed while it was evaluated")

// db is what the engine writes. Every write of an epoch happens in a transaction that reads the epoch FOR SHARE first,
// so a new evaluator's Take waits for it and reads what it wrote, and a later one is refused.
type db struct{ pool *pgxpool.Pool }

// Take raises the epoch and returns it with the last time the evaluator before made a pass.
// database is the database's clock as the row was written.
func (d db) Take(ctx context.Context, holder string) (epoch int64, lastPass, database time.Time, err error) {
	var last *time.Time
	err = d.pool.QueryRow(ctx, `INSERT INTO alert_engine_status (id, epoch, holder) VALUES (1, 1, $1)
		ON CONFLICT (id) DO UPDATE SET epoch = alert_engine_status.epoch + 1, holder = excluded.holder
		RETURNING epoch, last_pass_at, clock_timestamp()`, holder).Scan(&epoch, &last, &database)
	if err != nil {
		return 0, time.Time{}, time.Time{}, fmt.Errorf("take the alert engine's epoch: %w", err)
	}
	return epoch, timeOf(last), database, nil
}

// Pass records a pass of the evaluator of epoch and returns the database's clock.
func (d db) Pass(ctx context.Context, epoch int64, at time.Time, rules int, missed int64) (database time.Time, err error) {
	err = d.pool.QueryRow(ctx, `UPDATE alert_engine_status SET last_pass_at = $2, rules = $3, missed_total = $4
		WHERE id = 1 AND epoch = $1 RETURNING clock_timestamp()`, epoch, at, rules, missed).Scan(&database)
	if errors.Is(err, pgx.ErrNoRows) {
		return time.Time{}, ErrFenced
	}
	if err != nil {
		return time.Time{}, fmt.Errorf("write alert engine status: %w", err)
	}
	return database, nil
}

// resume moves the for of the pending alerts of rules past the time nobody evaluated and records that time as passed,
// both or neither: the next evaluator must not move them by it again. It returns what each rule then holds.
func (d db) resume(ctx context.Context, epoch int64, rules []alertrules.Rule, lockedAt, lastPass time.Time) (map[string]int, error) {
	held := map[string]int{}
	err := pgx.BeginFunc(ctx, d.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SET LOCAL idle_in_transaction_session_timeout = '15s'`); err != nil {
			return err
		}
		// written first: the row is then held against the next Take until the commit
		tag, err := tx.Exec(ctx, `UPDATE alert_engine_status SET last_pass_at = $2 WHERE id = 1 AND epoch = $1`, epoch, lockedAt)
		if err != nil {
			return fmt.Errorf("write alert engine status: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrFenced
		}
		for _, rule := range rules {
			var runs bool
			err := tx.QueryRow(ctx, `SELECT enabled AND deleted_at IS NULL FROM alert_rules WHERE id = $1 FOR SHARE`, rule.ID).Scan(&runs)
			if errors.Is(err, pgx.ErrNoRows) {
				continue
			}
			if err != nil {
				return fmt.Errorf("read alert rule: %w", err)
			}
			state, err := LoadState(ctx, tx, rule.ID)
			if err != nil {
				return err
			}
			var changes []Change
			if runs {
				state.Instances, changes = Resume(state.Instances, lockedAt, lastPass)
				if err := SaveState(ctx, tx, rule.ID, state); err != nil {
					return err
				}
				if err := writeHistory(ctx, tx, rule, changes); err != nil {
					return err
				}
			}
			held[rule.ID] = active(state.Instances)
		}
		return nil
	})
	return held, err
}

// evaluated is when each rule was last evaluated.
func (d db) evaluated(ctx context.Context) (map[string]time.Time, error) {
	rows, err := d.pool.Query(ctx, `SELECT rule_id, last_eval_at FROM alert_rule_health WHERE last_eval_at IS NOT NULL`)
	if err != nil {
		return nil, fmt.Errorf("read alert rule health: %w", err)
	}
	out := map[string]time.Time{}
	var id string
	var at time.Time
	_, err = pgx.ForEachRow(rows, []any{&id, &at}, func() error { out[id] = at; return nil })
	return out, err
}

// fenced runs write in a transaction of the evaluator of epoch.
func (d db) fenced(ctx context.Context, epoch int64, write func(pgx.Tx) error) error {
	return pgx.BeginFunc(ctx, d.pool, func(tx pgx.Tx) error {
		// An evaluator that stops between two statements must not hold the row a new one has to raise.
		if _, err := tx.Exec(ctx, `SET LOCAL idle_in_transaction_session_timeout = '15s'`); err != nil {
			return err
		}
		var now int64
		err := tx.QueryRow(ctx, `SELECT epoch FROM alert_engine_status WHERE id = 1 FOR SHARE`).Scan(&now)
		if errors.Is(err, pgx.ErrNoRows) || err == nil && now != epoch {
			return ErrFenced
		}
		if err != nil {
			return fmt.Errorf("read the alert engine's epoch: %w", err)
		}
		return write(tx)
	})
}

// forRule is fenced for a write of what rule's evaluation gave: the rule row is held FOR SHARE, so a delete of it waits,
// and it is still the version that was evaluated, enabled and not deleted.
func (d db) forRule(ctx context.Context, epoch int64, rule alertrules.Rule, write func(pgx.Tx) error) error {
	return d.fenced(ctx, epoch, func(tx pgx.Tx) error {
		current := alertrules.Rule{}
		err := tx.QueryRow(ctx, `SELECT version, enabled, deleted_at FROM alert_rules WHERE id = $1 FOR SHARE`, rule.ID).
			Scan(&current.Version, &current.Enabled, &current.DeletedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return errStale
		}
		if err != nil {
			return fmt.Errorf("read alert rule: %w", err)
		}
		if Discard(rule, current) {
			return errStale
		}
		return write(tx)
	})
}

// maxHistoryLabelBytes is what the labels of one history row take at most: the fingerprint tells the alerts apart, and
// long labels written at every change would fill the database.
const maxHistoryLabelBytes = 2 << 10

// historyLabels is labels in at most maxHistoryLabelBytes: the longest values end with an ellipsis, and the names that
// do not fit are left out, which the name "…" then says.
func historyLabels(labels map[string]string) map[string]string {
	if textBytes(labels) <= maxHistoryLabelBytes {
		return labels
	}
	out := map[string]string{}
	// the room for the mark of names left out, and for each name kept at least an ellipsis of its value
	room, least, names, left := maxHistoryLabelBytes-2*len(ellipsis), 0, 0, false
	// the short names first: namespace and pod are read more than a long label_… of a kube metric
	short := slices.SortedFunc(maps.Keys(labels), func(a, b string) int {
		return cmp.Or(cmp.Compare(len(a), len(b)), cmp.Compare(a, b))
	})
	for _, name := range short {
		if least+len(name)+len(ellipsis) > room {
			left = true
			continue
		}
		out[name] = labels[name]
		least += len(name) + len(ellipsis)
		names += len(name)
	}
	shareRoom(out, room-names)
	if left {
		out[ellipsis] = ellipsis
	}
	return out
}

// writeHistory adds a row for every change of state.
func writeHistory(ctx context.Context, tx pgx.Tx, rule alertrules.Rule, changes []Change) error {
	var rows [][]any
	for _, c := range changes {
		if c.From == "" {
			continue
		}
		labels, err := json.Marshal(historyLabels(storableMap(c.Instance.Labels)))
		if err != nil {
			return err
		}
		rows = append(rows, []any{rule.ID, rule.ClusterID, c.Instance.Fingerprint, labels, string(c.From), string(c.To), storableText(c.Reason), c.Instance.Value, c.At})
	}
	if len(rows) == 0 {
		return nil
	}
	_, err := tx.CopyFrom(ctx, pgx.Identifier{"alert_state_history"},
		[]string{"rule_id", "cluster_id", "fingerprint", "labels", "from_state", "to_state", "reason", "value", "at"}, pgx.CopyFromRows(rows))
	if err != nil {
		return fmt.Errorf("write alert history: %w", err)
	}
	return nil
}

const (
	// maxNewAlerts is how many different alerts a rule may start within newAlertsWindow: labels that change every turn
	// write rows without end.
	maxNewAlerts    = 10000
	newAlertsWindow = time.Hour
)

// newAlerts is how many different alerts the rule has started after since, those of changes among
// them; 0 when changes starts none. The history holds it, so it goes on across evaluators, and a turn that is refused
// adds nothing, so the window empties by itself.
func newAlerts(ctx context.Context, tx pgx.Tx, ruleID string, changes []Change, since time.Time) (int, error) {
	var started []string
	for _, c := range changes {
		if c.From == PhaseNormal {
			started = append(started, c.Instance.Fingerprint)
		}
	}
	if len(started) == 0 {
		return 0, nil
	}
	var n int
	err := tx.QueryRow(ctx, `SELECT count(*) FROM (
		SELECT fingerprint FROM alert_state_history WHERE rule_id = $1 AND at > $2 AND from_state = 'normal'
		UNION SELECT unnest($3::text[])) u`, ruleID, since, started).Scan(&n)
	if err != nil {
		return 0, fmt.Errorf("count the new alerts of a rule: %w", err)
	}
	return n, nil
}

const (
	// The history is kept historyKeep (unless Config says else) or historyRows rows of the whole install, whichever
	// ends first: rules whose labels keep changing would fill the database well inside the days.
	historyKeep = 30 * 24 * time.Hour
	historyRows = 1_000_000
	// historyChunk is how many rows one statement deletes.
	historyChunk = 5000
	historyEvery = time.Hour
)

// notifyLogKeep is how long the send log keeps a group none of whose alerts fires.
const notifyLogKeep = 5 * 24 * time.Hour

// trimHistory deletes what is older than before and what is more than rows ids behind the newest, chunk rows at a
// time, each in a transaction of the evaluator of epoch.
func (d db) trimHistory(ctx context.Context, epoch int64, before time.Time, rows int64, chunk int) error {
	for _, q := range []struct {
		sql   string
		bound any
	}{
		{`DELETE FROM alert_state_history WHERE id IN (SELECT id FROM alert_state_history WHERE at < $1 ORDER BY at LIMIT $2)`, before},
		// ids are given in order, so no count is needed
		{`DELETE FROM alert_state_history WHERE id IN (SELECT id FROM alert_state_history
			WHERE id <= (SELECT max(id) FROM alert_state_history) - $1::bigint ORDER BY id LIMIT $2)`, rows},
		// an ended silence is kept as long as the history that it explains
		{`DELETE FROM alert_engine_silences WHERE id IN (SELECT id FROM alert_engine_silences WHERE ends_at < $1 LIMIT $2)`, before},
		// a group with nothing left firing
		{`DELETE FROM alert_notify_log WHERE ctid = ANY (ARRAY(SELECT ctid FROM alert_notify_log
			WHERE firing = '[]'::jsonb AND sent_at < now() - make_interval(secs => $1) LIMIT $2))`, notifyLogKeep.Seconds()},
	} {
		for deleted := int64(chunk); deleted == int64(chunk); {
			err := d.fenced(ctx, epoch, func(tx pgx.Tx) error {
				tag, err := tx.Exec(ctx, q.sql, q.bound, chunk)
				deleted = tag.RowsAffected()
				return err
			})
			if err != nil {
				return fmt.Errorf("delete alert history: %w", err)
			}
		}
	}
	return nil
}

// writeValues refreshes the value and annotations of instances SaveState left alone. Those that are not active are left
// out: LoadState does not read their annotations, and writing them back would empty what is stored.
func writeValues(ctx context.Context, tx pgx.Tx, ruleID string, instances []Instance) error {
	instances = slices.DeleteFunc(slices.Clone(instances), func(in Instance) bool { return in.Phase == PhaseNormal })
	fingerprints, annotations, values := make([]string, len(instances)), make([]string, len(instances)), make([]float64, len(instances))
	for i, in := range instances {
		a, err := json.Marshal(storableMap(in.Annotations))
		if err != nil {
			return err
		}
		fingerprints[i], annotations[i], values[i] = in.Fingerprint, string(a), in.Value
	}
	if _, err := tx.Exec(ctx, `UPDATE alert_instances i SET last_value = u.va, annotations = u.an::jsonb
		FROM unnest($2::text[], $3::text[], $4::float8[]) AS u(fp, an, va)
		WHERE i.rule_id = $1 AND i.fingerprint = u.fp AND (i.last_value IS DISTINCT FROM u.va OR i.annotations IS DISTINCT FROM u.an::jsonb)`,
		ruleID, fingerprints, annotations, values); err != nil {
		return fmt.Errorf("write alert values: %w", err)
	}
	return nil
}

// active is how many instances count against the caps: a resolved one that is still kept does not.
func active(instances []Instance) (n int) {
	for _, in := range instances {
		if in.Phase != PhaseNormal {
			n++
		}
	}
	return n
}

// counts is how many instances of each rule are active, and the rule's cluster.
func (d db) counts(ctx context.Context) (held map[string]int, of map[string]string, err error) {
	rows, err := d.pool.Query(ctx, `SELECT i.rule_id, r.cluster_id, count(*) FILTER (WHERE i.state <> 'normal')
		FROM alert_instances i JOIN alert_rules r ON r.id = i.rule_id GROUP BY i.rule_id, r.cluster_id`)
	if err != nil {
		return nil, nil, fmt.Errorf("count alert instances: %w", err)
	}
	held, of = map[string]int{}, map[string]string{}
	var id, clusterID string
	var n int
	_, err = pgx.ForEachRow(rows, []any{&id, &clusterID, &n}, func() error { held[id], of[id] = n, clusterID; return nil })
	return held, of, err
}

// states is how many instances are in each state.
func (d db) states(ctx context.Context) (map[string]int, error) {
	rows, err := d.pool.Query(ctx, `SELECT state, count(*) FROM alert_instances GROUP BY state`)
	if err != nil {
		return nil, fmt.Errorf("count alert instances: %w", err)
	}
	out := map[string]int{}
	var state string
	var n int
	_, err = pgx.ForEachRow(rows, []any{&state, &n}, func() error { out[state] = n; return nil })
	return out, err
}

// ruleIDs reads one column of rule ids.
func (d db) ruleIDs(ctx context.Context, query string) ([]string, error) {
	rows, err := d.pool.Query(ctx, query)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// stopped is the rules that are not evaluated any more and still have an alert to end.
func (d db) stopped(ctx context.Context) ([]string, error) {
	return d.ruleIDs(ctx, `SELECT r.id FROM alert_rules r WHERE (NOT r.enabled OR r.deleted_at IS NOT NULL)
		AND EXISTS (SELECT 1 FROM alert_instances i WHERE i.rule_id = r.id AND i.state <> 'normal')`)
}

// pending is the rules with an alert that is still counting its for.
func (d db) pending(ctx context.Context) ([]string, error) {
	return d.ruleIDs(ctx, `SELECT DISTINCT i.rule_id FROM alert_instances i JOIN alert_rules r ON r.id = i.rule_id
		WHERE i.state = 'pending' AND r.enabled AND r.deleted_at IS NULL`)
}

// purge deletes what no evaluation will: the resolved rows of stopped rules, then the deleted rules that have none left.
func (d db) purge(ctx context.Context, epoch int64, now time.Time) error {
	return d.fenced(ctx, epoch, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM alert_instances i USING alert_rules r
			WHERE r.id = i.rule_id AND (NOT r.enabled OR r.deleted_at IS NOT NULL) AND i.state = 'normal'
			AND (i.resolved_at IS NULL OR i.resolved_at <= $1
				OR i.resolved_at <= $2 AND i.fingerprint NOT IN (SELECT jsonb_array_elements_text(firing) FROM alert_notify_log))`,
			now.Add(-resolvedKeepMax), now.Add(-resolvedKeep)); err != nil {
			return fmt.Errorf("purge alert instances: %w", err)
		}
		if _, err := tx.Exec(ctx, `DELETE FROM alert_rules r WHERE r.deleted_at IS NOT NULL
			AND NOT EXISTS (SELECT 1 FROM alert_instances i WHERE i.rule_id = r.id)`); err != nil {
			return fmt.Errorf("delete alert rules: %w", err)
		}
		return nil
	})
}

// disable stops a rule the engine may not go on with, as it was read; false when it changed meanwhile.
func disable(ctx context.Context, tx pgx.Tx, rule alertrules.Rule, reason string) (bool, error) {
	tag, err := tx.Exec(ctx, `UPDATE alert_rules SET enabled = FALSE, disabled_reason = $4, version = version + 1, updated_at = now()
		WHERE id = $1 AND version = $2 AND owner_user_id = $3 AND enabled AND deleted_at IS NULL`, rule.ID, rule.Version, rule.OwnerUserID, reason)
	if err != nil {
		return false, fmt.Errorf("disable alert rule: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}
