package store

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5"
)

// afterFirst runs change once, when the first statement a pool sends has been answered.
type afterFirst struct{ change func() }

func (a *afterFirst) TraceQueryStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryStartData) context.Context {
	return ctx
}

func (a *afterFirst) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {
	if f := a.change; f != nil {
		a.change = nil
		f()
	}
}

// The teams of one dashboard are the ids read with its row, named after it: a team removed in between is not in the
// answer, and one given in between is not added.
func TestPostgres_TheTeamsOfAnOpenAreThoseReadWithTheRow(t *testing.T) {
	ctx := context.Background()
	for name, read := range map[string]func(PG, string) ([]TeamRef, error){
		"open": func(s PG, id string) ([]TeamRef, error) { d, err := s.Get(ctx, id); return d.Teams, err },
		"head": func(s PG, id string) ([]TeamRef, error) { d, err := s.Head(ctx, id); return d.Teams, err },
	} {
		t.Run(name, func(t *testing.T) {
			base := PG{Pool: freshMigratedDatabase(t)}
			exec := func(sql string, args ...any) {
				t.Helper()
				if _, err := base.Pool.Exec(ctx, sql, args...); err != nil {
					t.Fatal(err)
				}
			}
			exec(`INSERT INTO organizations (type, name) VALUES ('team', 'b-stays'), ('team', 'a-goes'), ('team', 'c-comes')`)
			id := create(t, base, testDoc("d", ""), "u1", Private).Doc.Metadata.ID
			exec(`UPDATE dash_dashboards SET visibility = 'team' WHERE id = $1`, id)
			give := `INSERT INTO dash_dashboard_teams (dashboard_id, team_id) SELECT $1, id FROM organizations WHERE name = $2`
			exec(give, id, "b-stays")
			exec(give, id, "a-goes")
			tracer := &afterFirst{}
			s := onePool(t, base.Pool, tracer)
			named := func(want ...string) {
				t.Helper()
				teams, err := read(s, id)
				if err != nil || len(teams) != len(want) {
					t.Fatalf("teams = %+v %v, want %v", teams, err, want)
				}
				for i, team := range teams {
					if team.Name != want[i] || team.Source != "manual" {
						t.Errorf("teams = %+v, want %v", teams, want)
					}
				}
			}
			named("a-goes", "b-stays")
			tracer.change = func() {
				exec(`DELETE FROM organizations WHERE name = 'a-goes'`)
				exec(give, id, "c-comes")
			}
			named("b-stays")
			named("b-stays", "c-comes")
		})
	}
}
