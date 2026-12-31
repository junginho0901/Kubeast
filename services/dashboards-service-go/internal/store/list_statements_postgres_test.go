package store

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// sent keeps the statements a pool sends, and runs after once after the first that reads dashboards.
type sent struct {
	sql   []string
	after func()
}

type sentKey struct{}

func (s *sent) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	s.sql = append(s.sql, d.SQL)
	return context.WithValue(ctx, sentKey{}, d.SQL)
}

func (s *sent) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {
	if sql, _ := ctx.Value(sentKey{}).(string); s.after != nil && strings.Contains(sql, "FROM dash_dashboards WHERE") {
		f := s.after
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

// What names the viewer and the teams of team rows are read once for a page, and only when there is something to read.
func TestPostgres_AListSendsOneStatementAndOneMoreForEachThingItsRowsNeed(t *testing.T) {
	ctx := context.Background()
	base := PG{Pool: freshMigratedDatabase(t)}
	for i := range 3 {
		create(t, base, testDoc(fmt.Sprintf("d%d", i), ""), "u1", Shared)
	}
	given := create(t, base, testDoc("given", ""), "u1", Private).Doc.Metadata.ID
	tracer := &sent{}
	s := onePool(t, base.Pool, tracer)
	q := ListQuery{Viewer: "u2", Clusters: Clusters{Every: true}, Limit: 10}
	list := func() (int, []Summary) {
		t.Helper()
		tracer.sql = nil
		rows, _, err := s.List(ctx, q)
		if err != nil {
			t.Fatal(err)
		}
		return len(tracer.sql), rows
	}
	if n, rows := list(); n != 1 || len(rows) != 3 {
		t.Fatalf("a viewer given nothing = %d statements %d rows", n, len(rows))
	}
	if _, err := base.GrantPut(ctx, given, Grant{Kind: GrantUser, Principal: "u2", Level: LevelView, CreatedBy: "u1"}, nil); err != nil {
		t.Fatal(err)
	}
	if n, rows := list(); n != 2 || len(rows) != 4 {
		t.Fatalf("a viewer given one = %d statements %d rows", n, len(rows))
	}
	if _, err := base.Pool.Exec(ctx, `UPDATE dash_dashboards SET visibility = 'team', owner_user_id = 'u2' WHERE id = $1`, given); err != nil {
		t.Fatal(err)
	}
	n, rows := list()
	if n != 3 || len(rows) != 4 {
		t.Fatalf("with a team row = %d statements %d rows", n, len(rows))
	}
	for _, row := range rows {
		if (row.Visibility == Team) != (row.Teams != nil) || row.Visibility == Team && len(row.Teams) != 0 {
			t.Errorf("teams of a %s row with no team left = %#v", row.Visibility, row.Teams)
		}
	}
}

// A grant taken back between the list's statement and the read of what names the viewer is on no row.
func TestPostgres_AGrantTakenBackWhileAListIsReadIsOnNoRow(t *testing.T) {
	ctx := context.Background()
	base := PG{Pool: freshMigratedDatabase(t)}
	id := create(t, base, testDoc("given", ""), "u1", Private).Doc.Metadata.ID
	if _, err := base.GrantPut(ctx, id, Grant{Kind: GrantUser, Principal: "u2", Level: LevelEdit, CreatedBy: "u1"}, nil); err != nil {
		t.Fatal(err)
	}
	tracer := &sent{}
	s := onePool(t, base.Pool, tracer)
	tracer.after = func() {
		if _, err := base.Pool.Exec(ctx, `DELETE FROM dash_dashboard_grants WHERE dashboard_id = $1`, id); err != nil {
			t.Error(err)
		}
	}
	rows, _, err := s.List(ctx, ListQuery{Viewer: "u2", Clusters: Clusters{Every: true}, Limit: 10})
	if err != nil || len(rows) != 1 || len(rows[0].Grants) != 0 {
		t.Fatalf("list = %+v %v", rows, err)
	}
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
	if !strings.Contains(plan.String(), "Index Scan using dash_dashboards_list on dash_dashboards") || strings.Contains(plan.String(), "rows=5000") {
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
