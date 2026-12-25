package alertrules

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrNotFound = errors.New("alert rule not found")
	// ErrExists is a live rule of the same name in the cluster.
	ErrExists = errors.New("an alert rule of that name exists")
	// ErrConflict is a rule someone else changed since it was read.
	ErrConflict = errors.New("the alert rule changed")
)

// Store keeps the rules in alert_rules (00062).
type Store struct{ pool *pgxpool.Pool }

func NewStore(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

// writable is the columns a create and an update both set, in the order of values.
const writable = `cluster_id, kind, name, store_name, expr, event_match, window_s, threshold, group_by, for_s, keep_firing_for_s,
	interval_s, labels, annotations, severity, no_data_state, error_state, enabled, disabled_reason, owner_user_id, ns_scope`

const columns = `id, ` + writable + `, version, created_by, created_at, updated_at, deleted_at`

func values(r Rule) []any {
	list := func(s []string) []byte {
		if s == nil {
			s = []string{}
		}
		b, _ := json.Marshal(s)
		return b
	}
	object := func(m map[string]string) []byte {
		if m == nil {
			m = map[string]string{}
		}
		b, _ := json.Marshal(m)
		return b
	}
	match, _ := json.Marshal(r.EventMatch)
	return []any{r.ClusterID, r.Kind, r.Name, r.StoreName, r.Expr, match, r.WindowS, r.Threshold, list(r.GroupBy), r.ForS, r.KeepFiringForS,
		r.IntervalS, object(r.Labels), object(r.Annotations), r.Severity, r.NoDataState, r.ErrorState, r.Enabled, r.DisabledReason, r.OwnerUserID, list(r.NSScope)}
}

// dest is where a row of columns is read into.
func (r *Rule) dest() []any {
	return []any{&r.ID, &r.ClusterID, &r.Kind, &r.Name, &r.StoreName, &r.Expr, &r.EventMatch, &r.WindowS, &r.Threshold, &r.GroupBy, &r.ForS, &r.KeepFiringForS,
		&r.IntervalS, &r.Labels, &r.Annotations, &r.Severity, &r.NoDataState, &r.ErrorState, &r.Enabled, &r.DisabledReason, &r.OwnerUserID, &r.NSScope,
		&r.Version, &r.CreatedBy, &r.CreatedAt, &r.UpdatedAt, &r.DeletedAt}
}

func scan(row pgx.Row) (Rule, error) {
	var r Rule
	err := row.Scan(r.dest()...)
	return r, err
}

func written(r Rule, err error) (Rule, error) {
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.ConstraintName == "alert_rules_name" {
		return Rule{}, ErrExists
	}
	if err != nil {
		return Rule{}, fmt.Errorf("write alert rule: %w", err)
	}
	return r, nil
}

// Create inserts a rule that passed Validate and returns it as stored.
func (s *Store) Create(ctx context.Context, r Rule) (Rule, error) {
	return insert(ctx, s.pool, r)
}

// insert is Create on a pool or in a transaction.
func insert(ctx context.Context, db interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, r Rule) (Rule, error) {
	args := append([]any{r.ID}, values(r)...)
	args = append(args, r.CreatedBy)
	return written(scan(db.QueryRow(ctx, `INSERT INTO alert_rules (id, `+writable+`, created_by)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23) RETURNING `+columns, args...)))
}

// Get is one rule, a deleted one too: its alerts still have to resolve.
func (s *Store) Get(ctx context.Context, id string) (Rule, error) {
	r, err := scan(s.pool.QueryRow(ctx, `SELECT `+columns+` FROM alert_rules WHERE id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Rule{}, ErrNotFound
	}
	if err != nil {
		return Rule{}, fmt.Errorf("read alert rule: %w", err)
	}
	return r, nil
}

// List is the live rules of one cluster by name.
func (s *Store) List(ctx context.Context, clusterID string) ([]Rule, error) {
	return s.list(ctx, `cluster_id = $1`, clusterID)
}

// ListAll is the live rules of every cluster: what a caller bound to clusters must not be given.
func (s *Store) ListAll(ctx context.Context) ([]Rule, error) { return s.list(ctx, `TRUE`) }

func (s *Store) list(ctx context.Context, where string, args ...any) ([]Rule, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+columns+` FROM alert_rules WHERE deleted_at IS NULL AND `+where+` ORDER BY cluster_id, name`, args...)
	if err != nil {
		return nil, fmt.Errorf("list alert rules: %w", err)
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Rule, error) { return scan(row) })
}

// Update writes a live rule over the version it was read at and raises the version. cluster_id never changes.
func (s *Store) Update(ctx context.Context, r Rule) (Rule, error) {
	args := append([]any{r.ID}, values(r)...)
	args = append(args, r.Version)
	out, err := scan(s.pool.QueryRow(ctx, `UPDATE alert_rules SET
		kind=$3, name=$4, store_name=$5, expr=$6, event_match=$7, window_s=$8, threshold=$9, group_by=$10, for_s=$11, keep_firing_for_s=$12,
		interval_s=$13, labels=$14, annotations=$15, severity=$16, no_data_state=$17, error_state=$18, enabled=$19, disabled_reason=$20,
		owner_user_id=$21, ns_scope=$22, version=version+1, updated_at=now()
		WHERE id=$1 AND cluster_id=$2 AND version=$23 AND deleted_at IS NULL RETURNING `+columns, args...))
	if errors.Is(err, pgx.ErrNoRows) {
		return Rule{}, s.missed(ctx, r.ID)
	}
	return written(out, err)
}

// Delete marks a rule deleted and leaves its instances, so the engine can resolve them.
func (s *Store) Delete(ctx context.Context, id string, version int) error {
	tag, err := s.pool.Exec(ctx, `UPDATE alert_rules SET deleted_at=now(), updated_at=now(), version=version+1
		WHERE id=$1 AND version=$2 AND deleted_at IS NULL`, id, version)
	if err != nil {
		return fmt.Errorf("delete alert rule: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return s.missed(ctx, id)
	}
	return nil
}

// missed says why a write matched no row.
func (s *Store) missed(ctx context.Context, id string) error {
	r, err := s.Get(ctx, id)
	switch {
	case err != nil:
		return err
	case r.DeletedAt != nil:
		return ErrNotFound
	}
	return ErrConflict
}
