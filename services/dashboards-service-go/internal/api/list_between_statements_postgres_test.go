package api

import (
	"cmp"
	"context"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// between makes change once, inside the next statement that reads dashboards: that statement still sees what was there
// when it began, the statements after it see the change. It is how access taken back between a list's statement and
// the read of the viewer's grants looks to the second.
func between(t *testing.T, pool *pgxpool.Pool, change string) {
	t.Helper()
	execSQL(t, pool, `CREATE TABLE between_once (armed boolean NOT NULL)`)
	execSQL(t, pool, `INSERT INTO between_once VALUES (true)`)
	execSQL(t, pool, `CREATE FUNCTION between_change() RETURNS boolean LANGUAGE plpgsql VOLATILE AS $$
		BEGIN
			UPDATE between_once SET armed = false WHERE armed;
			IF FOUND THEN `+change+`; END IF;
			RETURN true;
		END $$`)
	execSQL(t, pool, `ALTER TABLE dash_dashboards RENAME TO dash_dashboards_stored`)
	execSQL(t, pool, `CREATE VIEW dash_dashboards AS SELECT * FROM dash_dashboards_stored WHERE between_change()`)
}

// Access taken back between the list's statement and the read of the viewer's grants leaves the dashboard out of that
// answer. A folder list made then holds from the next request: the answer in flight is of when its statement began.
func TestPostgres_AccessTakenBackBetweenTheStatementsOfAListIsNotShown(t *testing.T) {
	const viewer = "u-between"
	for name, c := range map[string]struct {
		kind, change string
		inFlight     bool
		every        bool   // sees every cluster
		path         string // a search: the list is planned for its arguments
	}{
		"a grant to the person":                              {kind: "user", change: `DELETE FROM dash_dashboard_grants`},
		"a grant to their team":                              {kind: "team", change: `DELETE FROM dash_dashboard_grants`},
		"their leaving a team":                               {kind: "team", change: `UPDATE auth_users SET team = NULL`},
		"a grant to the person of a viewer of every cluster": {kind: "user", change: `DELETE FROM dash_dashboard_grants`, every: true},
		"a grant to the person, the list searched by title":  {kind: "user", change: `DELETE FROM dash_dashboard_grants`, path: "/?q=between"},
		"a folder list made":                                 {change: `INSERT INTO dash_folders (id, path, created_by) VALUES (gen_random_uuid(), 'f', 'x'); INSERT INTO dash_folder_grants (folder_id, kind, principal, level, created_by) SELECT id, 'user', 'x', 'edit', 'x' FROM dash_folders`, inFlight: true},
	} {
		t.Run(name, func(t *testing.T) {
			pool := freshMigratedDatabase(t)
			execSQL(t, pool, `INSERT INTO organizations (name, type) VALUES ('sre', 'team')`)
			execSQL(t, pool, `INSERT INTO auth_users (id, name, email, password_hash, team) VALUES ($1, 'B', 'b@example.com', 'x', 'sre')`, viewer)
			var team int
			if err := pool.QueryRow(t.Context(), `SELECT id FROM organizations WHERE name = 'sre'`).Scan(&team); err != nil {
				t.Fatal(err)
			}
			visibility := "private"
			if c.kind == "" {
				visibility = "shared"
			}
			execSQL(t, pool, `INSERT INTO dash_dashboards (id, slug, title, search_title, folder, scope_cluster, owner_user_id, visibility, api_version, spec)
				VALUES (gen_random_uuid(), 'd', 'between', 'between', 'f', 'c1', 'u-owner', $1, 'dashboards.kubeast.io/v1', '{}')`, visibility)
			if c.kind != "" {
				principal := map[string]string{"user": viewer, "team": strconv.Itoa(team)}[c.kind]
				execSQL(t, pool, `INSERT INTO dash_dashboard_grants (dashboard_id, kind, principal, origin, level, created_by)
					SELECT id, $1, $2, 'share', 'view', 'u-owner' FROM dash_dashboards`, c.kind, principal)
			}
			hs := provisionedHarness(pool, t)
			hs.api.Folders = store.PG{Pool: pool}
			p := auth.TokenPayload{UserID: viewer, Email: "b@example.com", Perms: reader.Perms}
			if c.every {
				p.Perms = auth.PermissionMatrix{"*": {"resource.*.read"}}
			}
			shown := func() bool {
				t.Helper()
				rec := hs.do(p, http.MethodGet, cmp.Or(c.path, "/"), nil)
				if rec.Code != http.StatusOK {
					t.Fatalf("list = %d %s", rec.Code, rec.Body.String())
				}
				return strings.Contains(rec.Body.String(), `"between"`)
			}
			var id string
			if err := pool.QueryRow(t.Context(), `SELECT id::text FROM dash_dashboards`).Scan(&id); err != nil {
				t.Fatal(err)
			}
			opens := func() int { return hs.do(p, http.MethodGet, "/"+id, nil).Code }
			if !shown() || opens() != http.StatusOK {
				t.Fatal("not listed, or not opened, before the change")
			}
			between(t, pool, c.change)
			if got := shown(); got != c.inFlight {
				t.Errorf("listed by the request the change came into = %v", got)
			}
			var armed bool
			if err := pool.QueryRow(t.Context(), `SELECT armed FROM between_once`).Scan(&armed); err != nil || armed {
				t.Fatalf("the change was not made: %v %v", armed, err)
			}
			if shown() {
				t.Error("still listed by the next request")
			}
			if code := opens(); code != http.StatusNotFound {
				t.Errorf("open by the next request = %d", code)
			}
		})
	}
}

// trips counts the lists of dashboards a pool sends, alone or in a batch.
type trips struct{ lists atomic.Int64 }

func (c *trips) sql(s string) {
	if strings.Contains(s, "dash_dashboards.id LIMIT") {
		c.lists.Add(1)
	}
}
func (c *trips) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	c.sql(d.SQL)
	return ctx
}
func (c *trips) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}
func (c *trips) TraceBatchStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceBatchStartData) context.Context {
	return ctx
}
func (c *trips) TraceBatchQuery(_ context.Context, _ *pgx.Conn, d pgx.TraceBatchQueryData) {
	c.sql(d.SQL)
}
func (c *trips) TraceBatchEnd(context.Context, *pgx.Conn, pgx.TraceBatchEndData) {}

// An empty answer is asked once while no folder has a list; with one, the list is asked again, held to the lists.
func TestPostgres_AnEmptyListIsNotAskedTwiceWithoutFolderLists(t *testing.T) {
	base := freshMigratedDatabase(t)
	sent := &trips{}
	cfg := base.Config().Copy()
	cfg.ConnConfig.Tracer = sent
	pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	hs := provisionedHarness(pool, t)
	hs.api.Folders = store.PG{Pool: pool}
	empty := func(want int64) {
		t.Helper()
		sent.lists.Store(0)
		rec := hs.do(reader, http.MethodGet, "/?starred=true", nil)
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"items":[]`) || sent.lists.Load() != want {
			t.Fatalf("empty list = %d %s after %d lists, want %d", rec.Code, rec.Body.String(), sent.lists.Load(), want)
		}
	}
	empty(1)
	execSQL(t, pool, `INSERT INTO dash_folders (id, path, created_by) VALUES (gen_random_uuid(), 'f', 'x')`)
	empty(2)
}
