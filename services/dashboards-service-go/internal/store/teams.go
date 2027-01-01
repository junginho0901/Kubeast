package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// Team sharing (migration 00052): a dashboard of visibility team is read by its owner and by the people who are in one of
// the teams it names in dash_dashboard_teams, by organizations.id. A person's teams are the Team of auth_users.team (an
// organization of type 'team', by its name) and, with the login-group sync on (PG.TeamSync), the teams of auth_user_teams
// of source 'oidc' (organizations of type 'oidc_team'). The module reads those core tables and writes none of them.

// Limits of the teams a dashboard is shared with.
const MaxTeamsPerDashboard = 20

// Where a team comes from, as the API names it.
const (
	SourceManual = "manual"
	SourceOIDC   = "oidc"
)

// TeamRef is a team of the core: its organizations.id, its name and where it comes from (SourceManual: made in Admin;
// SourceOIDC: made from the groups of a sign-in). A write names a team by ID alone.
type TeamRef struct {
	ID     int    `json:"id"`
	Name   string `json:"name"`
	Source string `json:"source"`
}

// TeamIDs is the IDs of teams.
func TeamIDs(teams []TeamRef) []int {
	out := make([]int, 0, len(teams))
	for _, t := range teams {
		out = append(out, t.ID)
	}
	return out
}

// TeamStore is what team sharing reads and writes besides the dashboard's own row. A nil one in the API serves none:
// a dashboard of visibility team is refused on the way in and read as its owner's alone.
type TeamStore interface {
	// UserTeams is the IDs of the teams of person userID: none for a person with none or one that is not there.
	UserTeams(ctx context.Context, userID string) ([]int, error)
	// TeamChoices is up to limit of the teams that can be shared with whose name holds search (any for ""), the teams of
	// userID first, then in name order: none on an installation with no Teams. The teams of the login-group sync are in
	// it only with the sync on.
	TeamChoices(ctx context.Context, userID, search string, limit int) ([]TeamRef, error)
	// TeamsOffered is those of ids that can be shared with (the same teams as TeamChoices, without its limit).
	TeamsOffered(ctx context.Context, ids []int) ([]int, error)
	// SetTeams makes teams the IDs dashboard id is shared with (none clears them), ErrNotFound for a dashboard not
	// there. The caller has decided who may change them.
	SetTeams(ctx context.Context, id string, teams []int) error
}

// TeamsUpdater is a Store that saves a dashboard and its teams in one transaction (Update, then the teams, with
// nothing between): the API writes through it whenever the teams change with the save.
type TeamsUpdater interface {
	UpdateWithTeams(ctx context.Context, id string, asked int, doc model.Dashboard, visibility, author, message string, keep Retention, check Check, teams []int) (Dashboard, error)
}

var _ TeamStore = PG{}
var _ TeamsUpdater = PG{}

type queryer interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

// viewerTeamIDs is the SQL of the IDs of the teams of the person that argument user names: the Team of auth_users.team
// and, with sync, those of auth_user_teams.
func viewerTeamIDs(sync bool, user string) string {
	q := `SELECT o.id FROM auth_users u JOIN organizations o ON o.type = 'team' AND o.name = u.team WHERE u.id = ` + user
	if sync {
		q += ` UNION SELECT ut.team_id FROM auth_user_teams ut JOIN organizations o ON o.id = ut.team_id AND o.type = 'oidc_team'
			WHERE ut.source = 'oidc' AND ut.user_id = ` + user
	}
	return q
}

// teamClause is the part of a list's visibility rule that adds the team dashboards of the viewer's teams; user is the
// argument that names the viewer and the teams are read in the same query, so a list asks the database once.
func teamClause(on, sync bool, user string) string {
	if !on {
		return ""
	}
	return ` OR (visibility = 'team' AND EXISTS (SELECT 1 FROM dash_dashboard_teams t WHERE t.dashboard_id = dash_dashboards.id
		AND t.team_id IN (` + viewerTeamIDs(sync, user) + `)))`
}

func sourceOf(orgType string) string {
	if orgType == "oidc_team" {
		return SourceOIDC
	}
	return SourceManual
}

