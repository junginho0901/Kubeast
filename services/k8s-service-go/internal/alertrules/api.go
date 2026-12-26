package alertrules

// What the API reads and writes beside the engine's own reads: every list is one query of a page of the clusters its
// caller may read, never the whole table.

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// ErrLimit is a cluster that holds as many as it may.
var ErrLimit = errors.New("the cluster holds as many as it may")

// Scope is the clusters a read may show: All but Except, and Only. The zero value shows none.
type Scope struct {
	All    bool
	Except []string
	Only   []string
}

func (s Scope) Empty() bool { return !s.All && len(s.Only) == 0 }

// Has reports whether the scope shows a cluster.
func (s Scope) Has(cluster string) bool {
	return (s.All && !slices.Contains(s.Except, cluster)) || slices.Contains(s.Only, cluster)
}

// where is the condition on column, with its three arguments from $n.
func (s Scope) where(column string, n int) (string, []any) {
	except, only := s.Except, s.Only
	if except == nil {
		except = []string{}
	}
	if only == nil {
		only = []string{}
	}
	p := func(i int) string { return "$" + strconv.Itoa(n+i) }
	return "((" + p(0) + "::boolean AND " + column + " <> ALL(" + p(1) + "::text[])) OR " + column + " = ANY(" + p(2) + "::text[]))",
		[]any{s.All, except, only}
}

// Listed is a rule with what its last evaluation left.
type Listed struct {
	Rule
	Health         string
	LastEvalAt     *time.Time
	LastError      string
	LastDurationMs int
}

const listedFrom = `SELECT ` + columns + `, COALESCE(h.health, 'unknown'), h.last_eval_at, COALESCE(h.last_error, ''), COALESCE(h.last_duration_ms, 0)
	FROM alert_rules LEFT JOIN alert_rule_health h ON h.rule_id = alert_rules.id WHERE deleted_at IS NULL AND `

func scanListed(row pgx.CollectableRow) (Listed, error) {
	var l Listed
	err := row.Scan(append(l.Rule.dest(), &l.Health, &l.LastEvalAt, &l.LastError, &l.LastDurationMs)...)
	return l, err
}

// Page is one page of the live rules of the scope's clusters, and how many there are.
func (s *Store) Page(ctx context.Context, scope Scope, limit, offset int) ([]Listed, int, error) {
	where, args := scope.where("cluster_id", 1)
	var total int
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM alert_rules WHERE deleted_at IS NULL AND `+where, args...).Scan(&total); err != nil {
		return nil, 0, fmt.Errorf("count alert rules: %w", err)
	}
	rows, err := s.pool.Query(ctx, listedFrom+where+` ORDER BY cluster_id, name LIMIT $4 OFFSET $5`, append(args, limit, offset)...)
	if err != nil {
		return nil, 0, fmt.Errorf("list alert rules: %w", err)
	}
	items, err := pgx.CollectRows(rows, scanListed)
	if err != nil {
		return nil, 0, fmt.Errorf("list alert rules: %w", err)
	}
	return items, total, nil
}

// SeriesCount is how many series of a rule fire and wait.
type SeriesCount struct{ Firing, Pending int }

// SeriesCounts counts the series of the named rules in one query; a rule with none that fires or waits is not in it.
func (s *Store) SeriesCounts(ctx context.Context, ruleIDs []string) (map[string]SeriesCount, error) {
	out := map[string]SeriesCount{}
	if len(ruleIDs) == 0 {
		return out, nil
	}
	rows, err := s.pool.Query(ctx, `SELECT rule_id, count(*) FILTER (WHERE state = 'firing'), count(*) FILTER (WHERE state = 'pending')
		FROM alert_instances WHERE rule_id = ANY($1) AND state IN ('firing','pending') GROUP BY rule_id`, ruleIDs)
	if err != nil {
		return nil, fmt.Errorf("count series of alert rules: %w", err)
	}
	var id string
	var n SeriesCount
	_, err = pgx.ForEachRow(rows, []any{&id, &n.Firing, &n.Pending}, func() error {
		out[id] = n
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("count series of alert rules: %w", err)
	}
	return out, nil
}

// GetListed is one live rule.
func (s *Store) GetListed(ctx context.Context, id string) (Listed, error) {
	rows, err := s.pool.Query(ctx, listedFrom+`id = $1`, id)
	if err != nil {
		return Listed{}, fmt.Errorf("read alert rule: %w", err)
	}
	l, err := pgx.CollectExactlyOneRow(rows, scanListed)
	if errors.Is(err, pgx.ErrNoRows) {
		return Listed{}, ErrNotFound
	}
	if err != nil {
		return Listed{}, fmt.Errorf("read alert rule: %w", err)
	}
	return l, nil
}

// CreateCapped is Create while the cluster holds fewer than max live rules. Saves into one cluster wait for each other,
// so two at once cannot both take the last place.
func (s *Store) CreateCapped(ctx context.Context, r Rule, max int) (Rule, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Rule{}, fmt.Errorf("write alert rule: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, "alert_rules:"+r.ClusterID); err != nil {
		return Rule{}, fmt.Errorf("write alert rule: %w", err)
	}
	var n int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM alert_rules WHERE cluster_id = $1 AND deleted_at IS NULL`, r.ClusterID).Scan(&n); err != nil {
		return Rule{}, fmt.Errorf("write alert rule: %w", err)
	}
	if n >= max {
		return Rule{}, ErrLimit
	}
	out, err := insert(ctx, tx, r)
	if err != nil {
		return Rule{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Rule{}, fmt.Errorf("write alert rule: %w", err)
	}
	return out, nil
}

