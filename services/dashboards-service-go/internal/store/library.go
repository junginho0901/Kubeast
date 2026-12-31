package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/search"
)

var (
	// ErrLibraryMissing: a dashboard names a library panel that is not there (deleted, or never was); the save is refused.
	ErrLibraryMissing = errors.New("a library panel the dashboard uses is not there")
	// ErrLibraryNameTaken: another library panel of the same owner has the folder and the name.
	ErrLibraryNameTaken = errors.New("another library panel of its owner in the folder has the name")
	// ErrLibraryUIDTaken: another library panel has the uid.
	ErrLibraryUIDTaken = errors.New("another library panel has the uid")
)

// LibraryInUse is a delete of a library panel that dashboards still use.
type LibraryInUse struct{ Uses int }

func (e *LibraryInUse) Error() string {
	return fmt.Sprintf("the library panel is used by %d dashboards", e.Uses)
}

// LibraryPanel is a stored library panel: Panel is its content, without a link, a repeat or a show rule (those are the
// dashboard's own). Uses is how many dashboards use it, read with it.
type LibraryPanel struct {
	ID, UID, Name, Folder, Cluster, Owner, Visibility string
	// EditAccess is a dashboard's ("inherit" or "owner"); in a write "" is "inherit" for a new one and keeps a stored one's.
	EditAccess           string
	Panel                model.Panel
	Version, Uses        int
	CreatedAt, UpdatedAt time.Time
	// InFolder and CheckPlace are a Dashboard's.
	InFolder   bool
	CheckPlace func(lists []Folder) error
}

// LibraryRead is what a read of several panels does with each row, in the order they were asked for: p holds the panel's
// kind and no other content, and DecodePanel(p, content) reads it. A caller that keeps no content never decodes it, so a
// dashboard linking more than it shows costs no more for it.
type LibraryRead func(p *LibraryPanel, content []byte) error

// DecodePanel reads a stored library panel's content into p.
func DecodePanel(p *LibraryPanel, content []byte) error {
	p.Panel = model.Panel{}
	if err := json.Unmarshal(content, &p.Panel); err != nil {
		return fmt.Errorf("library panel %s: %w", p.ID, err)
	}
	return nil
}

// LibrarySummary is a library panel as the list shows it, with no content.
type LibrarySummary struct {
	ID, UID, Name, Folder, Cluster, Kind, Owner, Visibility string
	EditAccess                                              string
	Version, Uses                                           int
	UpdatedAt                                               time.Time
	InFolder                                                bool
}

// LibraryListQuery is what the list of library panels asks: those Viewer may see by visibility of the clusters
// Clusters holds, whose name holds Text and, when Kind is not empty, of that panel kind, the newest change first.
type LibraryListQuery struct {
	Viewer   string
	Clusters Clusters
	Text     string
	Kind     string
	Limit    int
	// Manage, FolderHidden and FolderOpen are a ListQuery's.
	Manage                   Clusters
	FolderHidden, FolderOpen []string
}

// LibraryUse is one panel of a dashboard that is a library panel's.
type LibraryUse struct {
	DashboardID, Title, Folder, Cluster, Owner, Visibility, PanelKey string
	EditAccess                                                       string
	Teams                                                            []TeamRef // of a dashboard of visibility team
	Grants                                                           []Grant
	InFolder                                                         bool
}

