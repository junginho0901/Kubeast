package store

// What an administrator of a cluster does with dashboards that are not theirs, and a change of owner: the list of all
// of them by name, the access taken for a while (an "admin" row of dash_dashboard_grants) and the transfer. Who may is
// the API's rule (api/admin.go).

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// ManagedQuery asks for the dashboards of Clusters, the newest change first, at most Limit after the cursor After.
type ManagedQuery struct {
	Clusters Clusters
	// Owner keeps the dashboards of that owner ("" all); OwnerDeleted those whose owner's account is gone.
	Owner        string
	OwnerDeleted bool
	Limit        int
	After        string
}

// Managed is a dashboard as the administrators' list shows it: no document.
type Managed struct {
	ID, Name, Title, Folder, Cluster, Visibility string
	Owner, OwnerName                             string
	OwnerDeleted                                 bool
	UpdatedAt                                    time.Time
}

// OwnerTransfer makes NewOwner the owner of a dashboard, under Name. Doc, when not nil, is the document saved with it
// (its links to the old owner's private library items filled in). A new name or Doc writes a version by By.
type OwnerTransfer struct {
	NewOwner, By, Name, Message string
	Doc                         *model.Dashboard
}

// AdminStore is what the administrator's routes and the transfer write.
type AdminStore interface {
	Managed(ctx context.Context, q ManagedQuery) ([]Managed, string, error)
	// AdminAccessOpen writes user's own "edit" row of dashboard id that ends at until, if check passes on the row.
	AdminAccessOpen(ctx context.Context, id, user string, until time.Time, check Check) error
	// AdminAccessEnd ends user's live row of it now; ErrNotFound for none.
	AdminAccessEnd(ctx context.Context, id, user string) error
	// FreeName is the first of names no live dashboard of owner in folder has; "" when each is taken.
	FreeName(ctx context.Context, owner, folder string, names []string) (string, error)
	// TransferOwner changes the owner if check passes on the row, leaving the old owner an "edit" row of origin
	// "transfer" and taking the new owner's own rows away. ErrNotFound, check's error, ErrNameTaken.
	TransferOwner(ctx context.Context, id string, t OwnerTransfer, keep Retention, check Check) (Dashboard, error)
	// FreeLibraryName and TransferLibrary are the same of a library panel, or with variable of a library variable.
	FreeLibraryName(ctx context.Context, variable bool, owner, folder string, names []string) (string, error)
	TransferLibrary(ctx context.Context, variable bool, id, owner, name string, check Check) error
}

var _ AdminStore = PG{}

func (s PG) Managed(ctx context.Context, q ManagedQuery) ([]Managed, string, error) {
	after, err := cursorOf(q.After)
	if err != nil {
		return nil, "", err
	}
	c := q.Clusters
	rows, err := s.Pool.Query(ctx, `SELECT d.id::text, d.slug, d.title, d.folder, d.scope_cluster, `+visibilityColumns("d.")+`, d.owner_user_id,
		coalesce(u.name, ''), u.id IS NULL AND d.provision_source IS NULL, d.updated_at
		FROM dash_dashboards d LEFT JOIN auth_users u ON u.id = d.owner_user_id
		WHERE d.deleted_at IS NULL AND (d.expires_at IS NULL OR d.expires_at > now())
		AND (($1::bool AND d.scope_cluster <> ALL($2::text[])) OR (NOT $1::bool AND d.scope_cluster = ANY($3::text[])))
		AND ($4 = '' OR d.owner_user_id = $4) AND (NOT $5::bool OR u.id IS NULL AND d.provision_source IS NULL)
		AND (NOT $6::bool OR (d.updated_at, d.id) < ($7::timestamptz, $8::uuid))
		ORDER BY d.updated_at DESC, d.id DESC LIMIT $9`,
		c.Every, textArray(c.Except), textArray(c.Only), q.Owner, q.OwnerDeleted, after.set, after.at, after.id, q.Limit+1)
	if err != nil {
		return nil, "", err
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Managed, error) {
		var m Managed
		var inFolder bool // shown as "shared", as every read shows it
		err := row.Scan(&m.ID, &m.Name, &m.Title, &m.Folder, &m.Cluster, &m.Visibility, &inFolder, &m.Owner, &m.OwnerName, &m.OwnerDeleted, &m.UpdatedAt)
		return m, err
	})
	if err != nil {
		return nil, "", err
	}
	if len(out) > q.Limit {
		out = out[:q.Limit]
		last := out[len(out)-1]
		return out, cursor{set: true, at: last.UpdatedAt, id: last.ID}.String(), nil
	}
	return out, "", nil
}

