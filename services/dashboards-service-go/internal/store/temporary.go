package store

import (
	"context"
	"time"
)

// Expired is a temporary dashboard whose time had passed, as the sweep marked it deleted.
type Expired struct {
	ID, Owner, Cluster, Folder, Name string
	Version                          int
	ExpiresAt                        time.Time
}

// Expirer is the sweep's side of the store: PG alone has it, so a store of another kind (a test's) serves no temporary
// dashboards.
type Expirer interface {
	// ExpireDue marks deleted at most limit temporary dashboards whose expires_at has passed, oldest first, in one
	// transaction, with the library panel links and notes of each removed as a delete removes them, and answers them.
	// A row another transaction holds is left to it (FOR UPDATE SKIP LOCKED), so two sweeps never take one dashboard.
	// A dashboard with no expires_at is never among them.
	ExpireDue(ctx context.Context, limit int) ([]Expired, error)
}

var _ Expirer = PG{}

func (s PG) ExpireDue(ctx context.Context, limit int) ([]Expired, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	rows, err := tx.Query(ctx, `UPDATE dash_dashboards SET deleted_at = now() WHERE id IN (
			SELECT id FROM dash_dashboards WHERE deleted_at IS NULL AND expires_at IS NOT NULL AND expires_at <= now()
			ORDER BY expires_at, id LIMIT $1 FOR UPDATE SKIP LOCKED)
		RETURNING id::text, owner_user_id, scope_cluster, folder, slug, version, expires_at`, limit)
	if err != nil {
		return nil, err
	}
	var out []Expired
	for rows.Next() {
		var e Expired
		if err := rows.Scan(&e.ID, &e.Owner, &e.Cluster, &e.Folder, &e.Name, &e.Version, &e.ExpiresAt); err != nil {
			rows.Close()
			return nil, err
		}
		out = append(out, e)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return nil, nil
	}
	ids := make([]string, len(out))
	for i, e := range out {
		ids[i] = e.ID
	}
	if _, err := tx.Exec(ctx, `DELETE FROM dash_library_panel_uses WHERE dashboard_id = ANY($1::uuid[])`, ids); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM dash_library_variable_uses WHERE dashboard_id = ANY($1::uuid[])`, ids); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM dash_annotations WHERE dashboard_id = ANY($1::uuid[])`, ids); err != nil {
		return nil, err
	}
	return out, tx.Commit(ctx)
}

// AnyTemporary is whether a temporary dashboard that is not deleted exists, so a service started with temporary
// dashboards off still sweeps the ones made while they were on (reads leave an ended one out whatever the switch says).
func (s PG) AnyTemporary(ctx context.Context) (bool, error) {
	var any bool
	err := s.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM dash_dashboards WHERE expires_at IS NOT NULL AND deleted_at IS NULL)`).Scan(&any)
	return any, err
}
