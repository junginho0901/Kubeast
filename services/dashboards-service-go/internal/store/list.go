package store

// The list of dashboards. Its SQL names only what the question asks: a condition that a question does not have is not
// in the statement, so PostgreSQL plans what is run and can keep the plan. What names the viewer beside the rows (what
// they are given, the teams of a team row) is read once for the page, not once for each row.

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/search"
)

// sqlArgs numbers the arguments of a statement as its text names them.
type sqlArgs []any

func (a *sqlArgs) add(v any) string {
	*a = append(*a, v)
	return "$" + strconv.Itoa(len(*a))
}

// List filters in SQL, before its limit, on what the list shows: the visibility, the clusters, the search (the title,
// tags, folders and metric names of their own columns), and pages by the newest change, then the id. It reads no spec
// or source of a row; a question about a Grafana uid (UID) looks at the uid of the source, through its index.
// StarsFirst puts the viewer's starred dashboards before the others, each group the newest change first; its cursor
// holds the group.
func (s PG) List(ctx context.Context, q ListQuery) ([]Summary, string, error) {
	rows, next, _, err := s.list(ctx, q)
	return rows, next, err
}

// list is List; free says, of a q with noFolders, that no folder had a list when the rows had been read.
func (s PG) list(ctx context.Context, q ListQuery) (out []Summary, next string, free bool, err error) {
	var after starsCursor
	if q.StarsFirst {
		after, err = starsCursorOf(q.After)
	} else {
		after.cursor, err = cursorOf(q.After)
	}
	if err != nil {
		return nil, "", false, err
	}
	var a sqlArgs
	where := listFilter(q, s.TeamSync, &a)
	if q.noFolders {
		where += ` AND NOT EXISTS (SELECT 1 FROM dash_folders)`
	}
	starred, order := strconv.FormatBool(q.Starred), ""
	if q.StarsFirst {
		starred, order = `(dash_dashboards.id IN (SELECT m.dashboard_id FROM dash_stars m WHERE m.user_id = $1::text))`, "starred DESC, "
	}
	if after.set {
		at := a.add(after.at)
		// the first condition says no more than the second and is the one the index starts at
		past := `(updated_at <= ` + at + ` AND (updated_at < ` + at + ` OR dash_dashboards.id > ` + a.add(after.id) + `::uuid))`
		switch {
		case !q.StarsFirst:
			where += ` AND ` + past
		case after.group == 1:
			where += ` AND (NOT ` + starred + ` OR ` + past + `)`
		default:
			where += ` AND NOT ` + starred + ` AND ` + past
		}
	}
	if q.UID != "" && !q.StarsFirst {
		// the index's own condition (migration 00060: uids up to MaxSourceUID), so the plan can use the index
		where += fmt.Sprintf(` AND length(source->>'uid') <= %d AND source->>'uid' = %s`, model.MaxSourceUID, a.add(q.UID))
	}
	if q.narrowed() {
		// the viewer in a subquery is there for a kept plan (namesViewer)
		where = strings.ReplaceAll(where, `(SELECT $1::text)`, `$1::text`) + plannedEachTime(&a)
	}
	with := ""
	if q.ByTeam {
		// The rules read the viewer's teams in more than one place: they are read, and planned, once. An array of them
		// takes less to plan than a join.
		teams := viewerTeamIDs(s.TeamSync, "$1::text")
		with = `WITH mine AS MATERIALIZED (` + teams + `) `
		where = strings.NewReplacer(` IN (`+teams+`)`, ` = ANY(ARRAY(SELECT id FROM mine))`, teams, `SELECT id FROM mine`).Replace(where)
	}
	read := pageRows(q.Limit + 1)
	conn, err := s.Pool.Acquire(ctx)
	if err != nil {
		return nil, "", false, err
	}
	defer conn.Release()
	batch := &pgx.Batch{}
	batch.Queue(with+`SELECT `+listFields+`, `+starred+` AS starred
		FROM dash_dashboards WHERE `+where+` ORDER BY `+order+`updated_at DESC, dash_dashboards.id LIMIT `+strconv.Itoa(read), a...)
	batch.Queue(givenSQL(q.ByTeam, s.TeamSync, "", givenAhead+1, q.noFolders), q.Viewer) // after the rows (scanGiven)
	both := conn.SendBatch(ctx, batch)
	defer func() { _ = both.Close() }()
	rows, err := both.Query()
	if err != nil {
		return nil, "", false, err
	}
	if out, err = scanListed(rows); err != nil {
		return nil, "", false, err
	}
	if rows, err = both.Query(); err != nil {
		return nil, "", false, err
	}
	by, given, lists, err := scanGiven(rows)
	if err != nil {
		return nil, "", false, err
	}
	free = q.noFolders && !lists
	if err := both.Close(); err != nil {
		return nil, "", false, err
	}
	if len(out) > q.Limit {
		out = out[:q.Limit]
		last := out[len(out)-1]
		c := cursor{set: true, at: last.UpdatedAt, id: last.ID}
		next = c.String()
		if q.StarsFirst {
			group := 0
			if last.Starred {
				group = 1
			}
			next = starsCursor{cursor: c, group: group}.String()
		}
	}
	if err := fillTeams(ctx, conn, out); err != nil {
		return nil, "", false, err
	}
	if given > givenAhead {
		ids := make([]string, len(out))
		for i, d := range out {
			ids[i] = d.ID
		}
		if rows, err = conn.Query(ctx, givenSQL(q.ByTeam, s.TeamSync, ` AND g.dashboard_id = ANY($2::uuid[])`, 0, false), q.Viewer, ids); err != nil {
			return nil, "", false, err
		}
		if by, given, _, err = scanGiven(rows); err != nil {
			return nil, "", false, err
		}
	}
	if given > 0 {
		for i := range out {
			out[i].Grants = by[out[i].ID]
		}
	}
	return out, next, free, nil
}