// CountByStore is how many live metric rules of a cluster read the store of this name, with those that name none when it
// is the default.
func (s *Store) CountByStore(ctx context.Context, clusterID, store string, isDefault bool) (int, error) {
	var n int
	err := s.pool.QueryRow(ctx, `SELECT count(*) FROM alert_rules WHERE cluster_id = $1 AND deleted_at IS NULL AND kind = 'metric'
		AND (store_name = $2 OR ($3 AND store_name = ''))`, clusterID, store, isDefault).Scan(&n)
	if err != nil {
		return 0, fmt.Errorf("count alert rules of a store: %w", err)
	}
	return n, nil
}

// InboxSeen is when an alert of this name last came to the cluster from outside the engine.
func (s *Store) InboxSeen(ctx context.Context, clusterID, alertName string) (time.Time, bool, error) {
	var at *time.Time
	err := s.pool.QueryRow(ctx, `SELECT max(last_received_at) FROM alert_inbox WHERE cluster = $1 AND alertname = $2 AND source = 'webhook'`,
		clusterID, alertName).Scan(&at)
	if err != nil {
		return time.Time{}, false, fmt.Errorf("read the alert inbox: %w", err)
	}
	if at == nil {
		return time.Time{}, false, nil
	}
	return *at, true, nil
}

// Instance is one series of a rule as the engine last left it.
type Instance struct {
	RuleID      string            `json:"rule_id"`
	ClusterID   string            `json:"cluster_id"`
	Name        string            `json:"rule_name"`
	Fingerprint string            `json:"fingerprint"`
	Labels      map[string]string `json:"labels"`
	Annotations map[string]string `json:"annotations"`
	State       string            `json:"state"`
	ActiveAt    time.Time         `json:"active_at"`
	FiredAt     *time.Time        `json:"fired_at,omitempty"`
	ResolvedAt  *time.Time        `json:"resolved_at,omitempty"`
	Value       *float64          `json:"value,omitempty"`
}

