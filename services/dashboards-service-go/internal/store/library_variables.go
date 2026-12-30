package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/search"
)

var (
	// ErrLibraryVariableNameTaken: another library variable of the same owner has the folder and the name.
	ErrLibraryVariableNameTaken = errors.New("another library variable of its owner in the folder has the name")
	// ErrLibraryVariableUIDTaken: another library variable has the uid.
	ErrLibraryVariableUIDTaken = errors.New("another library variable has the uid")
)

// LibraryVariableInUse is a delete of a library variable that dashboards still use.
type LibraryVariableInUse struct{ Uses int }

func (e *LibraryVariableInUse) Error() string {
	return fmt.Sprintf("the library variable is used by %d dashboards", e.Uses)
}

// LibraryVariable is a stored library variable: Variable is its definition, without a name, a current value or hide
// (those are each dashboard's own). Uses is how many dashboards use it, read with it.
type LibraryVariable struct {
	ID, UID, Name, Folder, Cluster, Owner, Visibility string
	// EditAccess is a LibraryPanel's.
	EditAccess           string
	Variable             model.Variable
	Version, Uses        int
	CreatedAt, UpdatedAt time.Time
	// InFolder and CheckPlace are a Dashboard's.
	InFolder   bool
	CheckPlace func(lists []Folder) error
}

// LibraryVariableUse is one variable of a dashboard that is a library variable's.
type LibraryVariableUse struct {
	DashboardID, Title, Folder, Cluster, Owner, Visibility, Variable string
	EditAccess                                                       string
	Teams                                                            []TeamRef // of a dashboard of visibility team
	Grants                                                           []Grant
	InFolder                                                         bool
}

// LibraryVariableStore is what the library variable routes read and write; each method is its LibraryStore
// counterpart's for variables, a LibraryListQuery's Kind the variable kind.
type LibraryVariableStore interface {
	LibraryVariableList(ctx context.Context, q LibraryListQuery) ([]LibrarySummary, bool, error)
	LibraryVariableGet(ctx context.Context, id string) (LibraryVariable, error)
	LibraryVariableCreate(ctx context.Context, v LibraryVariable) (LibraryVariable, error)
	LibraryVariableUpdate(ctx context.Context, id string, asked int, v LibraryVariable, check Check) (LibraryVariable, error)
	LibraryVariableDelete(ctx context.Context, id string, check Check) error
	LibraryVariableUses(ctx context.Context, id string) ([]LibraryVariableUse, error)
	// LibraryVariableMany is the library variables of ids that are there, by id, in one read.
	LibraryVariableMany(ctx context.Context, ids []string) (map[string]LibraryVariable, error)
}

var _ LibraryVariableStore = PG{}

// VariableDefinition is v as the library keeps it, in JSON: a dashboard's name, value and hide left out, so that a
// dashboard's own can be laid over it.
func VariableDefinition(v model.Variable) ([]byte, error) {
	v.Current, v.Hide, v.Library = nil, 0, nil
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, err
	}
	delete(m, "name")
	return json.Marshal(m)
}

var libraryVariableColumns = `v.id::text, COALESCE(v.uid, ''), v.name, v.folder, v.scope_cluster, v.owner_user_id, ` + visibilityColumns("v.") + `, v.model,
	v.version, v.created_at, v.updated_at, v.edit_access`

const variableUsesCount = `COALESCE((SELECT count(DISTINCT u.dashboard_id) FROM dash_library_variable_uses u WHERE u.library_variable_id = v.id), 0)`

func scanLibraryVariable(row scanner) (LibraryVariable, error) {
	var v LibraryVariable
	var b []byte
	if err := row.Scan(&v.ID, &v.UID, &v.Name, &v.Folder, &v.Cluster, &v.Owner, &v.Visibility, &v.InFolder, &b, &v.Version, &v.CreatedAt,
		&v.UpdatedAt, &v.EditAccess, &v.Uses); err != nil {
		return LibraryVariable{}, err
	}
	if err := json.Unmarshal(b, &v.Variable); err != nil {
		return LibraryVariable{}, fmt.Errorf("library variable %s: %w", v.ID, err)
	}
	v.Variable.Name = v.Name
	return v, nil
}

func libraryVariableConflict(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		if pgErr.ConstraintName == "dash_library_variables_uid" {
			return ErrLibraryVariableUIDTaken
		}
		return ErrLibraryVariableNameTaken
	}
	return err
}