// narrowed says that q holds the list to some words, tags, folders, metrics or an author: it finds one row or all of
// them. The viewer's clusters alone do not narrow it, and such a list keeps its plan: planning it again at every run costs
// more than reading it, though a viewer whose clusters hold few of the rows is answered by a plan made for any clusters.
func (q ListQuery) narrowed() bool {
	return q.Author != "" ||
		len(q.Search.Text)+len(q.Search.Tags)+len(q.Search.Folders)+len(q.Search.Metrics) > 0
}

// plannedEachTime is a condition that is always true and has PostgreSQL plan a kept statement for the arguments of each
// run: a plan kept from a folder of one row reads the whole table for another. PostgreSQL keeps a plan only when it
// costs less than those made for the arguments, and the plan to keep, which does not know the argument is 0, counts the
// cost of a billion rows. They are never read: with the argument known, the condition is gone before the plan is made.
// (plan_cache_mode would say the same, but a setting pins the client connection of RDS Proxy; see jitOff.)
func plannedEachTime(a *sqlArgs) string {
	return ` AND (` + a.add(0) + `::int = 0 OR (SELECT count(*) FROM generate_series(1, 1000000000)) = 0)`
}

// ListWithoutFolders is List of an installation with no folder list, asked in one trip: q names no folder texts, and no
// row is answered once a folder list exists. free says that none existed after the rows were read, with or without rows;
// without it the caller reads the lists.
func (s PG) ListWithoutFolders(ctx context.Context, q ListQuery) (rows []Summary, next string, free bool, err error) {
	q.noFolders, q.FolderHidden, q.FolderOpen = true, nil, nil
	return s.list(ctx, q)
}

// pageRows is the LIMIT a page of n rows is read with, the next of a few steps: the limit is written in the statement,
// where the plan is made for it, and a caller's own limit makes no statement of its own.
func pageRows(n int) int {
	for _, step := range []int{11, 51, 101, 201, 501, 1001} {
		if n <= step {
			return step
		}
	}
	return n
}

