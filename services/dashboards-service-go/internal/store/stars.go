package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// The limits of a person's marks (migration 00051): the API checks them on the way in.
const (
	// MaxStarsPerUser is the most dashboards a person stars, the size of one list read.
	MaxStarsPerUser = 1000
	// MaxRecentPerUser is how many dashboards a person's recent views keep.
	MaxRecentPerUser = 20
	// recentEvery is the least time between two writes of the same row of the recent views.
	recentEvery = time.Minute
)

// ErrStarLimit: the person already stars MaxStarsPerUser dashboards.
var ErrStarLimit = errors.New("the person stars the most dashboards they may")

// Recent is a dashboard a person opened, as the list shows it, with the time of the last open.
type Recent struct {
	Summary
	ViewedAt time.Time
}

// MarkStore is the personal marks the star and recent routes read and write: every call is for one person (user), never
// for a person a request names.
type MarkStore interface {
	// StarSet stars dashboard id for user; ErrNotFound when it is not there (or deleted), ErrStarLimit at the limit. A
	// dashboard already starred stays starred.
	StarSet(ctx context.Context, user, id string) error
	// StarClear removes user's star of dashboard id; a star that is not there is no error.
	StarClear(ctx context.Context, user, id string) error
	// RecentTouch notes that user opened dashboard id: at most one write a minute of a dashboard, the person's newest
	// MaxRecentPerUser kept. A dashboard that is not there is no error.
	RecentTouch(ctx context.Context, user, id string) error
	// RecentList is user's recent views not deleted, the last opened first.
	RecentList(ctx context.Context, user string) ([]Recent, error)
}

var _ MarkStore = PG{}

func (s PG) StarSet(ctx context.Context, user, id string) error {
	if !validID(id) {
		return ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	// one person's stars are counted and added one at a time
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('dash_stars:' || $1, 0))`, user); err != nil {
		return err
	}
	var live bool
	if err := tx.QueryRow(ctx, `SELECT true FROM dash_dashboards WHERE id = $1 AND deleted_at IS NULL AND (expires_at IS NULL OR expires_at > now()) FOR SHARE`, id).Scan(&live); errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	var held int
	var already bool
	if err := tx.QueryRow(ctx, `SELECT count(*), coalesce(bool_or(dashboard_id = $2), false) FROM dash_stars WHERE user_id = $1`, user, id).Scan(&held, &already); err != nil {
		return err
	}
	if !already {
		if held >= MaxStarsPerUser {
			return ErrStarLimit
		}
		if _, err := tx.Exec(ctx, `INSERT INTO dash_stars (user_id, dashboard_id) VALUES ($1, $2)`, user, id); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func (s PG) StarClear(ctx context.Context, user, id string) error {
	if !validID(id) {
		return nil
	}
	_, err := s.Pool.Exec(ctx, `DELETE FROM dash_stars WHERE user_id = $1 AND dashboard_id = $2`, user, id)
	return err
}

func (s PG) RecentTouch(ctx context.Context, user, id string) error {
	if !validID(id) {
		return nil
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	tag, err := tx.Exec(ctx, `INSERT INTO dash_recent_views (user_id, dashboard_id)
		SELECT $1, id FROM dash_dashboards WHERE id = $2 AND deleted_at IS NULL AND (expires_at IS NULL OR expires_at > now())
		ON CONFLICT (user_id, dashboard_id) DO UPDATE SET viewed_at = now()
		WHERE dash_recent_views.viewed_at < now() - make_interval(secs => $3)`, user, id, recentEvery.Seconds())
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return nil
	}
	if _, err := tx.Exec(ctx, `DELETE FROM dash_recent_views WHERE user_id = $1 AND dashboard_id NOT IN (
		SELECT dashboard_id FROM dash_recent_views WHERE user_id = $1 ORDER BY viewed_at DESC, dashboard_id LIMIT $2)`,
		user, MaxRecentPerUser); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// RecentList asks for the rows and for the grants that name the person in one trip, as a list does, and says with each
// row whether any folder had a list.
func (s PG) RecentList(ctx context.Context, user string) ([]Recent, error) {
	conn, err := s.Pool.Acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer conn.Release()
	batch := &pgx.Batch{}
	batch.Queue(`SELECT `+listFields+`, v.viewed_at, NOT EXISTS (SELECT 1 FROM dash_folders) FROM dash_recent_views v
		JOIN dash_dashboards ON dash_dashboards.id = v.dashboard_id
		WHERE v.user_id = $1 AND dash_dashboards.deleted_at IS NULL AND (dash_dashboards.expires_at IS NULL OR dash_dashboards.expires_at > now()) ORDER BY v.viewed_at DESC, v.dashboard_id LIMIT $2`,
		user, MaxRecentPerUser)
	// after the rows (scanGiven)
	batch.Queue(givenSQL(true, s.TeamSync, ` AND g.dashboard_id IN (SELECT r.dashboard_id FROM dash_recent_views r WHERE r.user_id = $1::text)`, 0, false), user)
	both := conn.SendBatch(ctx, batch)
	defer func() { _ = both.Close() }()
	rows, err := both.Query()
	if err != nil {
		return nil, err
	}
	of, at, err := scanRecent(rows)
	if err != nil {
		return nil, err
	}
	if rows, err = both.Query(); err != nil {
		return nil, err
	}
	by, _, _, err := scanGiven(rows)
	if err != nil {
		return nil, err
	}
	if err := both.Close(); err != nil {
		return nil, err
	}
	if err := fillTeams(ctx, conn, of); err != nil {
		return nil, err
	}
	var out []Recent
	for i, d := range of {
		d.Grants = by[d.ID]
		out = append(out, Recent{Summary: d, ViewedAt: at[i]})
	}
	return out, nil
}

// scanRecent reads listFields, the time of the last open and whether no folder has a list.
func scanRecent(rows pgx.Rows) (out []Summary, at []time.Time, err error) {
	defer rows.Close()
	for rows.Next() {
		var d Summary
		var from *string
		var missing bool
		var viewed time.Time
		if err := rows.Scan(&d.ID, &d.Name, &d.Title, &d.Tags, &d.Folder, &d.Scope.Cluster, &d.Scope.Namespaces, &d.Owner, &d.Visibility, &d.Version,
			&d.UpdatedAt, &d.ExpiresAt, &d.Description, &from, &missing, &d.EditAccess, &viewed, &d.NoFolderLists); err != nil {
			return nil, nil, err
		}
		d.asListed(from, missing)
		out, at = append(out, d), append(at, viewed)
	}
	return out, at, rows.Err()
}