func (s PG) LibraryVariableList(ctx context.Context, q LibraryListQuery) ([]LibrarySummary, bool, error) {
	text := search.Patterns(q.Text)
	rows, err := s.Pool.Query(ctx, `SELECT v.id::text, COALESCE(v.uid, ''), v.name, v.folder, v.scope_cluster, v.kind, v.owner_user_id,
		`+visibilityColumns("v.")+`, v.version, v.updated_at, v.edit_access, `+variableUsesCount+` FROM dash_library_variables v
		WHERE v.deleted_at IS NULL AND (`+folderClause("$8", "$9", manageSQL(10))+` OR v.owner_user_id = $1)
		AND (($2 AND v.scope_cluster <> ALL($3)) OR (NOT $2 AND v.scope_cluster = ANY($4)))
		AND `+search.TitleSQL("v.search_name", "$5")+` AND ($6 = '' OR v.kind = $6)
		ORDER BY v.updated_at DESC, v.id LIMIT $7`,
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

func (s PG) LibraryVariableGet(ctx context.Context, id string) (LibraryVariable, error) {
	if !validID(id) {
		return LibraryVariable{}, ErrNotFound
	}
	v, err := scanLibraryVariable(s.Pool.QueryRow(ctx, `SELECT `+libraryVariableColumns+`, `+variableUsesCount+` FROM dash_library_variables v
		WHERE v.id = $1 AND v.deleted_at IS NULL`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return LibraryVariable{}, ErrNotFound
	}
	return v, err
}

func (s PG) LibraryVariableCreate(ctx context.Context, v LibraryVariable) (LibraryVariable, error) {
	b, err := VariableDefinition(v.Variable)
	if err != nil {
		return LibraryVariable{}, err
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return LibraryVariable{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	inFolder, err := placeLibrary(ctx, tx, v.Folder, v.Visibility, v.CheckPlace)
	if err != nil {
		return LibraryVariable{}, err
	}
	stored, err := scanLibraryVariable(tx.QueryRow(ctx, `WITH v AS (INSERT INTO dash_library_variables AS v (id, uid, name, folder,
		scope_cluster, owner_user_id, visibility, kind, model, search_name, edit_access) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
		COALESCE(NULLIF($11, ''), 'inherit'))
		RETURNING v.*) SELECT `+libraryVariableColumns+`, 0 FROM v`,
		v.ID, nullable(v.UID), v.Name, v.Folder, v.Cluster, v.Owner, storedVisibility(v.Visibility, inFolder), v.Variable.Kind, b, search.TitleKey(v.Name), v.EditAccess))
	if err != nil {
		return LibraryVariable{}, libraryVariableConflict(err)
	}
	return stored, tx.Commit(ctx)
}

func (s PG) LibraryVariableUpdate(ctx context.Context, id string, asked int, v LibraryVariable, check Check) (LibraryVariable, error) {
	if !validID(id) {
		return LibraryVariable{}, ErrNotFound
	}
	b, err := VariableDefinition(v.Variable)
	if err != nil {
		return LibraryVariable{}, err
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return LibraryVariable{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	held, err := holdRow(ctx, tx, "dash_library_variables", id, check, v.Folder)
	if err != nil {
		return LibraryVariable{}, err
	}
	if held.Version != asked {
		return LibraryVariable{}, &VersionConflict{Asked: asked, Current: held.Version}
	}
	if err := checkUsers(ctx, tx, id, v); err != nil {
		return LibraryVariable{}, err
	}
	if _, err := tx.Exec(ctx, `UPDATE dash_library_variables SET uid = $2, name = $3, folder = $4, scope_cluster = $5, visibility = $6,
		kind = $7, model = $8, version = version + 1, updated_at = now(), search_name = $9,
		edit_access = COALESCE(NULLIF($10, ''), edit_access) WHERE id = $1`,
		id, nullable(v.UID), v.Name, v.Folder, v.Cluster,
		storedVisibility(v.Visibility, InFolder(held.Lists, v.Folder, v.Visibility, held.InFolder, held.Release != nil && *held.Release)), v.Variable.Kind, b, search.TitleKey(v.Name), v.EditAccess); err != nil {
		return LibraryVariable{}, libraryVariableConflict(err)
	}
	stored, err := scanLibraryVariable(tx.QueryRow(ctx, `SELECT `+libraryVariableColumns+`, `+variableUsesCount+`
		FROM dash_library_variables v WHERE v.id = $1`, id))
	if err != nil {
		return LibraryVariable{}, err
	}
	return stored, tx.Commit(ctx)
}

func (s PG) LibraryVariableDelete(ctx context.Context, id string, check Check) error {
	if !validID(id) {
		return ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := holdRow(ctx, tx, "dash_library_variables", id, check); err != nil {
		return err
	}
	var uses int
	if err := tx.QueryRow(ctx, `SELECT count(DISTINCT dashboard_id) FROM dash_library_variable_uses WHERE library_variable_id = $1`, id).Scan(&uses); err != nil {
		return err
	}
	if uses > 0 {
		return &LibraryVariableInUse{Uses: uses}
	}
	if _, err := tx.Exec(ctx, `UPDATE dash_library_variables SET deleted_at = now() WHERE id = $1`, id); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s PG) LibraryVariableUses(ctx context.Context, id string) ([]LibraryVariableUse, error) {
	if !validID(id) {
		return nil, ErrNotFound
	}
	rows, err := s.Pool.Query(ctx, `SELECT d.id::text, d.title, d.folder, d.scope_cluster, d.owner_user_id, `+visibilityColumns("d.")+`, u.variable_name, d.edit_access, `+teamsColumn("d")+`, `+grantsColumn("d")+`
		FROM dash_library_variable_uses u JOIN dash_dashboards d ON d.id = u.dashboard_id AND `+live+`
		WHERE u.library_variable_id = $1 ORDER BY d.title, d.id, u.variable_name`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []LibraryVariableUse{}
	for rows.Next() {
		var u LibraryVariableUse
		var teams, grants []byte
		if err := rows.Scan(&u.DashboardID, &u.Title, &u.Folder, &u.Cluster, &u.Owner, &u.Visibility, &u.InFolder, &u.Variable, &u.EditAccess, &teams, &grants); err != nil {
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
