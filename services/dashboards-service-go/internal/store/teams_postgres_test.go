package store

import (
	"context"
	"errors"
	"slices"
	"testing"
)

// teamIDOf is the organizations.id of the team (or oidc_team) called name.
func teamIDOf(t *testing.T, s PG, name string) int {
	t.Helper()
	var id int
	if err := s.Pool.QueryRow(context.Background(), `SELECT id FROM organizations WHERE name = $1`, name).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func teamNames(teams []TeamRef) []string {
	out := []string{}
	for _, t := range teams {
		out = append(out, t.Name)
	}
	return out
}

// Team sharing on PostgreSQL (migration 00052): the list's team clause reads the viewer's teams in its query, a row's
// teams come with Get, Head, List and the held row, and SetTeams replaces them.
func TestPostgres_TeamSharing(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	for _, q := range []string{
		`INSERT INTO organizations (type, name) VALUES ('team', 'infra'), ('team', 'data')`,
		`INSERT INTO auth_users (id, name, email, team, password_hash) VALUES ('m1', 'm1', 'm1@x', 'infra', ''), ('m2', 'm2', 'm2@x', 'data', ''), ('m3', 'm3', 'm3@x', NULL, '')`,
	} {
		if _, err := s.Pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	infra, data := teamIDOf(t, s, "infra"), teamIDOf(t, s, "data")
	team := create(t, s, testDoc("team1", "a"), "owner", Private)
	id := team.Doc.Metadata.ID
	d, err := s.Create(ctx, Dashboard{Doc: testDoc("team2", "b"), Owner: "owner", Visibility: Team, Teams: []TeamRef{{ID: infra}, {ID: infra}}}, "m", keepAll)
	if err != nil || !slices.Equal(teamNames(d.Teams), []string{"infra"}) {
		t.Fatalf("create as team: %+v %v", d, err)
	}
	tid := d.Doc.Metadata.ID
	if got, _ := s.Get(ctx, tid); !slices.Equal(teamNames(got.Teams), []string{"infra"}) {
		t.Fatalf("Get teams = %v", got.Teams)
	}
	if h, _ := s.Head(ctx, tid); !slices.Equal(teamNames(h.Teams), []string{"infra"}) {
		t.Fatalf("Head teams = %v", h.Teams)
	}
	ids := func(viewer string, byTeam bool) []string {
		rows, _, err := s.List(ctx, ListQuery{Viewer: viewer, Clusters: Clusters{Every: true}, Limit: 50, ByTeam: byTeam})
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, r := range rows {
			out = append(out, r.ID)
		}
		return out
	}
	for _, c := range []struct {
		viewer string
		byTeam bool
		want   int
	}{{"m1", true, 1}, {"m1", false, 0}, {"m2", true, 0}, {"m3", true, 0}, {"owner", false, 2}, {"nobody", true, 0}} {
		if got := ids(c.viewer, c.byTeam); len(got) != c.want {
			t.Errorf("%s byTeam=%v lists %v, want %d", c.viewer, c.byTeam, got, c.want)
		}
	}
	rows, _, _ := s.List(ctx, ListQuery{Viewer: "owner", Clusters: Clusters{Every: true}, Limit: 50})
	for _, r := range rows {
		if r.ID == tid && !slices.Equal(teamNames(r.Teams), []string{"infra"}) {
			t.Errorf("list row teams = %v", r.Teams)
		}
	}
	if got, err := s.UserTeams(ctx, "m1"); err != nil || !slices.Equal(got, []int{infra}) {
		t.Fatalf("UserTeams m1 = %v %v", got, err)
	}
	for _, u := range []string{"m3", "ghost"} {
		if got, err := s.UserTeams(ctx, u); err != nil || len(got) != 0 {
			t.Fatalf("UserTeams %s = %v %v", u, got, err)
		}
	}
	if got, err := s.TeamChoices(ctx, "m1", "", 50); err != nil || !slices.Equal(teamNames(got), []string{"infra", "data"}) {
		t.Fatalf("TeamChoices = %v %v (the caller's own first)", got, err)
	}
	var held Held
	if _, err := s.Update(ctx, tid, 1, d.Doc, Team, "owner", "", keepAll, func(h Held) error { held = h; return nil }); err != nil {
		t.Fatal(err)
	}
	if held.Visibility != Team || !slices.Equal(teamNames(held.Teams), []string{"infra"}) {
		t.Fatalf("held = %+v", held)
	}
	if err := s.SetTeams(ctx, tid, []int{data}); err != nil {
		t.Fatal(err)
	}
	if got := ids("m1", true); len(got) != 0 {
		t.Errorf("m1 after the change lists %v", got)
	}
	if got := ids("m2", true); len(got) != 1 {
		t.Errorf("m2 after the change lists %v", got)
	}
	if err := s.SetTeams(ctx, id, []int{data}); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.Get(ctx, id); got.Teams != nil {
		t.Errorf("a private dashboard reads teams %v", got.Teams)
	}
	if err := s.SetTeams(ctx, "00000000-0000-4000-8000-0000000000ff", nil); !errors.Is(err, ErrNotFound) {
		t.Errorf("SetTeams of none = %v", err)
	}
	cur, err := s.Get(ctx, tid)
	if err != nil {
		t.Fatal(err)
	}
	saved, err := s.UpdateWithTeams(ctx, tid, cur.Doc.Metadata.Version, cur.Doc, Team, "owner", "", keepAll, nil, []int{infra, data})
	if err != nil || saved.Doc.Metadata.Version != cur.Doc.Metadata.Version+1 {
		t.Fatalf("UpdateWithTeams = %+v %v", saved, err)
	}
	if got, _ := s.Get(ctx, tid); !slices.Equal(teamNames(got.Teams), []string{"data", "infra"}) {
		t.Errorf("the save and its names are one: %v", got.Teams)
	}
	refused := errors.New("refused")
	if _, err := s.UpdateWithTeams(ctx, tid, saved.Doc.Metadata.Version, saved.Doc, Team, "owner", "", keepAll, func(Held) error { return refused }, []int{data}); !errors.Is(err, refused) {
		t.Fatalf("a refused save = %v", err)
	}
	if got, _ := s.Get(ctx, tid); !slices.Equal(teamNames(got.Teams), []string{"data", "infra"}) || got.Doc.Metadata.Version != saved.Doc.Metadata.Version {
		t.Errorf("a refused save changed the row: %v v%d", got.Teams, got.Doc.Metadata.Version)
	}
	if _, err := s.UpdateWithTeams(ctx, tid, saved.Doc.Metadata.Version, saved.Doc, Shared, "owner", "", keepAll, nil, []int{data}); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.Get(ctx, tid); len(got.Teams) != 0 {
		t.Errorf("leaving team through the save kept the names: %v", got.Teams)
	}
	if err := s.Delete(ctx, tid, nil); err != nil {
		t.Fatal(err)
	}
	if err := s.SetTeams(ctx, tid, []int{data}); !errors.Is(err, ErrNotFound) {
		t.Errorf("SetTeams of a deleted one = %v", err)
	}
	if _, err := s.Pool.Exec(ctx, `UPDATE dash_dashboards SET visibility = 'everyone'`); err == nil {
		t.Error("the visibility check took a fourth value")
	}
}

// syncSchema stands in for migration 00043 (auth-service's: organizations.external_id and auth_user_teams), which this
// branch does not carry: the module only reads them, so the test makes them as the design defines them.
func syncSchema(t *testing.T, s PG) {
	t.Helper()
	for _, q := range []string{
		`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS external_id TEXT`,
		`CREATE TABLE IF NOT EXISTS auth_user_teams (
			user_id VARCHAR NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
			team_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
			source VARCHAR NOT NULL DEFAULT 'oidc' CHECK (source IN ('oidc')),
			synced_at TIMESTAMP NOT NULL DEFAULT NOW(),
			PRIMARY KEY (user_id, team_id))`,
	} {
		if _, err := s.Pool.Exec(context.Background(), q); err != nil {
			t.Fatal(err)
		}
	}
}

// A person's teams are the Team of auth_users.team and, with the sync on, those of auth_user_teams; a dashboard is shared
// by team id, so a team deleted and made again under its name reads nothing the old one had.
func TestPostgres_TeamSharingWithSyncedTeams(t *testing.T) {
	ctx := context.Background()
	off := PG{Pool: freshMigratedDatabase(t)}
	on := PG{Pool: off.Pool, TeamSync: true}
	syncSchema(t, off)
	for _, q := range []string{
		`INSERT INTO organizations (type, name) VALUES ('team', 'infra'), ('oidc_team', 'platform'), ('oidc_team', 'infra')`,
		`INSERT INTO auth_users (id, name, email, team, password_hash) VALUES ('m1', 'm1', 'm1@x', 'infra', ''), ('m2', 'm2', 'm2@x', NULL, ''), ('m3', 'm3', 'm3@x', 'platform', '')`,
		`INSERT INTO auth_user_teams (user_id, team_id) SELECT 'm1', id FROM organizations WHERE type = 'oidc_team' AND name = 'platform'`,
		`INSERT INTO auth_user_teams (user_id, team_id) SELECT 'm2', id FROM organizations WHERE type = 'oidc_team'`,
	} {
		if _, err := off.Pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	var infraManual, platform int
	_ = off.Pool.QueryRow(ctx, `SELECT id FROM organizations WHERE type = 'team'`).Scan(&infraManual)
	_ = off.Pool.QueryRow(ctx, `SELECT id FROM organizations WHERE name = 'platform'`).Scan(&platform)
	d, err := on.Create(ctx, Dashboard{Doc: testDoc("sso", "a"), Owner: "owner", Visibility: Team, Teams: []TeamRef{{ID: platform}}}, "", keepAll)
	if err != nil || len(d.Teams) != 1 || d.Teams[0].Source != SourceOIDC || d.Teams[0].Name != "platform" {
		t.Fatalf("create = %+v %v", d.Teams, err)
	}
	lists := func(s PG, viewer string) int {
		rows, _, err := s.List(ctx, ListQuery{Viewer: viewer, Clusters: Clusters{Every: true}, Limit: 50, ByTeam: true})
		if err != nil {
			t.Fatal(err)
		}
		return len(rows)
	}
	for _, c := range []struct {
		who         string
		onWant, off int
	}{{"m1", 1, 0}, {"m2", 1, 0}, {"m3", 0, 0}, {"owner", 1, 1}} {
		if got := lists(on, c.who); got != c.onWant {
			t.Errorf("sync on: %s lists %d, want %d", c.who, got, c.onWant)
		}
		if got := lists(off, c.who); got != c.off {
			t.Errorf("sync off: %s lists %d, want %d", c.who, got, c.off)
		}
	}
	if got, _ := on.UserTeams(ctx, "m1"); len(got) != 2 {
		t.Errorf("m1 on = %v, want the manual team and the synced one", got)
	}
	if got, _ := off.UserTeams(ctx, "m1"); !slices.Equal(got, []int{infraManual}) {
		t.Errorf("m1 off = %v", got)
	}
	// auth_users.team naming a synced team's name counts for the manual team of that name alone.
	if got, _ := on.UserTeams(ctx, "m3"); len(got) != 0 {
		t.Errorf("m3 = %v: a hand-set team name matched a synced team", got)
	}
	choices := func(s PG) []string {
		got, err := s.TeamChoices(ctx, "m1", "", 50)
		if err != nil {
			t.Fatal(err)
		}
		return teamNames(got)
	}
	if got := choices(off); !slices.Equal(got, []string{"infra"}) {
		t.Errorf("choices off = %v", got)
	}
	if got := choices(on); len(got) != 3 {
		t.Errorf("choices on = %v", got)
	}
	if ok, _ := off.TeamsOffered(ctx, []int{platform, infraManual, 99999}); !slices.Equal(ok, []int{infraManual}) {
		t.Errorf("offered off = %v", ok)
	}
	if ok, _ := on.TeamsOffered(ctx, []int{platform, infraManual, 99999}); len(ok) != 2 {
		t.Errorf("offered on = %v", ok)
	}
	// A team deleted and made again under its name has a new id: the old share reaches no one, and the row's name is gone.
	if _, err := on.Pool.Exec(ctx, `DELETE FROM organizations WHERE id = $1`, platform); err != nil {
		t.Fatal(err)
	}
	if _, err := on.Pool.Exec(ctx, `INSERT INTO organizations (type, name) VALUES ('oidc_team', 'platform')`); err != nil {
		t.Fatal(err)
	}
	if got, _ := on.Get(ctx, d.Doc.Metadata.ID); len(got.Teams) != 0 {
		t.Errorf("a deleted team still named: %v", got.Teams)
	}
	if got := lists(on, "m1"); got != 0 {
		t.Errorf("m1 lists %d after the team was deleted and remade", got)
	}
}

// A person of 200 teams: the list of dashboards is one query whatever the count, and sees a dashboard shared with any
// one of them (and not with a team outside); the choices are searched, capped and the person's own come first.
func TestPostgres_TeamSharingForAPersonOf200Teams(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t), TeamSync: true}
	syncSchema(t, s)
	if _, err := s.Pool.Exec(ctx, `INSERT INTO auth_users (id, name, email, password_hash) VALUES ('big', 'big', 'big@x', '')`); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`INSERT INTO organizations (type, name, external_id) SELECT 'oidc_team', 'sso-' || lpad(g::text, 3, '0'), 'g' || g FROM generate_series(1, 300) g`,
		`INSERT INTO auth_user_teams (user_id, team_id) SELECT 'big', id FROM organizations WHERE type = 'oidc_team' AND name > 'sso-100'`,
	} {
		if _, err := s.Pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	if got, _ := s.UserTeams(ctx, "big"); len(got) != 200 {
		t.Fatalf("the person has %d teams, want 200", len(got))
	}
	in, out := teamIDOf(t, s, "sso-300"), teamIDOf(t, s, "sso-050")
	for name, team := range map[string]int{"in": in, "out": out} {
		if _, err := s.Create(ctx, Dashboard{Doc: testDoc(name, "a"), Owner: "owner", Visibility: Team, Teams: []TeamRef{{ID: team}}}, "", keepAll); err != nil {
			t.Fatal(err)
		}
	}
	rows, _, err := s.List(ctx, ListQuery{Viewer: "big", Clusters: Clusters{Every: true}, Limit: 50, ByTeam: true})
	if err != nil || len(rows) != 1 || rows[0].Name != "in" {
		t.Fatalf("list = %+v %v, want the dashboard of a team the person is in", rows, err)
	}
	got, err := s.TeamChoices(ctx, "big", "", 51)
	if err != nil || len(got) != 51 || got[0].Name != "sso-101" {
		t.Fatalf("choices = %d first %v %v, want 51 with the person's own first", len(got), got[:1], err)
	}
	if got, _ := s.TeamChoices(ctx, "big", "SSO-05", 51); len(got) != 10 {
		t.Errorf("search = %d, want sso-050..059", len(got))
	}
}