// listFilter is what a list keeps before its order and its page; the viewer is $1. In a list that is not narrowed, the
// viewer's clusters stand in coalesce(..., false), which every value of its argument is planned the same: the plan for one
// viewer is that of the next, and is kept. A narrowed one is planned for its arguments (plannedEachTime).
func listFilter(q ListQuery, teamSync bool, a *sqlArgs) string {
	const me = "$1::text"
	a.add(q.Viewer)
	manage := clustersSQL(q.Manage, a)
	admins := ""
	if q.ByTeam && manage != "false" {
		admins = ` OR (visibility = 'team' AND edit_access = 'owner' AND ` + manage + `)`
	}
	shared := `visibility = 'shared'`
	if len(q.FolderHidden) > 0 {
		shared += ` AND NOT folder IN (SELECT unnest(` + a.add(q.FolderHidden) + `::text[]))`
	}
	if len(q.FolderOpen) > 0 {
		shared += ` OR visibility = '` + dbFolder + `' AND folder IN (SELECT unnest(` + a.add(q.FolderOpen) + `::text[]))`
	}
	if manage != "false" {
		shared += ` OR visibility IN ('shared', '` + dbFolder + `') AND ` + manage
	}
	clusters := clustersSQL
	if q.narrowed() {
		clusters = clustersHeld // planned for its arguments: PostgreSQL is told what it compares
	}
	where := live + ` AND ((` + shared + `) OR owner_user_id = ` + me +
		teamClause(q.ByTeam, teamSync, me) + admins + grantClause(q.ByTeam, teamSync, me, manage, "") + `) AND ` + clusters(q.Clusters, a)
	switch text := search.Patterns(q.Search.Text); len(text) {
	case 0:
	case 1:
		where += ` AND search_title LIKE ` + a.add(text[0]) + ` ESCAPE '\'`
	default:
		where += ` AND ` + search.TitleSQL("search_title", a.add(text))
	}
	if len(q.Search.Tags) > 0 {
		where += ` AND tags @> ` + a.add(q.Search.Tags)
	}
	if len(q.Search.Folders) > 0 {
		where += ` AND folder = ANY(` + a.add(q.Search.Folders) + `::text[])`
	}
	if len(q.Search.Metrics) > 0 {
		where += ` AND metrics @> ` + a.add(q.Search.Metrics)
	}
	if q.Author != "" {
		where += ` AND owner_user_id = ` + a.add(q.Author)
	}
	if q.Starred {
		where += ` AND EXISTS (SELECT 1 FROM dash_stars m WHERE m.user_id = ` + me + ` AND m.dashboard_id = dash_dashboards.id)`
	}
	return where
}

// clustersSQL is clustersHeld in coalesce(..., false), for a plan that is kept (listFilter).
func clustersSQL(c Clusters, a *sqlArgs) string {
	held := clustersHeld(c, a)
	if held == "true" || held == "false" {
		return held
	}
	return `coalesce(` + held + `, false)`
}

// clustersHeld holds a row to c as Clusters.Has does: true for every cluster, false for none.
func clustersHeld(c Clusters, a *sqlArgs) string {
	switch {
	case c.Every && len(c.Except) == 0:
		return "true"
	case c.Every:
		return `scope_cluster <> ALL(` + a.add(c.Except) + `::text[])`
	case len(c.Only) == 0:
		return "false"
	case len(c.Only) == 1:
		return `scope_cluster = ` + a.add(c.Only[0]) + `::text`
	}
	return `scope_cluster = ANY(` + a.add(c.Only) + `::text[])`
}

// listFields is what a list reads of a row: the visibility as it is stored, and neither teams nor grants, which
// fillTeams and givenSQL read for the page.
var listFields = `id::text, slug, title, tags, folder, scope_cluster, scope_namespaces, owner_user_id, visibility, version,
	updated_at, expires_at, left(description, ` + strconv.Itoa(SummaryDescriptionMax) + `),
	provision_source, provision_missing_since IS NOT NULL, edit_access`

