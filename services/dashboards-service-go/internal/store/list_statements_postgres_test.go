package store

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// sent counts the trips and the statements a pool sends, a batch being one trip, and runs after once when the answers
// of the next batch are read.
type sent struct {
	trips, statements int
	after             func()
}

func (s *sent) TraceQueryStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryStartData) context.Context {
	s.trips++
	s.statements++
	return ctx
}

func (s *sent) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func (s *sent) TraceBatchStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceBatchStartData) context.Context {
	s.trips++
	return ctx
}

func (s *sent) TraceBatchQuery(context.Context, *pgx.Conn, pgx.TraceBatchQueryData) { s.statements++ }

func (s *sent) TraceBatchEnd(context.Context, *pgx.Conn, pgx.TraceBatchEndData) {
	if f := s.after; f != nil {
		s.after = nil
		f()
	}
}

// onePool is a pool of one connection over the database of from, telling tracer what it sends.
func onePool(t *testing.T, from *pgxpool.Pool, tracer pgx.QueryTracer) PG {
	t.Helper()
	cfg := from.Config().Copy()
	cfg.MaxConns, cfg.ConnConfig.Tracer = 1, tracer
	pool, err := pgxpool.NewWithConfig(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return PG{Pool: pool}
}

// The rows of a list and the grants that name the viewer are asked in one trip. Only the teams of team rows, and the
// grants of a viewer given more than are asked ahead, take another.
func TestPostgres_AListTakesOneTripAndOneMoreForEachThingItsRowsNeed(t *testing.T) {
	ctx := context.Background()
	base := PG{Pool: freshMigratedDatabase(t)}
	for i := range 3 {
		create(t, base, testDoc(fmt.Sprintf("d%d", i), ""), "u1", Shared)
	}
	given := create(t, base, testDoc("given", ""), "u1", Private).Doc.Metadata.ID
	tracer := &sent{}
	s := onePool(t, base.Pool, tracer)
	q := ListQuery{Viewer: "u2", Clusters: Clusters{Every: true}, Limit: 10}
	list := func() []Summary {
		t.Helper()
		tracer.trips, tracer.statements = 0, 0
		rows, _, err := s.List(ctx, q)
		if err != nil {
			t.Fatal(err)
		}
		return rows
	}
	sends := func(what string, trips, statements, rows int) {
		t.Helper()
		got := list()
		if tracer.trips != trips || tracer.statements != statements || len(got) != rows {
			t.Fatalf("%s = %d trips %d statements %d rows", what, tracer.trips, tracer.statements, len(got))
		}
	}
	sends("a viewer given nothing", 1, 2, 3)
	if _, err := base.GrantPut(ctx, given, Grant{Kind: GrantUser, Principal: "u2", Level: LevelView, CreatedBy: "u1"}, nil); err != nil {
		t.Fatal(err)
	}
	sends("a viewer given one", 1, 2, 4)
	if _, err := base.Pool.Exec(ctx, `UPDATE dash_dashboards SET visibility = 'team', owner_user_id = 'u2' WHERE id = $1`, given); err != nil {
		t.Fatal(err)
	}
	sends("with a team row", 2, 3, 4)
	for _, row := range list() {
		if (row.Visibility == Team) != (row.Teams != nil) || row.Visibility == Team && len(row.Teams) != 0 {
			t.Errorf("teams of a %s row with no team left = %#v", row.Visibility, row.Teams)
		}
	}
}

// A viewer given as many grants as are asked ahead, or more, has them on every row of the page; one taken back between
// the list and the second read of the grants is on no row.
func TestPostgres_AListHasEveryGrantOfAViewerGivenMany(t *testing.T) {
	ctx := context.Background()
	for _, n := range []int{givenAhead, givenAhead + 1} {
		base := PG{Pool: freshMigratedDatabase(t)}
		if _, err := base.Pool.Exec(ctx, `WITH d AS (INSERT INTO dash_dashboards (id, slug, title, scope_cluster, owner_user_id, visibility, api_version, spec)
			SELECT gen_random_uuid(), 'd' || i, 'd' || i, 'c1', 'u1', 'private', 'v1', '{}' FROM generate_series(1, $1::int) i RETURNING id)
			INSERT INTO dash_dashboard_grants (dashboard_id, kind, principal, origin, level, created_by) SELECT id, 'user', 'u2', 'share', 'view', 'u1' FROM d`, n); err != nil {
			t.Fatal(err)
		}
		tracer := &sent{}
		s := onePool(t, base.Pool, tracer)
		q := ListQuery{Viewer: "u2", Clusters: Clusters{Every: true}, Limit: 1000}
		check := func(trips, grants int) {
			t.Helper()
			tracer.trips = 0
			rows, _, err := s.List(ctx, q)
			if err != nil || len(rows) != n || tracer.trips != trips {
				t.Fatalf("given %d: %d rows %d trips %v", n, len(rows), tracer.trips, err)
			}
			for _, row := range rows {
				if len(row.Grants) != grants {
					t.Fatalf("given %d: a row with %d grants, want %d", n, len(row.Grants), grants)
				}
			}
		}
		if n <= givenAhead {
			check(1, 1)
			continue
		}
		check(2, 1)
		tracer.after = func() {
			if _, err := base.Pool.Exec(ctx, `DELETE FROM dash_dashboard_grants`); err != nil {
				t.Error(err)
			}
		}
		check(2, 0)
	}
}

// Opening a dashboard says with its row, in one statement, whether any folder has a list.
func TestPostgres_AnOpenSaysInItsOneStatementWhetherAFolderHasAList(t *testing.T) {
	ctx := context.Background()
	base := PG{Pool: freshMigratedDatabase(t)}
	id := create(t, base, testDoc("d", ""), "u1", Shared).Doc.Metadata.ID
	tracer := &sent{}
	s := onePool(t, base.Pool, tracer)
	open := func(free bool) {
		t.Helper()
		tracer.trips = 0
		d, err := s.Get(ctx, id)
		if err != nil || d.NoFolderLists != free || tracer.trips != 1 {
			t.Fatalf("open = no lists %v, %d trips %v, want %v", d.NoFolderLists, tracer.trips, err, free)
		}
	}
	open(true)
	if _, err := base.Pool.Exec(ctx, `INSERT INTO dash_folders (id, path, created_by) VALUES (gen_random_uuid(), 'a', 'u1')`); err != nil {
		t.Fatal(err)
	}
	open(false)
}

// The list's plan is kept for any viewer, a page stops at its own size in the index's order, and a caller's limit makes
// no statement of its own.
func TestPostgres_AListKeepsItsPlanAndStopsAtItsPage(t *testing.T) {
	ctx := context.Background()
	base := PG{Pool: freshMigratedDatabase(t)}
	if _, err := base.Pool.Exec(ctx, `INSERT INTO dash_dashboards (id, slug, title, folder, scope_cluster, owner_user_id, visibility, api_version, spec, updated_at)
		SELECT gen_random_uuid(), 'd' || i, 'd' || i, '', 'c1', 'u1', 'shared', 'v1', '{}', now() - i * interval '1 minute' FROM generate_series(1, 5000) i`); err != nil {
		t.Fatal(err)
	}
	if _, err := base.Pool.Exec(ctx, `ANALYZE dash_dashboards`); err != nil {
		t.Fatal(err)
	}
	tracer := &sent{}
	s := onePool(t, base.Pool, tracer)
	ask := func(viewer string, limit int) {
		t.Helper()
		if _, _, err := s.List(ctx, ListQuery{Viewer: viewer, Clusters: Clusters{Only: []string{"c1"}}, ByTeam: true, Limit: limit}); err != nil {
			t.Fatal(err)
		}
	}
	for i := range 20 {
		ask(fmt.Sprintf("v%d", i), 50)
	}
	var sql string
	var generic int
	if err := s.Pool.QueryRow(ctx, `SELECT statement, generic_plans FROM pg_prepared_statements WHERE statement LIKE '%FROM dash_dashboards WHERE%'`,
		pgx.QueryExecModeSimpleProtocol).Scan(&sql, &generic); err != nil {
		t.Fatal(err)
	}
	if generic == 0 {
		t.Errorf("the list is planned every time: %s", sql)
	}
	var plan strings.Builder
	rows, err := base.Pool.Query(ctx, `EXPLAIN (ANALYZE, TIMING OFF, SUMMARY OFF) `+strings.NewReplacer("$1", "'v1'", "$2", "'c1'").Replace(sql))
	if err != nil {
		t.Fatal(err)
	}
	lines, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	plan.WriteString(strings.Join(lines, "\n"))
	if !strings.Contains(plan.String(), "Index Scan using dash_dashboards_list on dash_dashboards") || strings.Contains(plan.String(), "Sort Key") || strings.Contains(plan.String(), "rows=5000") {
		t.Errorf("a page of 50 does not stop at its size:\n%s", plan.String())
	}
	for limit := 1; limit <= 1000; limit += 13 {
		ask("v1", limit)
	}
	var kept int
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM pg_prepared_statements WHERE statement LIKE '%FROM dash_dashboards WHERE%'`,
		pgx.QueryExecModeSimpleProtocol).Scan(&kept); err != nil {
		t.Fatal(err)
	}
	if kept > 6 {
		t.Errorf("%d statements of the list are prepared", kept)
	}
}