// teamsOf is the teams dashboard id is shared with, in name order. A team that is no longer there is not in it.
func teamsOf(ctx context.Context, q queryer, id string) ([]TeamRef, error) {
	rows, err := q.Query(ctx, `SELECT o.id, o.name, o.type FROM dash_dashboard_teams t JOIN organizations o ON o.id = t.team_id
		WHERE t.dashboard_id = $1 ORDER BY o.name, o.id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TeamRef{}
	for rows.Next() {
		var t TeamRef
		var typ string
		if err := rows.Scan(&t.ID, &t.Name, &typ); err != nil {
			return nil, err
		}
		t.Source = sourceOf(typ)
		out = append(out, t)
	}
	return out, rows.Err()
}

// teamsColumn reads the teams of a row of the table (or alias) named, with the row itself: NULL for a row not of
// visibility team, [] for a team one no team of which is left.
func teamsColumn(table string) string {
	return `CASE WHEN ` + table + `.visibility = 'team' THEN array_to_json(ARRAY(SELECT json_build_object('id', o.id, 'name', o.name, 'type', o.type)
		FROM dash_dashboard_teams dt JOIN organizations o ON o.id = dt.team_id WHERE dt.dashboard_id = ` + table + `.id ORDER BY o.name, o.id)) END`
}

// teamIDsColumn is teamsColumn with the ids alone, which are what the rules ask: a join is planned at every read, of a
// dashboard of no team too. nameTeams reads the names.
func teamIDsColumn(table string) string {
	return `CASE WHEN ` + table + `.visibility = 'team' THEN array_to_json(ARRAY(SELECT json_build_object('id', dt.team_id)
		FROM dash_dashboard_teams dt WHERE dt.dashboard_id = ` + table + `.id)) END`
}

// nameTeams is teams, whose ids were read with their dashboard, with their names, in name order: one that is no longer
// there is not in it, and none is added.
func nameTeams(ctx context.Context, q queryer, teams []TeamRef) ([]TeamRef, error) {
	if len(teams) == 0 {
		return teams, nil
	}
	ids := make([]int, len(teams))
	for i, t := range teams {
		ids[i] = t.ID
	}
	rows, err := q.Query(ctx, `SELECT id, name, type FROM organizations WHERE id = ANY($1) ORDER BY name, id`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TeamRef{}
	for rows.Next() {
		var t TeamRef
		var kind string
		if err := rows.Scan(&t.ID, &t.Name, &kind); err != nil {
			return nil, err
		}
		t.Source = sourceOf(kind)
		out = append(out, t)
	}
	return out, rows.Err()
}

// teamsRead is what teamsColumn read: nil for NULL, else the teams, never nil.
func teamsRead(raw []byte) ([]TeamRef, error) {
	if raw == nil {
		return nil, nil
	}
	var found []struct {
		ID   int    `json:"id"`
		Name string `json:"name"`
		Type string `json:"type"`
	}
	if err := json.Unmarshal(raw, &found); err != nil {
		return nil, fmt.Errorf("teams of a dashboard: %w", err)
	}
	out := make([]TeamRef, 0, len(found))
	for _, t := range found {
		out = append(out, TeamRef{ID: t.ID, Name: t.Name, Source: sourceOf(t.Type)})
	}
	return out, nil
}

func (s PG) UserTeams(ctx context.Context, userID string) ([]int, error) {
	rows, err := s.Pool.Query(ctx, viewerTeamIDs(s.TeamSync, "$1")+` ORDER BY 1`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []int{}
	for rows.Next() {
		var id int
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

func (s PG) TeamChoices(ctx context.Context, userID, search string, limit int) ([]TeamRef, error) {
	rows, err := s.Pool.Query(ctx, `SELECT id, name, type FROM organizations
		WHERE (type = 'team' OR ($1 AND type = 'oidc_team')) AND ($2 = '' OR strpos(lower(name), lower($2)) > 0)
		ORDER BY (id IN (`+viewerTeamIDs(s.TeamSync, "$3")+`)) DESC, name, id LIMIT $4`, s.TeamSync, search, userID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TeamRef{}
	for rows.Next() {
		var t TeamRef
		var typ string
		if err := rows.Scan(&t.ID, &t.Name, &typ); err != nil {
			return nil, err
		}
		t.Source = sourceOf(typ)
		out = append(out, t)
	}
	return out, rows.Err()
}

func (s PG) TeamsOffered(ctx context.Context, ids []int) ([]int, error) {
	ids32 := make([]int32, 0, len(ids))
	for _, id := range ids {
		if id > 0 && id < 1<<31 {
			ids32 = append(ids32, int32(id))
		}
	}
	rows, err := s.Pool.Query(ctx, `SELECT id FROM organizations WHERE id = ANY($1::int[]) AND (type = 'team' OR ($2 AND type = 'oidc_team'))`, ids32, s.TeamSync)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []int{}
	for rows.Next() {
		var id int
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

type execer interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

// writeTeams replaces the teams of dashboard id.
func writeTeams(ctx context.Context, tx execer, id string, teams []int) error {
	if _, err := tx.Exec(ctx, `DELETE FROM dash_dashboard_teams WHERE dashboard_id = $1`, id); err != nil {
		return err
	}
	for _, t := range slices.Compact(slices.Sorted(slices.Values(teams))) {
		if _, err := tx.Exec(ctx, `INSERT INTO dash_dashboard_teams (dashboard_id, team_id) VALUES ($1, $2)`, id, t); err != nil {
			return err
		}
	}
	return nil
}

func (s PG) SetTeams(ctx context.Context, id string, teams []int) error {
	if !validID(id) {
		return ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var one int
	err = tx.QueryRow(ctx, `SELECT 1 FROM dash_dashboards WHERE id = $1 AND deleted_at IS NULL AND (expires_at IS NULL OR expires_at > now()) FOR UPDATE`, id).Scan(&one)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if err := writeTeams(ctx, tx, id, teams); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