// Instances is one page of the series of the live rules of the scope's clusters; ruleID and state narrow it when given.
func (s *Store) Instances(ctx context.Context, scope Scope, ruleID, state string, limit, offset int) ([]Instance, int, error) {
	where, args := scope.where("r.cluster_id", 1)
	from := ` FROM alert_instances i JOIN alert_rules r ON r.id = i.rule_id
		WHERE r.deleted_at IS NULL AND ($4 = '' OR i.rule_id = $4) AND ($5 = '' OR i.state = $5) AND ` + where
	args = append(args, ruleID, state)
	var total int
	if err := s.pool.QueryRow(ctx, `SELECT count(*)`+from, args...).Scan(&total); err != nil {
		return nil, 0, fmt.Errorf("count alert instances: %w", err)
	}
	rows, err := s.pool.Query(ctx, `SELECT i.rule_id, r.cluster_id, r.name, i.fingerprint, i.labels, i.annotations, i.state,
		i.active_at, i.fired_at, i.resolved_at, i.last_value`+from+` ORDER BY i.rule_id, i.fingerprint LIMIT $6 OFFSET $7`,
		append(args, limit, offset)...)
	if err != nil {
		return nil, 0, fmt.Errorf("list alert instances: %w", err)
	}
	items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Instance, error) {
		var i Instance
		err := row.Scan(&i.RuleID, &i.ClusterID, &i.Name, &i.Fingerprint, &i.Labels, &i.Annotations, &i.State,
			&i.ActiveAt, &i.FiredAt, &i.ResolvedAt, &i.Value)
		// NaN and the infinities cannot be written as JSON
		if i.Value != nil && !finite(*i.Value) {
			i.Value = nil
		}
		return i, err
	})
	if err != nil {
		return nil, 0, fmt.Errorf("list alert instances: %w", err)
	}
	return items, total, nil
}

func finite(v float64) bool { return v-v == 0 }

// cutMark is the label the engine puts in a history row whose labels it cut.
const cutMark = "…"

// HistoryRow is one change of state.
type HistoryRow struct {
	ID          int64             `json:"-"`
	RuleID      string            `json:"rule_id"`
	ClusterID   string            `json:"cluster_id"`
	Fingerprint string            `json:"fingerprint"`
	Labels      map[string]string `json:"labels"`
	Truncated   bool              `json:"labels_truncated,omitempty"`
	From        string            `json:"from_state"`
	To          string            `json:"to_state"`
	Reason      string            `json:"reason,omitempty"`
	Value       *float64          `json:"value,omitempty"`
	At          time.Time         `json:"at"`
}

// uncut takes the engine's cut mark out of the labels and says so beside them.
func (h *HistoryRow) uncut() {
	if _, ok := h.Labels[cutMark]; ok {
		delete(h.Labels, cutMark)
		h.Truncated = true
	}
	if h.Value != nil && !finite(*h.Value) {
		h.Value = nil
	}
}

// HistoryCursor is the row a page of the history goes on after.
type HistoryCursor struct {
	At time.Time
	ID int64
}

// History is the changes of the scope's clusters, newest first, after before when it is given. One alert's changes share
// its fingerprint within a rule.
func (s *Store) History(ctx context.Context, scope Scope, ruleID, fingerprint string, before *HistoryCursor, limit int) ([]HistoryRow, error) {
	var where string
	var args []any
	// a caller of some clusters reads each through the index on (cluster_id, at): a walk of the whole history by time
	// would pass every other cluster's rows. One rule's rows come from the index on (rule_id, at): read per cluster, each
	// cluster without the rule would be read to its end.
	each := !scope.All && len(scope.Only) > 1 && ruleID == ""
	switch {
	case each:
		where, args = "cluster_id = c.id", []any{scope.Only}
	case !scope.All && len(scope.Only) == 1:
		where, args = "cluster_id = $1", []any{scope.Only[0]}
	default:
		where, args = scope.where("cluster_id", 1)
	}
	add := func(cond string, v ...any) {
		for _, value := range v {
			args = append(args, value)
			cond = strings.Replace(cond, "?", "$"+strconv.Itoa(len(args)), 1)
		}
		where += " AND " + cond
	}
	if ruleID != "" {
		add("rule_id = ?", ruleID)
	}
	if fingerprint != "" {
		add("fingerprint = ?", fingerprint)
	}
	if before != nil {
		add("(at, id) < (?, ?)", before.At, before.ID)
	}
	args = append(args, limit)
	const read = `SELECT id, rule_id, cluster_id, fingerprint, labels, from_state, to_state, reason, value, at
		FROM alert_state_history WHERE `
	order := ` ORDER BY at DESC, id DESC LIMIT $` + strconv.Itoa(len(args))
	query := read + where + order
	if each {
		query = `SELECT h.* FROM unnest($1::text[]) AS c(id) CROSS JOIN LATERAL (` + query + `) h` +
			` ORDER BY h.at DESC, h.id DESC LIMIT $` + strconv.Itoa(len(args))
	}
	rows, err := s.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list alert history: %w", err)
	}
	items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (HistoryRow, error) {
		var h HistoryRow
		err := row.Scan(&h.ID, &h.RuleID, &h.ClusterID, &h.Fingerprint, &h.Labels, &h.From, &h.To, &h.Reason, &h.Value, &h.At)
		h.uncut()
		return h, err
	})
	if err != nil {
		return nil, fmt.Errorf("list alert history: %w", err)
	}
	return items, nil
}

