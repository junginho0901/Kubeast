package store

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/search"
)

// PG is the Store on the module's tables.
// PG is the Postgres store. TeamSync says that the Teams made from login groups (organizations of type 'oidc_team' and
// the rows of auth_user_teams) count: false reads and offers only the Teams made by hand, as before the sync.
type PG struct {
	Pool     *pgxpool.Pool
	TeamSync bool
}

var _ Store = PG{}

var columns = `id::text, slug, title, description, tags, folder, scope_cluster, scope_namespaces, owner_user_id,
	` + visibilityColumns("") + `, api_version, spec, source, version, created_at, updated_at, expires_at,
	provision_source, provision_missing_since IS NOT NULL, edit_access, ` + teamsColumn("dash_dashboards") + `, ` + grantsColumn("dash_dashboards") + `, ` + recentColumn("dash_dashboards")

// live is what a row must be to be read: not deleted, and not a temporary dashboard whose time has passed (a read
// leaves such a dashboard out before the sweep marks it deleted).
const live = `deleted_at IS NULL AND (expires_at IS NULL OR expires_at > now())`

type scanner interface{ Scan(dest ...any) error }

func scanDashboard(row scanner) (Dashboard, error) {
	var d Dashboard
	var spec, source, teams, grants, recent []byte
	m := &d.Doc.Metadata
	var from *string
	var missing bool
	if err := row.Scan(&m.ID, &m.Name, &m.Title, &m.Description, &m.Tags, &m.Folder, &m.Scope.Cluster,
		&m.Scope.Namespaces, &d.Owner, &d.Visibility, &d.InFolder, &d.Doc.APIVersion, &spec, &source, &m.Version, &d.CreatedAt,
		&d.UpdatedAt, &d.ExpiresAt, &from, &missing, &d.EditAccess, &teams, &grants, &recent); err != nil {
		return Dashboard{}, err
	}
	var err error
	if d.Teams, err = teamsRead(teams); err != nil {
		return Dashboard{}, err
	}
	if d.Grants, err = grantsRead(grants); err != nil {
		return Dashboard{}, err
	}
	if d.Recent, err = grantsRead(recent); err != nil {
		return Dashboard{}, err
	}
	d.Provision = provisionOf(from, missing)
	d.Doc.Kind = model.Kind
	if len(m.Tags) == 0 {
		m.Tags = nil
	}
	if len(m.Scope.Namespaces) == 0 {
		m.Scope.Namespaces = nil
	}
	if err := json.Unmarshal(spec, &d.Doc.Spec); err != nil {
		return Dashboard{}, fmt.Errorf("dashboard %s: spec: %w", m.ID, err)
	}
	if len(source) > 0 {
		d.Doc.Source = new(model.Source)
		if err := json.Unmarshal(source, d.Doc.Source); err != nil {
			return Dashboard{}, fmt.Errorf("dashboard %s: source: %w", m.ID, err)
		}
	}
	return d, nil
}

// validID: an id that is no UUID names no dashboard (the column would refuse it as a query error).
func validID(id string) bool {
	_, err := uuid.Parse(id)
	return err == nil
}