// scanListed reads the rows of a list.
func scanListed(rows pgx.Rows) (out []Summary, err error) {
	defer rows.Close()
	for rows.Next() {
		var d Summary
		var from *string
		var missing bool
		if err := rows.Scan(&d.ID, &d.Name, &d.Title, &d.Tags, &d.Folder, &d.Scope.Cluster, &d.Scope.Namespaces, &d.Owner, &d.Visibility, &d.Version,
			&d.UpdatedAt, &d.ExpiresAt, &d.Description, &from, &missing, &d.EditAccess, &d.Starred); err != nil {
			return nil, err
		}
		d.asListed(from, missing)
		out = append(out, d)
	}
	return out, rows.Err()
}

// asListed finishes a row read by listFields, whose visibility is as stored.
func (d *Summary) asListed(from *string, missing bool) {
	if d.Visibility == dbFolder {
		d.Visibility, d.InFolder = Shared, true
	}
	d.Provision = provisionOf(from, missing)
	if len(d.Tags) == 0 {
		d.Tags = nil
	}
	if len(d.Scope.Namespaces) == 0 {
		d.Scope.Namespaces = nil
	}
}

// fillTeams reads the teams of the rows of visibility team in one query, when there are any: [] for a row no team of
// which is left. A row's Teams stays nil otherwise.
func fillTeams(ctx context.Context, q queryer, out []Summary) error {
	var ids []string
	at := map[string]int{}
	for i, d := range out {
		if d.Visibility == Team {
			ids, at[d.ID] = append(ids, d.ID), i
			out[i].Teams = []TeamRef{}
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := q.Query(ctx, `SELECT t.dashboard_id::text, o.id, o.name, o.type FROM dash_dashboard_teams t JOIN organizations o ON o.id = t.team_id
		WHERE t.dashboard_id = ANY($1::uuid[]) ORDER BY o.name, o.id`, ids)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, kind string
		var t TeamRef
		if err := rows.Scan(&id, &t.ID, &t.Name, &kind); err != nil {
			return err
		}
		t.Source = sourceOf(kind)
		out[at[id]].Teams = append(out[at[id]].Teams, t)
	}
	return rows.Err()
}

// givenAhead is how many of the viewer's grants a list asks for with its rows, in the same trip: reading that many costs
// less than another trip. A viewer given more has those of the page read by its ids.
const givenAhead = 200

// folderMark is the kind of givenSQL's row that says there is a folder list: no grant is of that kind.
const folderMark = "folders"

// givenSQL reads the live grants that name the viewer ($1) or, with byTeam, a team of theirs, held to of; most is a
// LIMIT, 0 for none. With folders it reads one row more, of kind folderMark, when there is a folder list.
func givenSQL(byTeam, sync bool, of string, most int, folders bool) string {
	one := `SELECT g.dashboard_id::text, g.kind, g.principal, g.origin, g.level, g.expires_at, g.created_by, g.created_at
		FROM dash_dashboard_grants g WHERE (g.expires_at IS NULL OR g.expires_at > now())` + of + ` AND `
	q := one + strings.Join(namesViewer(byTeam, sync, "$1::text"), ` UNION ALL `+one)
	if most > 0 {
		q += ` LIMIT ` + strconv.Itoa(most)
	}
	q = `SELECT * FROM (` + q + `) given`
	if folders {
		q += ` UNION ALL SELECT '', '` + folderMark + `', '', '', '', NULL, '', now() WHERE EXISTS (SELECT 1 FROM dash_folders)`
	}
	return q + ` ORDER BY 2, 3, 4`
}

// scanGiven reads givenSQL's rows by their dashboard, and counts them. They are read after the page: one taken back in
// between is gone, and the API's rule, which looks at them, then leaves the row out.
func scanGiven(rows pgx.Rows) (by map[string][]Grant, n int, lists bool, err error) {
	defer rows.Close()
	by = map[string][]Grant{}
	for rows.Next() {
		var id string
		var g Grant
		if err := rows.Scan(&id, &g.Kind, &g.Principal, &g.Origin, &g.Level, &g.ExpiresAt, &g.CreatedBy, &g.CreatedAt); err != nil {
			return nil, 0, false, err
		}
		if g.Kind == folderMark {
			lists = true
			continue
		}
		by[id], n = append(by[id], g), n+1
	}
	return by, n, lists, rows.Err()
}
