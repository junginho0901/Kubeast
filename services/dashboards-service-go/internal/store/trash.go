package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// MaxTrashRead is the most one read of the trash answers.
const MaxTrashRead = 500

// DefaultTrashKeepDays is how long a deleted dashboard stays in the trash, the chart's modules.dashboards.trash.keepDays.
const DefaultTrashKeepDays = 30

// TrashEntry is a deleted dashboard as the trash shows it: its metadata, never its spec or source.
type TrashEntry struct {
	Summary
	DeletedAt time.Time
}

// TrashQuery asks the deleted dashboards Viewer may see by visibility (shared ones, their own, their teams' and those
// given to them to edit) of the clusters
// Clusters holds, that are younger than KeepDays, the newest delete first, at most Limit of them.
type TrashQuery struct {
	Viewer   string
	Clusters Clusters
	// Manage is the clusters whose view-only dashboards Viewer brings back though another's; ByTeam adds their team ones.
	Manage Clusters
	// FolderHidden and FolderOpen are ListQuery's, for what Viewer edits.
	FolderHidden, FolderOpen []string
	KeepDays                 int
	Limit                    int
	// ByTeam adds the dashboards of visibility team that name one of Viewer's teams, and those given to one of them.
	ByTeam bool
}

// TrashStore is what the trash routes read and write.
type TrashStore interface {
	// TrashList is the deleted dashboards q asks for, read from their metadata alone, and whether more were left out by
	// the limit.
	TrashList(ctx context.Context, q TrashQuery) ([]TrashEntry, bool, error)
	// Undelete brings dashboard id back, as the version it was deleted at, if it is deleted less than keepDays ago and
	// check (when not nil) passes on the row as it holds it; ErrNotFound for none, ErrNameTaken when another dashboard of
	// its owner in the folder has its name now, ErrLibraryMissing when a library panel it is linked to is gone. Its links
	// to library panels are made again; its notes, kept while it was deleted, read again.
	Undelete(ctx context.Context, id string, keepDays int, check Check) (Dashboard, error)
	// TrashPurge removes for good at most limit dashboards deleted keepDays ago or more (their versions and notes go with them),
	// and says how many.
	TrashPurge(ctx context.Context, keepDays, limit int) (int, error)
}

var _ TrashStore = PG{}

// trashDays is keepDays as the queries read it: a value below 1 is the default.
func trashDays(keepDays int) int {
	if keepDays < 1 {
		return DefaultTrashKeepDays
	}
	return keepDays
}

