package api

import (
	"context"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// lineRows counts the rows that statements reading dash_folder_grants return.
type lineRows struct{ n atomic.Int64 }

type lineQuery struct{}

func (l *lineRows) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	return context.WithValue(ctx, lineQuery{}, strings.Contains(d.SQL, "dash_folder_grants"))
}

func (l *lineRows) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryEndData) {
	if of, _ := ctx.Value(lineQuery{}).(bool); of {
		l.n.Add(d.CommandTag.RowsAffected())
	}
}

// A request reads of the folder lists only the lines that can decide its answer: everyone's, the caller's and their
// teams'. The lines that name others are not sent, however many the lists hold.
func TestPostgres_ARequestReadsOnlyTheFolderLinesThatNameTheCaller(t *testing.T) {
	base := freshMigratedDatabase(t)
	read := &lineRows{}
	cfg := base.Config().Copy()
	cfg.ConnConfig.Tracer = read
	pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	hs := foldersOn(t, pool, store.LevelEdit)
	const folders = 20
	for range folders {
		id := uuid.NewString()
		execSQL(t, pool, `INSERT INTO dash_folders (id, path, created_by) VALUES ($1, $2, 'u-admin')`, id, "other-"+id)
		execSQL(t, pool, `INSERT INTO dash_folder_grants (folder_id, kind, principal, level, created_by)
			SELECT $1, CASE WHEN g % 2 = 0 THEN 'user' ELSE 'team' END, (100000 + g)::text, 'edit', 'u-admin' FROM generate_series(1, 40) g`, id)
	}
	member := auth.TokenPayload{UserID: noTeam.UserID, Email: noTeam.Email, Perms: writer.Perms}
	read.n.Store(0)
	if rec := hs.do(member, http.MethodGet, "/folders", nil); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"team-a"`) {
		t.Fatalf("folders = %d %s", rec.Code, rec.Body.String())
	}
	// one line of team-a names the caller's team; none of the others names them
	if n := read.n.Load(); n != 1 {
		t.Fatalf("the request read %d lines of folder lists, want 1", n)
	}
}

// What the short read gives a person is what the whole lists give them: whether a list narrows, its level for them,
// whether they change its lines, and which list holds for a folder. Own lines, a team's by name and by login group,
// everyone's, nested lists, a list that names them nowhere and a person with no team.
func TestPostgres_FolderRulesAnswerAsTheWholeListsDo(t *testing.T) {
	pool := freshMigratedDatabase(t)
	execSQL(t, pool, `INSERT INTO organizations (name, type) VALUES ('sre', 'team'), ('grp', 'oidc_team'), ('other', 'team')`)
	team := func(name string) string {
		var id string
		if err := pool.QueryRow(t.Context(), `SELECT id::text FROM organizations WHERE name = $1`, name).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	execSQL(t, pool, `INSERT INTO auth_users (id, name, email, password_hash, team) VALUES ('u-in', 'In', 'in@example.com', 'x', 'sre'), ('u-out', 'Out', 'out@example.com', 'x', NULL)`)
	execSQL(t, pool, `INSERT INTO auth_user_teams (user_id, team_id, source) VALUES ('u-in', $1::int, 'oidc')`, team("grp"))
	sre, grp, other := team("sre"), team("grp"), team("other")
	lines := map[string][][3]string{
		"a":            {{"everyone", "", "view"}, {"team", sre, "edit"}, {"user", "u-out", "manage"}},
		"a/b":          {{"user", "u-in", "view"}, {"team", other, "manage"}},
		"a/b/c":        {{"everyone", "", "edit"}, {"team", grp, "manage"}},
		"by-group":     {{"team", grp, "view"}, {"user", "u-else", "edit"}},
		"others-alone": {{"team", other, "edit"}, {"user", "u-else", "manage"}},
		"no-lines":     {},
	}
	for path, of := range lines {
		id := uuid.NewString()
		execSQL(t, pool, `INSERT INTO dash_folders (id, path, created_by) VALUES ($1, $2, 'u-admin')`, id, path)
		for _, l := range of {
			execSQL(t, pool, `INSERT INTO dash_folder_grants (folder_id, kind, principal, level, created_by) VALUES ($1, $2, $3, $4, 'u-admin')`, id, l[0], l[1], l[2])
		}
	}
	for _, sync := range []bool{true, false} {
		pg := store.PG{Pool: pool, TeamSync: sync}
		a := &API{Teams: pg}
		whole, err := pg.Folders(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		for _, user := range []string{"u-in", "u-out", "u-else", "u-nobody", ""} {
			p := auth.TokenPayload{UserID: user}
			short, err := pg.FolderRules(t.Context(), user)
			if err != nil || len(short) != len(whole) {
				t.Fatalf("sync %v %q: %d lists, %v; want %d", sync, user, len(short), err, len(whole))
			}
			for i, w := range whole {
				s := short[i]
				if s.ID != w.ID || s.Path != w.Path || s.Narrowed() != w.Narrowed() ||
					a.listLevel(t.Context(), p, &s) != a.listLevel(t.Context(), p, &w) || a.listManage(t.Context(), p, s) != a.listManage(t.Context(), p, w) {
					t.Fatalf("sync %v %q %s: short %+v, whole %+v", sync, user, w.Path, s.Grants, w.Grants)
				}
				for _, g := range s.Grants {
					if g.Kind == store.GrantUser && g.Principal != user {
						t.Fatalf("sync %v %q %s: another person's line %+v", sync, user, w.Path, g)
					}
				}
			}
		}
	}
}