func (s PG) AdminAccessOpen(ctx context.Context, id, user string, until time.Time, check Check) error {
	if !validID(id) {
		return ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := hold(ctx, tx, id, check); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO dash_dashboard_grants (dashboard_id, kind, principal, origin, level, expires_at, created_by)
		VALUES ($1, 'user', $2, 'admin', 'edit', $3, $2)
		ON CONFLICT (dashboard_id, kind, principal, origin) DO UPDATE SET level = 'edit', expires_at = EXCLUDED.expires_at,
		created_by = EXCLUDED.created_by, created_at = now()`, id, user, until); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s PG) AdminAccessEnd(ctx context.Context, id, user string) error {
	if !validID(id) {
		return ErrNotFound
	}
	tag, err := s.Pool.Exec(ctx, `UPDATE dash_dashboard_grants SET expires_at = now() WHERE dashboard_id = $1 AND kind = 'user'
		AND principal = $2 AND origin = 'admin' AND (expires_at IS NULL OR expires_at > now())`, id, user)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s PG) FreeName(ctx context.Context, owner, folder string, names []string) (string, error) {
	rows, err := s.Pool.Query(ctx, `SELECT slug FROM dash_dashboards WHERE owner_user_id = $1 AND folder = $2
		AND slug = ANY($3::text[]) AND deleted_at IS NULL`, owner, folder, textArray(names))
	if err != nil {
		return "", err
	}
	taken, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return "", err
	}
	return FirstFree(names, taken), nil
}

// FirstFree is the first of names that is not in taken; "" when each is.
func FirstFree(names, taken []string) string {
	used := map[string]bool{}
	for _, n := range taken {
		used[n] = true
	}
	for _, n := range names {
		if !used[n] {
			return n
		}
	}
	return ""
}

func (s PG) TransferOwner(ctx context.Context, id string, t OwnerTransfer, keep Retention, check Check) (Dashboard, error) {
	if !validID(id) {
		return Dashboard{}, ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return Dashboard{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	held, err := hold(ctx, tx, id, check)
	if err != nil {
		return Dashboard{}, err
	}
	// one statement: the new name is free among the new owner's, the old one need not be
	if _, err := tx.Exec(ctx, `UPDATE dash_dashboards SET owner_user_id = $2, slug = $3 WHERE id = $1`, id, t.NewOwner, t.Name); err != nil {
		if nameTaken(err) {
			return Dashboard{}, ErrNameTaken
		}
		return Dashboard{}, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM dash_dashboard_grants WHERE dashboard_id = $1 AND kind = 'user' AND principal = $2
		AND origin IN ('share', 'transfer')`, id, t.NewOwner); err != nil {
		return Dashboard{}, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO dash_dashboard_grants (dashboard_id, kind, principal, origin, level, created_by)
		VALUES ($1, 'user', $2, 'transfer', 'edit', $3)
		ON CONFLICT (dashboard_id, kind, principal, origin) DO UPDATE SET level = 'edit', expires_at = NULL,
		created_by = EXCLUDED.created_by, created_at = now()`, id, held.Owner, t.By); err != nil {
		return Dashboard{}, err
	}
	stored, err := scanDashboard(tx.QueryRow(ctx, `SELECT `+columns+` FROM dash_dashboards WHERE id = $1`, id))
	if err != nil {
		return Dashboard{}, fmt.Errorf("read of a transferred dashboard: %w", err)
	}
	if t.Doc == nil && t.Name == held.Name {
		return stored, tx.Commit(ctx)
	}
	doc := stored.Doc
	if t.Doc != nil {
		doc = *t.Doc
	}
	doc.Metadata.Name = t.Name
	// "" keeps edit_access; the database value of the visibility stays what it was
	saved, err := updateDashboard(ctx, tx, id, doc, storedVisibility(stored.Visibility, stored.InFolder), "")
	if err != nil {
		return Dashboard{}, err
	}
	if err := addVersion(ctx, tx, saved, t.By, t.Message, keep); err != nil {
		return Dashboard{}, err
	}
	if err := syncUses(ctx, tx, id, saved.Doc); err != nil {
		return Dashboard{}, err
	}
	if err := syncVariableUses(ctx, tx, saved); err != nil {
		return Dashboard{}, err
	}
	return saved, tx.Commit(ctx)
}