// LibraryStore is what the library panel routes read and write.
type LibraryStore interface {
	// LibraryList is the library panels not deleted that q asks for, and whether more were left out by the limit.
	LibraryList(ctx context.Context, q LibraryListQuery) ([]LibrarySummary, bool, error)
	// LibraryGet is a library panel not deleted, with its uses counted, or ErrNotFound.
	LibraryGet(ctx context.Context, id string) (LibraryPanel, error)
	// LibraryMany is the library panels of ids that are not deleted, all in one read, with their uses counted: what a
	// dashboard's read fills its linked panels from, so it reads them once however many it has. They come in the order
	// ids first names them, each given to read (nil: every content is decoded).
	LibraryMany(ctx context.Context, ids []string, read LibraryRead) (map[string]LibraryPanel, error)
	// LibraryByUID is the same by uid (a Grafana dashboard's references), keyed by uid.
	LibraryByUID(ctx context.Context, uids []string, read LibraryRead) (map[string]LibraryPanel, error)
	// LibraryCreate stores p (its ID set) as version 1.
	LibraryCreate(ctx context.Context, p LibraryPanel) (LibraryPanel, error)
	// LibraryUpdate stores p's content, name, folder, cluster, visibility and uid as the next version of panel id if
	// check (when not nil) passes on the row as it holds it and it is at version asked; *VersionConflict otherwise.
	LibraryUpdate(ctx context.Context, id string, asked int, p LibraryPanel, check Check) (LibraryPanel, error)
	// LibraryDelete marks panel id deleted if check passes and no dashboard uses it (*LibraryInUse otherwise).
	LibraryDelete(ctx context.Context, id string, check Check) error
	// LibraryUses is the panels of dashboards not deleted that are the library panel's, by dashboard title.
	LibraryUses(ctx context.Context, id string) ([]LibraryUse, error)
}

var _ LibraryStore = PG{}

