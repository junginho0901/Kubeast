package alertrules

// The engine's own silences, one cluster each. They are matched when a notification is sent.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// MaxLiveSilences is how many silences of a cluster may be running at once.
const MaxLiveSilences = 100

// SilenceMatcher is one label condition, as alerts.Matcher writes it.
type SilenceMatcher struct {
	Name    string `json:"name"`
	Value   string `json:"value"`
	IsRegex bool   `json:"isRegex"`
	IsEqual bool   `json:"isEqual"`
}

type Silence struct {
	ID        string           `json:"id"`
	ClusterID string           `json:"cluster_id"`
	Matchers  []SilenceMatcher `json:"matchers"`
	StartsAt  time.Time        `json:"starts_at"`
	EndsAt    time.Time        `json:"ends_at"`
	Comment   string           `json:"comment"`
	CreatedBy string           `json:"created_by"`
	Ended     bool             `json:"ended"`
}

const silenceColumns = `id, cluster_id, matchers, starts_at, ends_at, comment, created_by, ends_at <= now()`

func scanSilence(row pgx.CollectableRow) (Silence, error) {
	var s Silence
	err := row.Scan(&s.ID, &s.ClusterID, &s.Matchers, &s.StartsAt, &s.EndsAt, &s.Comment, &s.CreatedBy, &s.Ended)
	return s, err
}

// Silences is one page of the silences of the scope's clusters, the running and latest ones first.
func (s *Store) Silences(ctx context.Context, scope Scope, limit, offset int) ([]Silence, int, error) {
	where, args := scope.where("cluster_id", 1)
	var total int
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM alert_engine_silences WHERE `+where, args...).Scan(&total); err != nil {
		return nil, 0, fmt.Errorf("count silences: %w", err)
	}
	rows, err := s.pool.Query(ctx, `SELECT `+silenceColumns+` FROM alert_engine_silences WHERE `+where+`
		ORDER BY ends_at DESC, id LIMIT $4 OFFSET $5`, append(args, limit, offset)...)
	if err != nil {
		return nil, 0, fmt.Errorf("list silences: %w", err)
	}
	items, err := pgx.CollectRows(rows, scanSilence)
	if err != nil {
		return nil, 0, fmt.Errorf("list silences: %w", err)
	}
	return items, total, nil
}

// GetSilence is one silence.
func (s *Store) GetSilence(ctx context.Context, id string) (Silence, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+silenceColumns+` FROM alert_engine_silences WHERE id = $1`, id)
	if err != nil {
		return Silence{}, fmt.Errorf("read silence: %w", err)
	}
	out, err := pgx.CollectExactlyOneRow(rows, scanSilence)
	if errors.Is(err, pgx.ErrNoRows) {
		return Silence{}, ErrNotFound
	}
	if err != nil {
		return Silence{}, fmt.Errorf("read silence: %w", err)
	}
	return out, nil
}

// CreateSilence starts a silence now for duration, while the cluster has fewer than MaxLiveSilences running.
func (s *Store) CreateSilence(ctx context.Context, sl Silence, duration time.Duration) (Silence, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Silence{}, fmt.Errorf("write silence: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, "alert_engine_silences:"+sl.ClusterID); err != nil {
		return Silence{}, fmt.Errorf("write silence: %w", err)
	}
	var n int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM alert_engine_silences WHERE cluster_id = $1 AND ends_at > now()`, sl.ClusterID).Scan(&n); err != nil {
		return Silence{}, fmt.Errorf("write silence: %w", err)
	}
	if n >= MaxLiveSilences {
		return Silence{}, ErrLimit
	}
	matchers, err := json.Marshal(sl.Matchers)
	if err != nil {
		return Silence{}, fmt.Errorf("write silence: %w", err)
	}
	rows, err := tx.Query(ctx, `INSERT INTO alert_engine_silences (id, cluster_id, matchers, starts_at, ends_at, comment, created_by)
		VALUES ($1, $2, $3, now(), now() + make_interval(secs => $4), $5, $6) RETURNING `+silenceColumns,
		sl.ID, sl.ClusterID, matchers, duration.Seconds(), sl.Comment, sl.CreatedBy)
	if err != nil {
		return Silence{}, fmt.Errorf("write silence: %w", err)
	}
	out, err := pgx.CollectExactlyOneRow(rows, scanSilence)
	if err != nil {
		return Silence{}, fmt.Errorf("write silence: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return Silence{}, fmt.Errorf("write silence: %w", err)
	}
	return out, nil
}

// ExpireSilence ends a running silence now; its row stays for the history's retention.
func (s *Store) ExpireSilence(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `UPDATE alert_engine_silences SET ends_at = now() WHERE id = $1 AND ends_at > now()`, id)
	if err != nil {
		return fmt.Errorf("expire silence: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}