// StatusStaleAfter is how old the last pass may be before the engine counts as stopped.
const StatusStaleAfter = 5 * time.Minute

// EngineStatus is what the engine last wrote of itself. It names no cluster.
type EngineStatus struct {
	Holder      string     `json:"-"`
	LastPassAt  *time.Time `json:"last_pass_at"`
	Rules       int        `json:"rules"`
	MissedTotal int64      `json:"missed_total"`
	Stale       bool       `json:"stale"`
	// whether the policy's top route names a contact point that is there, one is the Watchdog's, and an Alertmanager
	// takes every alert without the policy; no names
	DefaultContact      bool `json:"default_contact"`
	Watchdog            bool `json:"watchdog"`
	AlertmanagerContact bool `json:"alertmanager_contact"`
	// how many contact points alerts go to (the policy's, an Alertmanager, the Watchdog's) failed their last send: the
	// evaluations going on says nothing of the sends
	FailingContacts int `json:"failing_contacts"`
}

// Status is the engine's status line; an install whose engine never ran reads as stale.
func (s *Store) Status(ctx context.Context) (EngineStatus, error) {
	out := EngineStatus{Stale: true}
	if err := s.pool.QueryRow(ctx, `SELECT
		EXISTS(SELECT 1 FROM alert_policies p JOIN alert_contact_points c ON c.id = p.tree->>'contact_point' WHERE p.id = 1),
		EXISTS(SELECT 1 FROM alert_contact_points WHERE watchdog),
		EXISTS(SELECT 1 FROM alert_contact_points WHERE kind = 'alertmanager' AND NOT watchdog),
		(SELECT count(*) FROM alert_contact_points WHERE last_error <> '' AND (watchdog OR kind = 'alertmanager' OR
			EXISTS(SELECT 1 FROM alert_policies p WHERE p.id = 1
				AND jsonb_path_exists(p.tree, '$.**.contact_point ? (@ == $id)', jsonb_build_object('id', alert_contact_points.id)))))`).
		Scan(&out.DefaultContact, &out.Watchdog, &out.AlertmanagerContact, &out.FailingContacts); err != nil {
		return EngineStatus{}, fmt.Errorf("read the engine status: %w", err)
	}
	err := s.pool.QueryRow(ctx, `SELECT holder, last_pass_at, rules, missed_total,
		COALESCE(now() - last_pass_at > make_interval(secs => $1), true) FROM alert_engine_status WHERE id = 1`,
		StatusStaleAfter.Seconds()).Scan(&out.Holder, &out.LastPassAt, &out.Rules, &out.MissedTotal, &out.Stale)
	if errors.Is(err, pgx.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return EngineStatus{}, fmt.Errorf("read the engine status: %w", err)
	}
	return out, nil
}