func nameTaken(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// textArray is s as a TEXT[] that is never NULL.
func textArray(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

// documentJSON is the document's spec and source as stored.
func documentJSON(doc model.Dashboard) (spec []byte, source any, err error) {
	if spec, err = json.Marshal(doc.Spec); err != nil {
		return nil, nil, err
	}
	if doc.Source == nil {
		return spec, nil, nil
	}
	s, err := json.Marshal(doc.Source)
	return spec, s, err
}

// searchColumns is what a row holds for the list's search: the title as the text is looked for in it and the metric
// names its queries read.
func searchColumns(doc model.Dashboard) (title string, metrics []string) {
	names, _ := search.Metrics(&doc)
	return search.TitleKey(doc.Metadata.Title), textArray(names)
}

// List filters in SQL, before its limit, on what the list shows: the visibility, the clusters, the search (the title,
// tags, folders and metric names of their own columns), and pages by the newest change, then the id. It reads no spec
// or source of a row; a question about a Grafana uid (UID) looks at the uid of the source, through its index.
func (s PG) List(ctx context.Context, q ListQuery) ([]Summary, string, error) {
	if q.StarsFirst {
		return s.listStarsFirst(ctx, q)
	}
	after, err := cursorOf(q.After)
	if err != nil {
		return nil, "", err
	}
	text := search.Patterns(q.Search.Text)
	args := []any{q.Viewer, q.Clusters.Every, textArray(q.Clusters.Except), textArray(q.Clusters.Only), text,
		textArray(q.Search.Tags), textArray(q.Search.Folders), textArray(q.Search.Metrics),
		after.set, after.at, after.id, q.Limit + 1, q.Author, q.Starred}
	args = append(args, manageArgs(q)...)
	args = append(args, textArray(q.FolderHidden), textArray(q.FolderOpen))
	// a question about a Grafana uid adds its condition, the index's own (migration 00060: uids up to MaxSourceUID), so the
	// plan can use the index; any other question has no condition on the source
	byUID := ""
	if q.UID != "" {
		byUID = fmt.Sprintf(` AND length(source->>'uid') <= %d AND source->>'uid' = $20`, model.MaxSourceUID)
		args = append(args, q.UID)
	}
	// a question that narrows by no value of its own is answered by one plan whatever its arguments hold
	plain := len(text) == 0 && len(q.Search.Tags) == 0 && len(q.Search.Folders) == 0 && len(q.Search.Metrics) == 0 &&
		q.Author == "" && !q.Starred && q.UID == "" &&
		len(q.FolderHidden) == 0 && len(q.FolderOpen) == 0
	out, err := s.listRows(ctx, plain, `SELECT `+listColumns+`, `+starredColumn+` FROM dash_dashboards
		WHERE `+listFilter(q.ByTeam, s.TeamSync)+`
		AND (NOT $9 OR updated_at < $10 OR (updated_at = $10 AND id > $11::uuid))`+byUID+`
		ORDER BY updated_at DESC, id LIMIT $12`, args...)
	if err != nil {
		return nil, "", err
	}
	if len(out) <= q.Limit {
		return out, "", nil
	}
	out = out[:q.Limit]
	last := out[len(out)-1]
	return out, cursor{set: true, at: last.UpdatedAt, id: last.ID}.String(), nil
}

// listRows reads a list. With generic, PostgreSQL does not plan the statement again for these arguments: left to
// choose, it plans the list every time, which was about a fifth of the read. The setting is of this batch's own
// transaction, sent with the statement in one round trip.
func (s PG) listRows(ctx context.Context, generic bool, sql string, args ...any) ([]Summary, error) {
	if !generic {
		rows, err := s.Pool.Query(ctx, sql, args...)
		if err != nil {
			return nil, err
		}
		return scanSummaries(rows)
	}
	batch := &pgx.Batch{}
	batch.Queue(`SELECT set_config('plan_cache_mode', 'force_generic_plan', true)`)
	batch.Queue(sql, args...)
	answers := s.Pool.SendBatch(ctx, batch)
	defer func() { _ = answers.Close() }()
	if _, err := answers.Exec(); err != nil {
		return nil, err
	}
	rows, err := answers.Query()
	if err != nil {
		return nil, err
	}
	out, err := scanSummaries(rows)
	if err != nil {
		return nil, err
	}
	return out, answers.Close()
}

// listFilter is what a list keeps before its order and its page: $1 the viewer, $2 to $4 the clusters, $5 the title
// patterns (search.Patterns), $6 to $8 the tags, folders and metrics, $13 the author ("" is any), $14 whether only the viewer's starred
// ones and $15 to $17 the clusters of manageArgs, $18 and $19 the folder texts hidden and opened. $9 to $12 are the page's cursor and limit, which the list adds; so is
// $20, the Grafana uid, when one is asked (the stars-first list's group).
func listFilter(byTeam, teamSync bool) string {
	admins := ""
	if byTeam {
		admins = ` OR (visibility = 'team' AND edit_access = 'owner' AND ` + manageSQL(15) + `)`
	}
	return live + ` AND (` + folderClause("$18", "$19", manageSQL(15)) + ` OR owner_user_id = $1` + teamClause(byTeam, teamSync, "$1") + admins +
		grantClause(byTeam, teamSync, "$1", manageSQL(15), "") + `)
		AND (($2 AND scope_cluster <> ALL($3)) OR (NOT $2 AND scope_cluster = ANY($4)))
		AND ` + search.TitleSQL("search_title", "$5") + `
		AND tags @> $6 AND (cardinality($7::text[]) = 0 OR folder = ANY($7)) AND metrics @> $8
		AND ($13 = '' OR owner_user_id = $13)
		AND (NOT $14 OR EXISTS (SELECT 1 FROM dash_stars m WHERE m.user_id = $1 AND m.dashboard_id = dash_dashboards.id))`
}

// folderClause is a list's rule of a shared row: its folder is not one hidden from the viewer, or it is stored as
// "folder" and its folder is one opened to them; the managers of its cluster (manage) see both.
func folderClause(hidden, open, manage string) string {
	return `(visibility = 'shared' AND NOT folder = ANY(` + hidden + `::text[]) OR visibility = '` + dbFolder + `' AND folder = ANY(` + open +
		`::text[]) OR visibility IN ('shared', '` + dbFolder + `') AND ` + manage + `)`
}

// manageSQL holds a row to the clusters of the three arguments from $first on: every, except and only.
func manageSQL(first int) string {
	return fmt.Sprintf(`(($%d::bool AND scope_cluster <> ALL($%d::text[])) OR (NOT $%d::bool AND scope_cluster = ANY($%d::text[])))`,
		first, first+1, first, first+2)
}

// manageArgs are the arguments of manageSQL for a list.
func manageArgs(q ListQuery) []any {
	c := q.Manage
	return []any{c.Every, textArray(c.Except), textArray(c.Only)}
}

// starredColumn is the viewer's mark on the row; the viewer's marks are read only when the list asked for them.
const starredColumn = `($14 AND EXISTS (SELECT 1 FROM dash_stars m WHERE m.user_id = $1 AND m.dashboard_id = dash_dashboards.id))`

func scanSummaries(rows pgx.Rows) ([]Summary, error) {
	defer rows.Close()
	var out []Summary
	for rows.Next() {
		var starred bool
		d, err := scanSummary(rows, &starred)
		if err != nil {
			return nil, err
		}
		d.Starred = starred
		out = append(out, d)
	}
	return out, rows.Err()
}

// listStarsFirst is the list with the viewer's starred dashboards before the others, each group the newest change first.
// Its cursor holds the group, so it is read by this list alone.
func (s PG) listStarsFirst(ctx context.Context, q ListQuery) ([]Summary, string, error) {
	after, err := starsCursorOf(q.After)
	if err != nil {
		return nil, "", err
	}
	text := search.Patterns(q.Search.Text)
	args := []any{q.Viewer, q.Clusters.Every, textArray(q.Clusters.Except), textArray(q.Clusters.Only), text,
		textArray(q.Search.Tags), textArray(q.Search.Folders), textArray(q.Search.Metrics),
		after.set, after.at, after.id, q.Limit + 1, q.Author, q.Starred}
	args = append(append(args, manageArgs(q)...), textArray(q.FolderHidden), textArray(q.FolderOpen), after.group)
	rows, err := s.Pool.Query(ctx, `SELECT `+listColumns+`, starred FROM (
		SELECT *, EXISTS (SELECT 1 FROM dash_stars m WHERE m.user_id = $1 AND m.dashboard_id = dash_dashboards.id) AS starred
		FROM dash_dashboards WHERE `+listFilter(q.ByTeam, s.TeamSync)+`) dash_dashboards
		WHERE (NOT $9 OR starred::int < $20 OR (starred::int = $20 AND (updated_at < $10 OR (updated_at = $10 AND id > $11::uuid))))
		ORDER BY starred DESC, updated_at DESC, id LIMIT $12`, args...)
	if err != nil {
		return nil, "", err
	}
	out, err := scanSummaries(rows)
	if err != nil {
		return nil, "", err
	}
	if len(out) <= q.Limit {
		return out, "", nil
	}
	out = out[:q.Limit]
	last := out[len(out)-1]
	group := 0
	if last.Starred {
		group = 1
	}
	return out, starsCursor{cursor: cursor{set: true, at: last.UpdatedAt, id: last.ID}, group: group}.String(), nil
}

// starsCursor is where a stars-first page ended: the group (1 starred, 0 the others) and the last row.
type starsCursor struct {
	cursor
	group int
}

const starsCursorMark = "*"

func (c starsCursor) String() string {
	return starsCursorMark + base64.RawURLEncoding.EncodeToString([]byte(fmt.Sprintf("%d %s %s", c.group, c.at.UTC().Format(time.RFC3339Nano), c.id)))
}

func starsCursorOf(s string) (starsCursor, error) {
	if s == "" {
		return starsCursor{cursor: cursor{id: uuid.Nil.String()}}, nil
	}
	body, ok := strings.CutPrefix(s, starsCursorMark)
	if !ok {
		return starsCursor{}, ErrBadCursor
	}
	b, err := base64.RawURLEncoding.DecodeString(body)
	if err != nil {
		return starsCursor{}, ErrBadCursor
	}
	parts := strings.Split(string(b), " ")
	if len(parts) != 3 || (parts[0] != "0" && parts[0] != "1") {
		return starsCursor{}, ErrBadCursor
	}
	at, err := time.Parse(time.RFC3339Nano, parts[1])
	if err != nil || !validID(parts[2]) {
		return starsCursor{}, ErrBadCursor
	}
	return starsCursor{cursor: cursor{set: true, at: at, id: parts[2]}, group: int(parts[0][0] - '0')}, nil
}

// summaryColumns are what a list's row and a Head read: the metadata, never the spec or the source.
var summaryColumns = summaryFields + `, ` + grantsColumn("dash_dashboards")

// listColumns is summaryColumns for the rows of a list, whose viewer is $1: their grants are those that can name them.
var listColumns = summaryFields + `, ` + viewerGrantsColumn("dash_dashboards", "$1")

// summaryFields is summaryColumns before the grants.
var summaryFields = `id::text, slug, title, tags, folder, scope_cluster, scope_namespaces, owner_user_id, ` + visibilityColumns("") + `, version,
	updated_at, expires_at, left(description, ` + strconv.Itoa(SummaryDescriptionMax) + `),
	provision_source, provision_missing_since IS NOT NULL, edit_access, ` + teamsColumn("dash_dashboards")

func scanSummary(row scanner, extra ...any) (Summary, error) {
	var d Summary
	var from *string
	var missing bool
	var teams, grants []byte
	if err := row.Scan(append([]any{&d.ID, &d.Name, &d.Title, &d.Tags, &d.Folder, &d.Scope.Cluster, &d.Scope.Namespaces, &d.Owner,
		&d.Visibility, &d.InFolder, &d.Version, &d.UpdatedAt, &d.ExpiresAt, &d.Description, &from, &missing, &d.EditAccess, &teams, &grants}, extra...)...); err != nil {
		return Summary{}, err
	}
	var err error
	if d.Teams, err = teamsRead(teams); err != nil {
		return Summary{}, err
	}
	if d.Grants, err = grantsRead(grants); err != nil {
		return Summary{}, err
	}
	d.Provision = provisionOf(from, missing)
	if len(d.Tags) == 0 {
		d.Tags = nil
	}
	if len(d.Scope.Namespaces) == 0 {
		d.Scope.Namespaces = nil
	}
	return d, nil
}

func (s PG) Head(ctx context.Context, id string) (Summary, error) {
	if !validID(id) {
		return Summary{}, ErrNotFound
	}
	d, err := scanSummary(s.Pool.QueryRow(ctx, `SELECT `+summaryColumns+` FROM dash_dashboards WHERE id = $1 AND `+live, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Summary{}, ErrNotFound
	}
	return d, err
}

// cursor is where a list's page ended: the last row's change time and id.
type cursor struct {
	set bool
	at  time.Time
	id  string
}

func (c cursor) String() string {
	return base64.RawURLEncoding.EncodeToString([]byte(c.at.UTC().Format(time.RFC3339Nano) + " " + c.id))
}

// cursorOf reads a cursor String wrote; "" is none.
func cursorOf(s string) (cursor, error) {
	if s == "" {
		return cursor{id: uuid.Nil.String()}, nil
	}
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		return cursor{}, ErrBadCursor
	}
	at, id, ok := strings.Cut(string(b), " ")
	t, err := time.Parse(time.RFC3339Nano, at)
	if !ok || err != nil || !validID(id) {
		return cursor{}, ErrBadCursor
	}
	return cursor{set: true, at: t, id: id}, nil
}

func (s PG) Get(ctx context.Context, id string) (Dashboard, error) {
	if !validID(id) {
		return Dashboard{}, ErrNotFound
	}
	d, err := scanDashboard(s.Pool.QueryRow(ctx, `SELECT `+columns+` FROM dash_dashboards WHERE id = $1 AND `+live, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Dashboard{}, ErrNotFound
	}
	return d, err
}

func (s PG) Create(ctx context.Context, d Dashboard, message string, keep Retention) (Dashboard, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return Dashboard{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if d.Visibility == Shared {
		lists, err := lockFolders(ctx, tx, d.Doc.Metadata.Folder)
		if err != nil {
			return Dashboard{}, err
		}
		if d.CheckPlace != nil {
			if err := d.CheckPlace(lists); err != nil {
				return Dashboard{}, err
			}
		}
		d.InFolder = InFolder(lists, d.Doc.Metadata.Folder, d.Visibility, false, false)
	}
	stored, err := insertDashboard(ctx, tx, d)
	if err != nil {
		return Dashboard{}, err
	}
	m := d.Doc.Metadata
	if err := addVersion(ctx, tx, stored, d.Owner, message, keep); err != nil {
		return Dashboard{}, err
	}
	if err := syncUses(ctx, tx, m.ID, stored.Doc); err != nil {
		return Dashboard{}, err
	}
	if err := syncVariableUses(ctx, tx, stored); err != nil {
		return Dashboard{}, err
	}
	if d.Visibility == Team {
		if err := writeTeams(ctx, tx, m.ID, TeamIDs(d.Teams)); err != nil {
			return Dashboard{}, err
		}
		if stored.Teams, err = teamsOf(ctx, tx, m.ID); err != nil {
			return Dashboard{}, err
		}
	}
	return stored, tx.Commit(ctx)
}

// insertDashboard writes d's row, at version 1.
func insertDashboard(ctx context.Context, tx pgx.Tx, d Dashboard) (Dashboard, error) {
	spec, source, err := documentJSON(d.Doc)
	if err != nil {
		return Dashboard{}, err
	}
	m := d.Doc.Metadata
	title, metrics := searchColumns(d.Doc)
	stored, err := scanDashboard(tx.QueryRow(ctx, `INSERT INTO dash_dashboards (id, slug, title, description, tags, folder,
		scope_cluster, scope_namespaces, owner_user_id, visibility, api_version, spec, source, version, search_title, metrics,
		expires_at, edit_access)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 1, $14, $15, $16, coalesce(nullif($17, ''), 'inherit')) RETURNING `+columns,
		m.ID, m.Name, m.Title, m.Description, textArray(m.Tags), m.Folder, m.Scope.Cluster, textArray(m.Scope.Namespaces),
		d.Owner, storedVisibility(d.Visibility, d.InFolder), d.Doc.APIVersion, spec, source, title, metrics, d.ExpiresAt, d.EditAccess))
	if nameTaken(err) {
		return Dashboard{}, ErrNameTaken
	}
	return stored, err
}

// updateDashboard writes doc over the row id as its next version; editAccess "" keeps the row's.
func updateDashboard(ctx context.Context, tx pgx.Tx, id string, doc model.Dashboard, visibility, editAccess string) (Dashboard, error) {
	spec, source, err := documentJSON(doc)
	if err != nil {
		return Dashboard{}, err
	}
	m := doc.Metadata
	title, metrics := searchColumns(doc)
	stored, err := scanDashboard(tx.QueryRow(ctx, `UPDATE dash_dashboards SET slug = $2, title = $3, description = $4,
		tags = $5, folder = $6, scope_cluster = $7, scope_namespaces = $8, visibility = $9, api_version = $10, spec = $11,
		source = $12, version = version + 1, updated_at = now(), search_title = $13, metrics = $14,
		edit_access = coalesce(nullif($15, ''), edit_access)
		WHERE id = $1 RETURNING `+columns,
		id, m.Name, m.Title, m.Description, textArray(m.Tags), m.Folder, m.Scope.Cluster, textArray(m.Scope.Namespaces),
		visibility, doc.APIVersion, spec, source, title, metrics, editAccess))
	if nameTaken(err) {
		return Dashboard{}, ErrNameTaken
	}
	return stored, err
}

// hold locks dashboard id's row for the rest of tx and runs check on it: ErrNotFound for none, check's error. The folder
// lists that may govern the row's folder, and those of the folders in to (where a save would put it), are locked first.
func hold(ctx context.Context, tx pgx.Tx, id string, check Check, to ...string) (Held, error) {
	h, err := heldInFolders(ctx, tx, `SELECT folder FROM dash_dashboards WHERE id = $1 AND `+live, []any{id}, to,
		func(tx pgx.Tx) (Held, error) { return holdDashboard(ctx, tx, id) })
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

// heldInFolders locks the folder lists of the row whose folder the query reads, and then the row itself (lock). A row
// moved between the two is taken again under a savepoint, so folder rows are always locked before the dashboard's.
func heldInFolders(ctx context.Context, tx pgx.Tx, query string, args []any, to []string, lock func(pgx.Tx) (Held, error)) (Held, error) {
	for range 3 {
		sp, err := tx.Begin(ctx)
		if err != nil {
			return Held{}, err
		}
		var was string
		err = sp.QueryRow(ctx, query, args...).Scan(&was)
		if errors.Is(err, pgx.ErrNoRows) {
			return Held{}, ErrNotFound
		}
		if err != nil {
			return Held{}, err
		}
		lists, err := lockFolders(ctx, sp, append([]string{was}, to...)...)
		if err != nil {
			return Held{}, err
		}
		h, err := lock(sp)
		if err != nil {
			return Held{}, err
		}
		if h.Folder != was {
			if err := sp.Rollback(ctx); err != nil {
				return Held{}, err
			}
			continue
		}
		h.Lists, h.Release = lists, new(bool)
		return h, sp.Commit(ctx)
	}
	return Held{}, errors.New("the dashboard kept moving between folders while it was held")
}

// holdDashboard is the row of dashboard id as hold reads it, locked.
func holdDashboard(ctx context.Context, tx pgx.Tx, id string) (Held, error) {
	var h Held
	var editable, from *string
	var missing bool
	var teams []byte
	err := tx.QueryRow(ctx, `SELECT owner_user_id, `+visibilityColumns("")+`, scope_cluster, folder, slug, version, spec #>> '{ext,editable}',
		provision_source, provision_missing_since IS NOT NULL, edit_access, `+teamsColumn("dash_dashboards")+`
		FROM dash_dashboards WHERE id = $1 AND `+live+` FOR UPDATE`, id).Scan(&h.Owner, &h.Visibility, &h.InFolder, &h.Cluster, &h.Folder, &h.Name, &h.Version, &editable, &from, &missing, &h.EditAccess, &teams)
	if errors.Is(err, pgx.ErrNoRows) {
		return Held{}, ErrNotFound
	}
	if err != nil {
		return Held{}, err
	}
	h.Provision = provisionOf(from, missing)
	if h.Teams, err = teamsRead(teams); err != nil {
		return Held{}, err
	}
	if editable != nil && *editable == "false" {
		// the document as the held row has it, read after the lock was taken
		cur, err := scanDashboard(tx.QueryRow(ctx, `SELECT `+columns+` FROM dash_dashboards WHERE id = $1`, id))
		if err != nil {
			return Held{}, err
		}
		h.Locked, h.Current = cur.Doc.Locked(), &cur.Doc
	}
	if h.Visibility == Team {
		// a statement that waited for the lock read the names as they were before the wait: read them again
		if h.Teams, err = teamsOf(ctx, tx, id); err != nil {
			return Held{}, err
		}
	}
	if h.Grants, err = grantsOf(ctx, tx, id); err != nil {
		return Held{}, err
	}
	return h, nil
}

func (s PG) Update(ctx context.Context, id string, asked int, doc model.Dashboard, visibility, author, message string, keep Retention, check Check) (Dashboard, error) {
	return s.update(ctx, id, asked, doc, visibility, "", author, message, keep, check, nil, false)
}

// UpdateWithTeams is Update with the names the dashboard is shared with written in the same transaction: teams for
// visibility team, none otherwise. The save and its names stand or fall together.
func (s PG) UpdateWithTeams(ctx context.Context, id string, asked int, doc model.Dashboard, visibility, author, message string, keep Retention, check Check, teams []int) (Dashboard, error) {
	return s.update(ctx, id, asked, doc, visibility, "", author, message, keep, check, teams, true)
}

// UpdateWithAccess is Update, or UpdateWithTeams with withTeams, that writes the dashboard's edit_access too.
func (s PG) UpdateWithAccess(ctx context.Context, id string, asked int, doc model.Dashboard, visibility, editAccess, author, message string, keep Retention, check Check, teams []int, withTeams bool) (Dashboard, error) {
	return s.update(ctx, id, asked, doc, visibility, editAccess, author, message, keep, check, teams, withTeams)
}

func (s PG) update(ctx context.Context, id string, asked int, doc model.Dashboard, visibility, editAccess, author, message string, keep Retention, check Check, teams []int, withTeams bool) (Dashboard, error) {
	if !validID(id) {
		return Dashboard{}, ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return Dashboard{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	held, err := hold(ctx, tx, id, check, doc.Metadata.Folder)
	if err != nil {
		return Dashboard{}, err
	}
	if held.Version != asked {
		return Dashboard{}, &VersionConflict{Asked: asked, Current: held.Version}
	}
	inFolder := InFolder(held.Lists, doc.Metadata.Folder, visibility, held.InFolder, *held.Release)
	stored, err := updateDashboard(ctx, tx, id, doc, storedVisibility(visibility, inFolder), editAccess)
	if err != nil {
		return Dashboard{}, err
	}
	if err := addVersion(ctx, tx, stored, author, message, keep); err != nil {
		return Dashboard{}, err
	}
	if err := syncUses(ctx, tx, id, stored.Doc); err != nil {
		return Dashboard{}, err
	}
	if err := syncVariableUses(ctx, tx, stored); err != nil {
		return Dashboard{}, err
	}
	if withTeams {
		if visibility != Team {
			teams = nil
		}
		if err := writeTeams(ctx, tx, id, teams); err != nil {
			return Dashboard{}, err
		}
		if stored.Teams, err = teamsOf(ctx, tx, id); err != nil {
			return Dashboard{}, err
		}
	}
	return stored, tx.Commit(ctx)
}

// addVersion writes the version row of a save, with the scope cluster of the document it keeps, and drops the versions
// keep does not hold: those not among the newest keep.Keep (version numbers run without a gap) that are older than
// keep.MaxAge. A create, an update, a restore and an import all save through it.
func addVersion(ctx context.Context, tx pgx.Tx, d Dashboard, author, message string, keep Retention) error {
	doc := d.Doc
	doc.Metadata.ID, doc.Metadata.Version = "", 0
	b, err := json.Marshal(doc)
	if err != nil {
		return err
	}
	id, version := d.Doc.Metadata.ID, d.Doc.Metadata.Version
	if _, err := tx.Exec(ctx, `INSERT INTO dash_versions (dashboard_id, version, document, scope_cluster, author_user_id, message)
		VALUES ($1, $2, $3, $4, $5, $6)`, id, version, b, doc.Metadata.Scope.Cluster, author, message); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `DELETE FROM dash_versions WHERE dashboard_id = $1 AND version <= $2
		AND created_at < now() - make_interval(secs => $3)`, id, version-max(keep.Keep, 1), keep.MaxAge.Seconds())
	return err
}

func (s PG) Delete(ctx context.Context, id string, check Check) error {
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
	if _, err := tx.Exec(ctx, `UPDATE dash_dashboards SET deleted_at = now() WHERE id = $1`, id); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM dash_library_panel_uses WHERE dashboard_id = $1`, id); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM dash_library_variable_uses WHERE dashboard_id = $1`, id); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Versions reads the version rows' own columns, never their documents: a dashboard keeps up to
// modules.dashboards.versions.keep of them (50 by default) of up to 4 MiB each.
func (s PG) Versions(ctx context.Context, id string) ([]Version, error) {
	if _, err := s.Get(ctx, id); err != nil {
		return nil, err
	}
	rows, err := s.Pool.Query(ctx, `SELECT version, author_user_id, message, created_at, scope_cluster FROM dash_versions
		WHERE dashboard_id = $1 ORDER BY version DESC`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Version{}
	for rows.Next() {
		var v Version
		if err := rows.Scan(&v.Version, &v.Author, &v.Message, &v.CreatedAt, &v.Cluster); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

func (s PG) VersionDocument(ctx context.Context, id string, version int) (model.Dashboard, error) {
	if !validID(id) {
		return model.Dashboard{}, ErrNotFound
	}
	var b []byte
	err := s.Pool.QueryRow(ctx, `SELECT v.document FROM dash_versions v JOIN dash_dashboards d ON d.id = v.dashboard_id
		WHERE v.dashboard_id = $1 AND v.version = $2 AND d.deleted_at IS NULL AND (d.expires_at IS NULL OR d.expires_at > now())`, id, version).Scan(&b)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.Dashboard{}, ErrNotFound
	}
	if err != nil {
		return model.Dashboard{}, err
	}
	var doc model.Dashboard
	if err := json.Unmarshal(b, &doc); err != nil {
		return model.Dashboard{}, fmt.Errorf("dashboard %s version %d: %w", id, version, err)
	}
	return doc, nil
}