func (s PG) TrashList(ctx context.Context, q TrashQuery) ([]TrashEntry, bool, error) {
	limit := q.Limit
	if limit < 1 || limit > MaxTrashRead {
		limit = MaxTrashRead
	}
	// the trash lists what a person could bring back, so of what is given to them only edit counts
	edits := grantClause(q.ByTeam, s.TeamSync, "$2", manageSQL(8), LevelEdit)
	rows, err := s.Pool.Query(ctx, `SELECT `+summaryColumns+`, deleted_at FROM dash_dashboards
		WHERE deleted_at IS NOT NULL AND deleted_at > now() - make_interval(days => $1)
		AND (expires_at IS NULL OR expires_at > now())
		AND (`+folderClause("$11", "$12", manageSQL(8))+` OR owner_user_id = $2`+teamClause(q.ByTeam, s.TeamSync, "$2")+`
			OR ($7::bool AND visibility = 'team' AND edit_access = 'owner' AND `+manageSQL(8)+`)`+edits+`)
		AND (edit_access = 'inherit' OR owner_user_id = $2 OR `+manageSQL(8)+edits+`)
		AND (($3 AND scope_cluster <> ALL($4)) OR (NOT $3 AND scope_cluster = ANY($5)))
		ORDER BY deleted_at DESC, id LIMIT $6`,
		trashDays(q.KeepDays), q.Viewer, q.Clusters.Every, textArray(q.Clusters.Except), textArray(q.Clusters.Only), limit+1,
		q.ByTeam, q.Manage.Every, textArray(q.Manage.Except), textArray(q.Manage.Only), textArray(q.FolderHidden), textArray(q.FolderOpen))
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	var out []TrashEntry
	for rows.Next() {
		var deletedAt time.Time
		d, err := scanSummary(rows, &deletedAt)
		if err != nil {
			return nil, false, err
		}
		out = append(out, TrashEntry{Summary: d, DeletedAt: deletedAt})
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	rows.Close()
	more := len(out) > limit
	if more {
		out = out[:limit]
	}
	return out, more, nil
}

// holdTrashed is hold for a dashboard that is deleted and not yet past keepDays, and not a temporary one whose end has passed: its row locked for the rest of tx,
// check run on it.
func holdTrashed(ctx context.Context, tx pgx.Tx, id string, keepDays int, check Check) error {
	const trashed = ` FROM dash_dashboards WHERE id = $1 AND deleted_at IS NOT NULL AND deleted_at > now() - make_interval(days => $2)
		AND (expires_at IS NULL OR expires_at > now())`
	args := []any{id, trashDays(keepDays)}
	h, err := heldInFolders(ctx, tx, `SELECT folder`+trashed, args, nil, func(tx pgx.Tx) (Held, error) {
		var h Held
		var teams []byte
		err := tx.QueryRow(ctx, `SELECT owner_user_id, `+visibilityColumns("")+`, scope_cluster, folder, slug, version, edit_access, `+
			teamsColumn("dash_dashboards")+trashed+` FOR UPDATE`, args...).Scan(&h.Owner, &h.Visibility, &h.InFolder, &h.Cluster, &h.Folder, &h.Name, &h.Version, &h.EditAccess, &teams)
		if errors.Is(err, pgx.ErrNoRows) {
			return Held{}, ErrNotFound
		}
		if err != nil {
			return Held{}, err
		}
		if h.Teams, err = teamsRead(teams); err != nil {
			return Held{}, err
		}
		if h.Visibility == Team {
			// as hold: the names are read again after a wait for the lock
			if h.Teams, err = teamsOf(ctx, tx, id); err != nil {
				return Held{}, err
			}
		}
		h.Grants, err = grantsOf(ctx, tx, id)
		return h, err
	})
	if err != nil {
		return err
	}
	if check != nil {
		return check(h)
	}
	return nil
}

func (s PG) Undelete(ctx context.Context, id string, keepDays int, check Check) (Dashboard, error) {
	if !validID(id) {
		return Dashboard{}, ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return Dashboard{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := holdTrashed(ctx, tx, id, keepDays, check); err != nil {
		return Dashboard{}, err
	}
	stored, err := scanDashboard(tx.QueryRow(ctx, `UPDATE dash_dashboards SET deleted_at = NULL, updated_at = now()
		WHERE id = $1 RETURNING `+columns, id))
	if nameTaken(err) {
		return Dashboard{}, ErrNameTaken
	}
	if err != nil {
		return Dashboard{}, err
	}
	if err := syncUses(ctx, tx, id, stored.Doc); err != nil {
		return Dashboard{}, err
	}
	if err := syncVariableUses(ctx, tx, stored); err != nil {
		return Dashboard{}, err
	}
	return stored, tx.Commit(ctx)
}

func (s PG) TrashPurge(ctx context.Context, keepDays, limit int) (int, error) {
	if limit < 1 {
		return 0, nil
	}
	tag, err := s.Pool.Exec(ctx, `DELETE FROM dash_dashboards WHERE id IN (
		SELECT id FROM dash_dashboards WHERE deleted_at IS NOT NULL AND deleted_at <= now() - make_interval(days => $1)
		ORDER BY deleted_at LIMIT $2 FOR UPDATE SKIP LOCKED)`, trashDays(keepDays), limit)
	if err != nil {
		return 0, err
	}
	return int(tag.RowsAffected()), nil
}
