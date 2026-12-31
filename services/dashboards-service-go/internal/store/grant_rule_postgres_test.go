package store

import (
	"context"
	"fmt"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// grantRuleWithExists is the rule of grantClause written the plain way, one probe of a row's grants each: the answer
// grantClause must give for every row, whoever asks.
func grantRuleWithExists(byTeam, sync bool, user, manage, level string) string {
	to := `(g.kind = 'user' AND g.principal = ` + user + `)`
	if byTeam {
		to += ` OR (g.kind = 'team' AND g.principal IN (SELECT mine.id::text FROM (` + viewerTeamIDs(sync, user) + `) mine))`
	}
	rows := `EXISTS (SELECT 1 FROM dash_dashboard_grants g WHERE g.dashboard_id = dash_dashboards.id
		AND (g.expires_at IS NULL OR g.expires_at > now()) AND (` + to + `)`
	if level != "" {
		rows += ` AND g.level = '` + level + `'`
	}
	return ` OR (` + rows + ` AND g.origin <> 'admin')) OR (` + rows + ` AND g.origin = 'admin') AND ` + manage + `)`
}

// The list's rule over every mix of person, team, grant, folder and administrator is the rule written with EXISTS, a
// list's rows name every grant that can name the viewer, and a grant taken back is gone from the next list.
func TestPostgres_ListsKeepTheRuleOfGrants(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t), TeamSync: true}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := s.Pool.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO organizations (type, name) VALUES ('team', 'infra'), ('team', 'data'), ('oidc_team', 'sso')`)
	exec(`INSERT INTO auth_users (id, name, email, team, password_hash) VALUES ('p1', 'P1', 'p1@x', 'infra', ''),
		('p2', 'P2', 'p2@x', 'data', ''), ('p3', 'P3', 'p3@x', NULL, ''), ('p4', 'P4', 'p4@x', NULL, '')`)
	exec(`INSERT INTO auth_user_teams (user_id, team_id, source) SELECT 'p3', id, 'oidc' FROM organizations WHERE type = 'oidc_team'`)
	var teams []string
	for _, name := range []string{"infra", "data"} {
		teams = append(teams, strconv.Itoa(teamIDOf(t, s, name)))
	}
	var sso string
	if err := s.Pool.QueryRow(ctx, `SELECT id::text FROM organizations WHERE type = 'oidc_team'`).Scan(&sso); err != nil {
		t.Fatal(err)
	}
	teams = append(teams, sso)

	people := []string{"p1", "p2", "p3", "p4", "nobody"}
	r := rand.New(rand.NewPCG(1, 2))
	pick := func(of ...string) string { return of[r.IntN(len(of))] }
	var ids []string
	for i := range 160 {
		id := create(t, s, testDoc(fmt.Sprintf("d%d", i), ""), pick(people[:4]...), Private).Doc.Metadata.ID
		ids = append(ids, id)
		exec(`UPDATE dash_dashboards SET visibility = $2, scope_cluster = $3, folder = $4, edit_access = $5 WHERE id = $1`, id,
			pick("private", "private", "shared", "team", dbFolder), pick("c1", "c2"), pick("", "open", "hidden"), pick("owner", "inherit"))
		exec(`INSERT INTO dash_dashboard_teams (dashboard_id, team_id) VALUES ($1, $2::int)`, id, pick(teams...))
		for range r.IntN(4) {
			kind, principal := "user", pick(people[:4]...)
			if r.IntN(2) == 0 {
				kind, principal = "team", pick(teams...)
			}
			exec(`INSERT INTO dash_dashboard_grants (dashboard_id, kind, principal, origin, level, expires_at, created_by)
				VALUES ($1, $2, $3, $4, $5, now() + $6::interval, 'p1') ON CONFLICT DO NOTHING`, id, kind, principal,
				pick("share", "transfer", "admin"), pick("view", "edit"), pick("1 hour", "-1 hour"))
		}
	}
	// a third of the live rows end never
	exec(`UPDATE dash_dashboard_grants SET expires_at = NULL WHERE expires_at > now() AND level = 'view'`)

	read := func(sql string, args ...any) []string {
		t.Helper()
		rows, err := s.Pool.Query(ctx, sql, args...)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		out := []string{}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				t.Fatal(err)
			}
			out = append(out, id)
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		return out
	}
	managers := []Clusters{{}, {Every: true}, {Only: []string{"c1"}}, {Every: true, Except: []string{"c1"}}}
	matched := 0
	for _, viewer := range people {
		for _, manage := range managers {
			m := manageArgs(ListQuery{Manage: manage})
			for _, byTeam := range []bool{false, true} {
				for _, sync := range []bool{false, true} {
					for _, level := range []string{"", LevelEdit} {
						of := func(clause func(bool, bool, string, string, string) string) []string {
							// the teams are unused without byTeam, the user argument is not
							return read(`SELECT id::text FROM dash_dashboards WHERE false`+clause(byTeam, sync, "$1", manageSQL(2), level)+
								` ORDER BY id`, append([]any{viewer}, m...)...)
						}
						got, want := of(grantClause), of(grantRuleWithExists)
						matched += len(want)
						if !slices.Equal(got, want) {
							t.Fatalf("%s manage %+v byTeam %v sync %v level %q: %d rows, want %d", viewer, manage, byTeam, sync, level,
								len(got), len(want))
						}
					}
				}
			}
			for _, folders := range [][2][]string{{nil, nil}, {{"hidden"}, {"open"}}} {
				q := ListQuery{Viewer: viewer, Clusters: Clusters{Every: true}, Manage: manage, ByTeam: true, Limit: 500,
					FolderHidden: folders[0], FolderOpen: folders[1]}
				rows, _, err := s.List(ctx, q)
				if err != nil {
					t.Fatal(err)
				}
				rule := strings.Replace(listFilter(true, true), grantClause(true, true, "$1", manageSQL(15), ""),
					grantRuleWithExists(true, true, "$1", manageSQL(15), ""), 1)
				args := []any{viewer, true, []string{}, []string{}, []string{}, []string{}, []string{}, []string{}, false,
					"", "", "", "", false}
				args = append(append(args, m...), textArray(q.FolderHidden), textArray(q.FolderOpen))
				// $9 to $12 are the page's, which this read of the whole rule names only to type them
				want := read(`SELECT id::text FROM dash_dashboards WHERE `+rule+
					` AND concat($9::bool, $10::text, $11::text, $12::text) IS NOT NULL ORDER BY updated_at DESC, id`, args...)
				var got []string
				for _, row := range rows {
					got = append(got, row.ID)
					all, err := grantsOf(ctx, s.Pool, row.ID)
					if err != nil {
						t.Fatal(err)
					}
					all = slices.DeleteFunc(all, func(g Grant) bool { return g.Kind == GrantUser && g.Principal != viewer })
					same := func(a, b Grant) bool {
						return a.Kind == b.Kind && a.Principal == b.Principal && a.Origin == b.Origin && a.Level == b.Level
					}
					if !slices.EqualFunc(row.Grants, all, same) {
						t.Fatalf("%s reads grants %+v of a row, want %+v", viewer, row.Grants, all)
					}
				}
				if !slices.Equal(got, want) {
					t.Fatalf("%s manage %+v folders %v lists %d rows, want %d", viewer, manage, folders, len(got), len(want))
				}
			}
		}
	}
	if matched == 0 {
		t.Fatal("no grant gave anyone anything")
	}

	// given, listed, taken back, not listed: on a connection that has listed before
	id := ids[0]
	exec(`UPDATE dash_dashboards SET visibility = 'private', owner_user_id = 'p1' WHERE id = $1`, id)
	lists := func() bool {
		t.Helper()
		rows, _, err := s.List(ctx, ListQuery{Viewer: "nobody", Clusters: Clusters{Every: true}, ByTeam: true, Limit: 500})
		if err != nil {
			t.Fatal(err)
		}
		return slices.ContainsFunc(rows, func(row Summary) bool { return row.ID == id })
	}
	for range 10 {
		if lists() {
			t.Fatal("listed before it is given")
		}
		exec(`INSERT INTO dash_dashboard_grants (dashboard_id, kind, principal, origin, level, created_by)
			VALUES ($1, 'user', 'nobody', 'share', 'view', 'p1')`, id)
		if !lists() {
			t.Fatal("not listed once given")
		}
		exec(`DELETE FROM dash_dashboard_grants WHERE dashboard_id = $1 AND principal = 'nobody'`, id)
	}
}
