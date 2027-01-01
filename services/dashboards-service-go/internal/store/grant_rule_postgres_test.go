package store

import (
	"cmp"
	"context"
	"fmt"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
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

	// a person whose id is a team's number: only the kind of a row tells them apart
	namesake := teams[1]
	exec(`INSERT INTO auth_users (id, name, email, team, password_hash) VALUES ($1, 'Namesake', 'n@x', NULL, '')`, namesake)
	people := []string{"p1", "p2", "p3", "p4", namesake, "nobody"}
	named := people[:5]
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
			kind, principal := "user", pick(named...)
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
	// rows changed at one time, for pages that end between them; and what each viewer starred
	exec(`UPDATE dash_dashboards SET updated_at = '2026-06-01' WHERE right(id::text, 1) < '8'`)
	for i, viewer := range people {
		for j := i; j < len(ids); j += 7 {
			exec(`INSERT INTO dash_stars (user_id, dashboard_id) VALUES ($1, $2)`, viewer, ids[j])
		}
	}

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
		of, err := s.UserTeams(ctx, viewer)
		if err != nil {
			t.Fatal(err)
		}
		var mine []string
		for _, id := range of {
			mine = append(mine, strconv.Itoa(id))
		}
		for _, manage := range managers {
			m := []any{manage.Every, textArray(manage.Except), textArray(manage.Only)}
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
				var args, again sqlArgs
				rule := listFilter(q, true, &args)
				again.add(viewer)
				held := clustersSQL(manage, &again)
				if !strings.Contains(rule, grantClause(true, true, "$1::text", held, "")) {
					t.Fatalf("the list's rule holds no grantClause: %s", rule)
				}
				rule = strings.Replace(rule, grantClause(true, true, "$1::text", held, ""), grantRuleWithExists(true, true, "$1::text", held, ""), 1)
				want := read(`SELECT id::text FROM dash_dashboards WHERE `+rule+` ORDER BY updated_at DESC, id`, args...)
				listed := func(rows []Summary) (got []string) {
					t.Helper()
					for _, row := range rows {
						got = append(got, row.ID)
						all, err := grantsOf(ctx, s.Pool, row.ID)
						if err != nil {
							t.Fatal(err)
						}
						all = slices.DeleteFunc(all, func(g Grant) bool {
							return g.Kind == GrantUser && g.Principal != viewer || g.Kind == GrantTeam && !slices.Contains(mine, g.Principal)
						})
						same := func(a, b Grant) bool {
							return a.Kind == b.Kind && a.Principal == b.Principal && a.Origin == b.Origin && a.Level == b.Level
						}
						if !slices.EqualFunc(row.Grants, all, same) {
							t.Fatalf("%s reads grants %+v of a row, want %+v", viewer, row.Grants, all)
						}
					}
					return got
				}
				// the same rows, the starred ones first
				starred := read(`SELECT dashboard_id::text FROM dash_stars WHERE user_id = $1`, viewer)
				first := slices.Clone(want)
				slices.SortStableFunc(first, func(a, b string) int {
					return cmp.Compare(btoi(slices.Contains(starred, b)), btoi(slices.Contains(starred, a)))
				})
				for _, stars := range []bool{false, true} {
					order := want
					if stars {
						order = first
					}
					q.StarsFirst, q.Limit, q.After = stars, 500, ""
					all, _, err := s.List(ctx, q)
					if err != nil {
						t.Fatal(err)
					}
					if got := listed(all); !slices.Equal(got, order) {
						t.Fatalf("%s manage %+v folders %v stars %v lists %d rows, want %d", viewer, manage, folders, stars, len(got), len(order))
					}
					// page by page to the end: the same rows, each once
					limits := []int{3, 7}
					if viewer == "p1" {
						limits = append(limits, 1)
					}
					for _, limit := range limits {
						var got []string
						q.Limit, q.After = limit, ""
						for {
							page, next, err := s.List(ctx, q)
							if err != nil {
								t.Fatal(err)
							}
							got = append(got, listed(page)...)
							if next == "" || len(got) > len(order) {
								break
							}
							q.After = next
						}
						if !slices.Equal(got, order) {
							t.Fatalf("%s manage %+v folders %v stars %v pages of %d list %d rows, want %d", viewer, manage, folders, stars, limit, len(got), len(order))
						}
					}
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

func btoi(b bool) int {
	if b {
		return 1
	}
	return 0
}

// clustersSQL keeps the rows Clusters.Has keeps, in each of its forms.
func TestPostgres_ClustersInSQLAreThoseHasHolds(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	for _, c := range []Clusters{{Every: true}, {Every: true, Except: []string{"b"}}, {Only: []string{"b"}}, {Only: []string{"a", "c"}}, {}} {
		var a sqlArgs
		rows, err := s.Pool.Query(ctx, `SELECT scope_cluster FROM (VALUES ('a'), ('b'), ('c')) v(scope_cluster) WHERE `+clustersSQL(c, &a)+` ORDER BY 1`, a...)
		if err != nil {
			t.Fatal(err)
		}
		got, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			t.Fatal(err)
		}
		want := slices.DeleteFunc([]string{"a", "b", "c"}, func(name string) bool { return !c.Has(name) })
		if !slices.Equal(got, want) {
			t.Errorf("%+v keeps %v, want %v", c, got, want)
		}
	}
}

// A list asked as one of an installation with no folder list answers List's rows while there is none, and no row once
// there is one.
func TestPostgres_AListWithoutFoldersAnswersNoRowOnceAFolderHasAList(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	create(t, s, testDoc("web", "team/a"), "u1", Shared)
	q := ListQuery{Viewer: "u2", Clusters: Clusters{Every: true}, Limit: 10}
	rows, _, free, err := s.ListWithoutFolders(ctx, q)
	if err != nil || !free || len(rows) != 1 {
		t.Fatalf("with no folder list = %d rows %v", len(rows), err)
	}
	if _, err := s.Pool.Exec(ctx, `INSERT INTO dash_folders (id, path, created_by) VALUES (gen_random_uuid(), 'other', 'u1')`); err != nil {
		t.Fatal(err)
	}
	if rows, _, free, err = s.ListWithoutFolders(ctx, q); err != nil || free || len(rows) != 0 {
		t.Fatalf("with a folder list = %d rows %v", len(rows), err)
	}
	if rows, _, err = s.List(ctx, q); err != nil || len(rows) != 1 {
		t.Fatalf("List = %d rows %v", len(rows), err)
	}
}