// LibraryRefs is the panels of doc that are library panels': their names in the document, sorted, and the ids.
func LibraryRefs(doc model.Dashboard) (keys, ids []string) {
	for k, p := range doc.Spec.Panels {
		if p.Library != nil {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	for _, k := range keys {
		ids = append(ids, doc.Spec.Panels[k].Library.ID)
	}
	return keys, ids
}

var libraryColumns = `p.id::text, COALESCE(p.uid, ''), p.name, p.folder, p.scope_cluster, p.owner_user_id, ` + visibilityColumns("p.") + `, p.model,
	p.version, p.created_at, p.updated_at, p.edit_access`

// usesCount is the library panel's number of dashboards, as a column of a read of its rows.
const usesCount = `COALESCE((SELECT count(DISTINCT u.dashboard_id) FROM dash_library_panel_uses u WHERE u.library_panel_id = p.id), 0)`

func scanLibrary(row scanner) (LibraryPanel, error) {
	p, b, err := scanLibraryRow(row)
	if err != nil {
		return LibraryPanel{}, err
	}
	if err := DecodePanel(&p, b); err != nil {
		return LibraryPanel{}, err
	}
	return p, nil
}

// scanLibraryRow is a row with its content as stored.
func scanLibraryRow(row scanner) (LibraryPanel, []byte, error) {
	var p LibraryPanel
	var b []byte
	if err := row.Scan(&p.ID, &p.UID, &p.Name, &p.Folder, &p.Cluster, &p.Owner, &p.Visibility, &p.InFolder, &b, &p.Version, &p.CreatedAt,
		&p.UpdatedAt, &p.EditAccess, &p.Uses); err != nil {
		return LibraryPanel{}, nil, err
	}
	return p, b, nil
}

func libraryContent(p model.Panel) ([]byte, error) {
	p.Library, p.Repeat, p.Show = nil, nil, nil
	return json.Marshal(p)
}

func libraryConflict(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		if pgErr.ConstraintName == "dash_library_panels_uid" {
			return ErrLibraryUIDTaken
		}
		return ErrLibraryNameTaken
	}
	return err
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func (s PG) LibraryList(ctx context.Context, q LibraryListQuery) ([]LibrarySummary, bool, error) {
	text := search.Patterns(q.Text)
	rows, err := s.Pool.Query(ctx, `SELECT p.id::text, COALESCE(p.uid, ''), p.name, p.folder, p.scope_cluster, p.kind, p.owner_user_id,
		`+visibilityColumns("p.")+`, p.version, p.updated_at, p.edit_access, `+usesCount+` FROM dash_library_panels p
		WHERE p.deleted_at IS NULL AND (`+folderClause("$8", "$9", manageSQL(10))+` OR p.owner_user_id = $1)
		AND (($2 AND p.scope_cluster <> ALL($3)) OR (NOT $2 AND p.scope_cluster = ANY($4)))
		AND `+search.TitleSQL("p.search_name", "$5")+` AND ($6 = '' OR p.kind = $6)
		ORDER BY p.updated_at DESC, p.id LIMIT $7`,
		q.Viewer, q.Clusters.Every, textArray(q.Clusters.Except), textArray(q.Clusters.Only), text, q.Kind, q.Limit+1,
		textArray(q.FolderHidden), textArray(q.FolderOpen), q.Manage.Every, textArray(q.Manage.Except), textArray(q.Manage.Only))
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	var out []LibrarySummary
	for rows.Next() {
		var d LibrarySummary
		if err := rows.Scan(&d.ID, &d.UID, &d.Name, &d.Folder, &d.Cluster, &d.Kind, &d.Owner, &d.Visibility, &d.InFolder, &d.Version,
			&d.UpdatedAt, &d.EditAccess, &d.Uses); err != nil {
			return nil, false, err
		}
		out = append(out, d)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	if len(out) > q.Limit {
		return out[:q.Limit], true, nil
	}
	return out, false, nil
}

func (s PG) LibraryGet(ctx context.Context, id string) (LibraryPanel, error) {
	if !validID(id) {
		return LibraryPanel{}, ErrNotFound
	}
	p, err := scanLibrary(s.Pool.QueryRow(ctx, `SELECT `+libraryColumns+`, `+usesCount+` FROM dash_library_panels p
		WHERE p.id = $1 AND p.deleted_at IS NULL`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return LibraryPanel{}, ErrNotFound
	}
	return p, err
}

func (s PG) libraryRows(ctx context.Context, where string, arg []string, key func(LibraryPanel) string, read LibraryRead) (map[string]LibraryPanel, error) {
	out := map[string]LibraryPanel{}
	if len(arg) == 0 {
		return out, nil
	}
	rows, err := s.Pool.Query(ctx, `SELECT `+libraryColumns+`, `+usesCount+` FROM dash_library_panels p
		WHERE p.deleted_at IS NULL AND `+where, arg)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		p, b, err := scanLibraryRow(rows)
		if err != nil {
			return nil, err
		}
		if read == nil {
			err = DecodePanel(&p, b)
		} else {
			var head struct {
				Kind string `json:"kind"`
			}
			if err = json.Unmarshal(b, &head); err == nil {
				p.Panel.Kind = head.Kind
				err = read(&p, b)
			}
		}
		if err != nil {
			return nil, err
		}
		out[key(p)] = p
	}
	return out, rows.Err()
}

func (s PG) LibraryMany(ctx context.Context, ids []string, read LibraryRead) (map[string]LibraryPanel, error) {
	valid := make([]string, 0, len(ids))
	for _, id := range ids {
		if validID(id) {
			valid = append(valid, id)
		}
	}
	return s.libraryRows(ctx, `p.id = ANY($1::uuid[]) ORDER BY array_position($1::uuid[], p.id)`, valid,
		func(p LibraryPanel) string { return p.ID }, read)
}

func (s PG) LibraryByUID(ctx context.Context, uids []string, read LibraryRead) (map[string]LibraryPanel, error) {
	return s.libraryRows(ctx, `p.uid = ANY($1::text[]) ORDER BY array_position($1::text[], p.uid)`, uids,
		func(p LibraryPanel) string { return p.UID }, read)
}

func (s PG) LibraryCreate(ctx context.Context, p LibraryPanel) (LibraryPanel, error) {
	b, err := libraryContent(p.Panel)
	if err != nil {
		return LibraryPanel{}, err
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return LibraryPanel{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	inFolder, err := placeLibrary(ctx, tx, p.Folder, p.Visibility, p.CheckPlace)
	if err != nil {
		return LibraryPanel{}, err
	}
	stored, err := scanLibrary(tx.QueryRow(ctx, `WITH p AS (INSERT INTO dash_library_panels AS p (id, uid, name, folder, scope_cluster,
		owner_user_id, visibility, kind, model, search_name, edit_access) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
		COALESCE(NULLIF($11, ''), 'inherit'))
		RETURNING p.*) SELECT `+libraryColumns+`, 0 FROM p`,
		p.ID, nullable(p.UID), p.Name, p.Folder, p.Cluster, p.Owner, storedVisibility(p.Visibility, inFolder), p.Panel.Kind, b, search.TitleKey(p.Name), p.EditAccess))
	if err != nil {
		return LibraryPanel{}, libraryConflict(err)
	}
	return stored, tx.Commit(ctx)
}

// placeLibrary judges a new library item's folder on the lists as the write holds them, and says whether it is stored as
// "folder".
func placeLibrary(ctx context.Context, tx pgx.Tx, folder, visibility string, check func([]Folder) error) (bool, error) {
	if visibility != Shared {
		return false, nil
	}
	lists, err := lockFolders(ctx, tx, folder)
	if err != nil {
		return false, err
	}
	if check != nil {
		if err := check(lists); err != nil {
			return false, err
		}
	}
	return InFolder(lists, folder, visibility, false, false), nil
}

// holdLibrary locks library panel id's row for the rest of tx and runs check on it.
func holdLibrary(ctx context.Context, tx pgx.Tx, id string, check Check, to ...string) (Held, error) {
	return holdRow(ctx, tx, "dash_library_panels", id, check, to...)
}

// holdRow locks the row id of a library table for the rest of tx and runs check on it. The folder lists that may govern
// its folder, and those of the folders in to (where a save would put it), are locked first.
func holdRow(ctx context.Context, tx pgx.Tx, table, id string, check Check, to ...string) (Held, error) {
	h, err := heldInFolders(ctx, tx, `SELECT folder FROM `+table+` WHERE id = $1 AND deleted_at IS NULL`, []any{id}, to,
		func(tx pgx.Tx) (Held, error) {
			var h Held
			err := tx.QueryRow(ctx, `SELECT owner_user_id, `+visibilityColumns("")+`, scope_cluster, folder, name, version, coalesce(uid, ''), edit_access FROM `+table+`
				WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, id).Scan(&h.Owner, &h.Visibility, &h.InFolder, &h.Cluster, &h.Folder, &h.Name, &h.Version, &h.UID, &h.EditAccess)
			if errors.Is(err, pgx.ErrNoRows) {
				return Held{}, ErrNotFound
			}
			// a library item has no teams
			h.Teams = []TeamRef{}
			return h, err
		})
	if err != nil {
		return Held{}, err
	}
	if check != nil {
		if err := check(h); err != nil {
			return Held{}, err
		}
	}
	return h, nil
}

func (s PG) LibraryUpdate(ctx context.Context, id string, asked int, p LibraryPanel, check Check) (LibraryPanel, error) {
	if !validID(id) {
		return LibraryPanel{}, ErrNotFound
	}
	b, err := libraryContent(p.Panel)
	if err != nil {
		return LibraryPanel{}, err
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return LibraryPanel{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	held, err := holdLibrary(ctx, tx, id, check, p.Folder)
	if err != nil {
		return LibraryPanel{}, err
	}
	if held.Version != asked {
		return LibraryPanel{}, &VersionConflict{Asked: asked, Current: held.Version}
	}
	if _, err := tx.Exec(ctx, `UPDATE dash_library_panels SET uid = $2, name = $3, folder = $4, scope_cluster = $5, visibility = $6,
		kind = $7, model = $8, version = version + 1, updated_at = now(), search_name = $9,
		edit_access = COALESCE(NULLIF($10, ''), edit_access) WHERE id = $1`,
		id, nullable(p.UID), p.Name, p.Folder, p.Cluster,
		storedVisibility(p.Visibility, InFolder(held.Lists, p.Folder, p.Visibility, held.InFolder, held.Release != nil && *held.Release)), p.Panel.Kind, b, search.TitleKey(p.Name), p.EditAccess); err != nil {
		return LibraryPanel{}, libraryConflict(err)
	}
	stored, err := scanLibrary(tx.QueryRow(ctx, `SELECT `+libraryColumns+`, `+usesCount+` FROM dash_library_panels p WHERE p.id = $1`, id))
	if err != nil {
		return LibraryPanel{}, err
	}
	return stored, tx.Commit(ctx)
}

func (s PG) LibraryDelete(ctx context.Context, id string, check Check) error {
	if !validID(id) {
		return ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := holdLibrary(ctx, tx, id, check); err != nil {
		return err
	}
	var uses int
	if err := tx.QueryRow(ctx, `SELECT count(DISTINCT dashboard_id) FROM dash_library_panel_uses WHERE library_panel_id = $1`, id).Scan(&uses); err != nil {
		return err
	}
	if uses > 0 {
		return &LibraryInUse{Uses: uses}
	}
	if _, err := tx.Exec(ctx, `UPDATE dash_library_panels SET deleted_at = now() WHERE id = $1`, id); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s PG) LibraryUses(ctx context.Context, id string) ([]LibraryUse, error) {
	if !validID(id) {
		return nil, ErrNotFound
	}
	rows, err := s.Pool.Query(ctx, `SELECT d.id::text, d.title, d.folder, d.scope_cluster, d.owner_user_id, `+visibilityColumns("d.")+`, u.panel_key, d.edit_access, `+teamsColumn("d")+`, `+grantsColumn("d")+`
		FROM dash_library_panel_uses u JOIN dash_dashboards d ON d.id = u.dashboard_id AND `+live+`
		WHERE u.library_panel_id = $1 ORDER BY d.title, d.id, u.panel_key`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []LibraryUse{}
	for rows.Next() {
		var u LibraryUse
		var teams, grants []byte
		if err := rows.Scan(&u.DashboardID, &u.Title, &u.Folder, &u.Cluster, &u.Owner, &u.Visibility, &u.InFolder, &u.PanelKey, &u.EditAccess, &teams, &grants); err != nil {
			return nil, err
		}
		if u.Teams, err = teamsRead(teams); err != nil {
			return nil, err
		}
		if u.Grants, err = grantsRead(grants); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// syncUses makes dashboard id's connections those of doc's linked panels, in the transaction of its save: every earlier
// row goes and one comes for each linked panel. The panels are locked while they are read (FOR SHARE), so a library
// panel being deleted in another transaction is waited for and then not found, never linked to after its delete.
func syncUses(ctx context.Context, tx pgx.Tx, id string, doc model.Dashboard) error {
	if _, err := tx.Exec(ctx, `DELETE FROM dash_library_panel_uses WHERE dashboard_id = $1`, id); err != nil {
		return err
	}
	keys, ids := LibraryRefs(doc)
	if len(keys) == 0 {
		return nil
	}
	tag, err := tx.Exec(ctx, `INSERT INTO dash_library_panel_uses (dashboard_id, panel_key, library_panel_id)
		SELECT $1, u.k, p.id FROM unnest($2::text[], $3::uuid[]) AS u(k, i)
		JOIN dash_library_panels p ON p.id = u.i AND p.deleted_at IS NULL FOR SHARE OF p`, id, keys, ids)
	if err != nil {
		return err
	}
	if int(tag.RowsAffected()) != len(keys) {
		return ErrLibraryMissing
	}
	return nil
}
