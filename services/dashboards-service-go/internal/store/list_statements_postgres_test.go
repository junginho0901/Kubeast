package store

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// sent counts the trips and the statements a pool sends, a batch being one trip, and runs after once when the answers
// of the next batch are read.
type sent struct {
	trips, statements int
	after             func()
	list              pgx.TraceQueryStartData // the last list of dashboards sent
}

func (s *sent) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	s.trips++
	s.statements++
	return ctx
}

func (s *sent) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func (s *sent) TraceBatchStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceBatchStartData) context.Context {
	s.trips++
	return ctx
}

func (s *sent) TraceBatchQuery(_ context.Context, _ *pgx.Conn, d pgx.TraceBatchQueryData) {
	if strings.Contains(d.SQL, "FROM dash_dashboards WHERE") {
		s.list = pgx.TraceQueryStartData{SQL: d.SQL, Args: d.Args}
	}
	s.statements++
}

func (s *sent) TraceBatchEnd(context.Context, *pgx.Conn, pgx.TraceBatchEndData) {
	if f := s.after; f != nil {
		s.after = nil
		f()
	}
}

// onePool is a pool of one connection over the database of from, telling tracer what it sends.
func onePool(t *testing.T, from *pgxpool.Pool, tracer pgx.QueryTracer, settings ...string) PG {
	t.Helper()
	cfg := from.Config().Copy()
	cfg.MaxConns, cfg.ConnConfig.Tracer = 1, tracer
	for i := 0; i+1 < len(settings); i += 2 {
		cfg.ConnConfig.RuntimeParams[settings[i]] = settings[i+1]
	}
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
		if _, _, err := s.List(ctx, ListQuery{Viewer: viewer, Clusters: Clusters{Every: true}, ByTeam: true, Limit: limit}); err != nil {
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
	if strings.Contains(sql, "generate_series") {
		t.Errorf("a list that is not narrowed is planned for its arguments: %s", sql)
	}
	var plan strings.Builder
	rows, err := base.Pool.Query(ctx, `EXPLAIN (ANALYZE, TIMING OFF, SUMMARY OFF) `+strings.ReplaceAll(sql, "$1", "'v1'"))
	if err != nil {
		t.Fatal(err)
	}
	lines, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	plan.WriteString(strings.Join(lines, "\n"))
	if !strings.Contains(plan.String(), "Index Scan using dash_dashboards_list on dash_dashboards") || strings.Contains(plan.String(), "Sort Key") || strings.Contains(plan.String(), "actual rows=5000") || strings.Contains(plan.String(), "Rows Removed by Filter") {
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

// A list filtered by folder reads that folder's rows through an index on the folder, not every row. The columns the
// search conditions compare hold no NULL, so a condition written as it is keeps the rows it kept before.
func TestPostgres_AFolderFilterDoesNotReadEveryRow(t *testing.T) {
	ctx := context.Background()
	base := PG{Pool: freshMigratedDatabase(t)}
	if _, err := base.Pool.Exec(ctx, `INSERT INTO dash_dashboards (id, slug, title, folder, scope_cluster, owner_user_id, visibility, api_version, spec, updated_at)
		SELECT gen_random_uuid(), 'd' || i, 'd' || i, CASE WHEN i % 1000 = 0 THEN 'rare' ELSE 'f' || (i % 20) END, 'c1', 'u' || (i % 5), 'shared', 'v1', '{}', now() - i * interval '1 minute'
		FROM generate_series(1, 5000) i`); err != nil {
		t.Fatal(err)
	}
	if _, err := base.Pool.Exec(ctx, `ANALYZE dash_dashboards`); err != nil {
		t.Fatal(err)
	}
	tracer := &sent{}
	s := onePool(t, base.Pool, tracer)
	for folder, want := range map[string]int{"rare": 5, "none": 0} {
		q := ListQuery{Viewer: "u1", Clusters: Clusters{Every: true}, Limit: 50}
		q.Search.Folders = []string{folder}
		rows, _, err := s.List(ctx, q)
		if err != nil || len(rows) != want {
			t.Fatalf("folder %s = %d rows %v", folder, len(rows), err)
		}
		plan, err := base.Pool.Query(ctx, `EXPLAIN (ANALYZE, TIMING OFF, SUMMARY OFF) `+tracer.list.SQL, tracer.list.Args...)
		if err != nil {
			t.Fatal(err)
		}
		lines, err := pgx.CollectRows(plan, pgx.RowTo[string])
		if err != nil {
			t.Fatal(err)
		}
		if got := strings.Join(lines, "\n"); !strings.Contains(got, "dash_dashboards_owner_folder_slug") {
			t.Errorf("folder %s does not use the folder index:\n%s", folder, got)
		}
	}
	for _, column := range []string{"search_title", "tags", "folder", "metrics", "scope_cluster"} {
		var nullable string
		if err := base.Pool.QueryRow(ctx, `SELECT is_nullable FROM information_schema.columns WHERE table_name = 'dash_dashboards' AND column_name = $1`, column).Scan(&nullable); err != nil || nullable != "NO" {
			t.Errorf("%s may hold NULL (%s %v): its condition would keep other rows", column, nullable, err)
		}
	}
}

// narrowedLists are the ways a list is held to some rows, over the data of manyDashboards.
var narrowedLists = map[string]func(q *ListQuery, author string){
	"folder": func(q *ListQuery, _ string) { q.Search.Folders = []string{"rare"} },
	"folder of a cluster": func(q *ListQuery, _ string) {
		q.Search.Folders, q.Clusters = []string{"rare"}, Clusters{Only: []string{"c1"}}
	},
	"tag":             func(q *ListQuery, _ string) { q.Search.Tags = []string{"t"} },
	"text":            func(q *ListQuery, _ string) { q.Search.Text = "d1" },
	"metric":          func(q *ListQuery, _ string) { q.Search.Metrics = []string{"up"} },
	"author":          func(q *ListQuery, author string) { q.Author = author },
	"one cluster":     func(q *ListQuery, _ string) { q.Clusters = Clusters{Only: []string{"c1"}} },
	"two clusters":    func(q *ListQuery, _ string) { q.Clusters = Clusters{Only: []string{"c1", "c2"}} },
	"all but cluster": func(q *ListQuery, _ string) { q.Clusters.Except = []string{"c2"} },
}

// clustersAlone are those of narrowedLists that only the viewer's clusters hold.
var clustersAlone = map[string]bool{"one cluster": true, "two clusters": true, "all but cluster": true}

// manyDashboards holds 5,000 shared dashboards: one folder in a thousand is rare, and one owner has most of them.
func manyDashboards(t *testing.T) PG {
	t.Helper()
	base := PG{Pool: freshMigratedDatabase(t)}
	if _, err := base.Pool.Exec(context.Background(), `INSERT INTO dash_dashboards (id, slug, title, search_title, folder, tags, metrics, scope_cluster, owner_user_id, visibility, api_version, spec, updated_at)
		SELECT gen_random_uuid(), 'd' || i, 'd' || i, 'd' || i, CASE WHEN i % 1000 = 0 THEN 'rare' ELSE 'f' || (i % 20) END,
			CASE WHEN i % 10 = 0 THEN ARRAY['t'] ELSE ARRAY[]::text[] END, CASE WHEN i % 100 = 0 THEN ARRAY['up'] ELSE ARRAY[]::text[] END,
			CASE WHEN i % 500 = 0 THEN 'c1' ELSE 'c' || (2 + i % 3) END, CASE WHEN i % 700 = 0 THEN 'u' || (i % 3) ELSE 'most' END, 'shared', 'v1', '{}', now() - i * interval '1 minute'
		FROM generate_series(1, 5000) i`); err != nil {
		t.Fatal(err)
	}
	if _, err := base.Pool.Exec(context.Background(), `ANALYZE dash_dashboards`); err != nil {
		t.Fatal(err)
	}
	return base
}

func names(rows []Summary) (out string) {
	for _, r := range rows {
		out += r.Name + " "
	}
	return out
}

// A narrowed list is planned for its arguments every time, so no plan made for common values reads every row for a rare
// one; a list held to clusters alone keeps its plan. Either takes one trip for its rows and the viewer's grants.
func TestPostgres_ANarrowedListIsPlannedForItsValues(t *testing.T) {
	ctx := context.Background()
	base := manyDashboards(t)
	for name, narrow := range narrowedLists {
		tracer := &sent{}
		s := onePool(t, base.Pool, tracer)
		for i := range 12 {
			q := ListQuery{Viewer: "u1", Clusters: Clusters{Every: true}, Limit: 50}
			narrow(&q, fmt.Sprintf("u%d", i%3))
			tracer.trips, tracer.statements = 0, 0
			if _, _, err := s.List(ctx, q); err != nil {
				t.Fatal(name, err)
			}
			if tracer.trips != 1 || tracer.statements != 2 {
				t.Errorf("%s: %d trips %d statements", name, tracer.trips, tracer.statements)
			}
		}
		var generic, custom int
		if err := s.Pool.QueryRow(ctx, `SELECT coalesce(sum(generic_plans), 0), coalesce(sum(custom_plans), 0) FROM pg_prepared_statements WHERE statement LIKE '%FROM dash_dashboards WHERE%'`,
			pgx.QueryExecModeSimpleProtocol).Scan(&generic, &custom); err != nil {
			t.Fatal(name, err)
		}
		if strings.Contains(tracer.list.SQL, "generate_series") == clustersAlone[name] {
			t.Errorf("%s: planned for its values: %v", name, !clustersAlone[name])
		}
		if clustersAlone[name] {
			if generic == 0 {
				t.Errorf("%s: planned every time (%d)", name, custom)
			}
		} else if generic != 0 || custom <= 5 {
			t.Errorf("%s: %d kept and %d planned", name, generic, custom)
		}
	}
}

// A connection told to keep one plan for every value answers a narrowed list as the others do: the condition that has
// it planned is true of itself, and what it counts is never read.
func TestPostgres_ANarrowedListAnswersAlikeUnderAKeptPlan(t *testing.T) {
	ctx := context.Background()
	base := manyDashboards(t)
	forced := onePool(t, base.Pool, nil, "plan_cache_mode", "force_generic_plan")
	for name, narrow := range narrowedLists {
		q := ListQuery{Viewer: "u1", Clusters: Clusters{Every: true}, Limit: 50}
		narrow(&q, "u1")
		want, _, err := base.List(ctx, q)
		if err != nil {
			t.Fatal(name, err)
		}
		short, cancel := context.WithTimeout(ctx, 20*time.Second)
		got, _, err := forced.List(short, q)
		cancel()
		if err != nil || names(got) != names(want) || len(want) == 0 {
			t.Errorf("%s = %d rows %v, want %d", name, len(got), err, len(want))
		}
	}
}

// A value that narrows nothing keeps the rows the list without it keeps, and an empty folder text keeps the rows of no
// folder: none of the conditions is written for a value that is not asked.
func TestPostgres_AValueNotAskedNarrowsNothing(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	create(t, s, testDoc("in", "f"), "u1", Shared)
	create(t, s, testDoc("root", ""), "u1", Shared)
	names := func(narrow func(*ListQuery)) string {
		t.Helper()
		q := ListQuery{Viewer: "u1", Clusters: Clusters{Every: true}, Limit: 10}
		narrow(&q)
		rows, _, err := s.List(ctx, q)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, r := range rows {
			out = append(out, r.Name)
		}
		slices.Sort(out)
		return strings.Join(out, " ")
	}
	for name, c := range map[string]struct {
		narrow func(*ListQuery)
		want   string
	}{
		"nothing":           {func(*ListQuery) {}, "in root"},
		"empty text":        {func(q *ListQuery) { q.Search.Text = "" }, "in root"},
		"blank text":        {func(q *ListQuery) { q.Search.Text = "  " }, ""}, // matched as typed, as before
		"no folders":        {func(q *ListQuery) { q.Search.Folders = []string{} }, "in root"},
		"the root folder":   {func(q *ListQuery) { q.Search.Folders = []string{""} }, "root"},
		"no tags":           {func(q *ListQuery) { q.Search.Tags = []string{} }, "in root"},
		"no metrics":        {func(q *ListQuery) { q.Search.Metrics = []string{} }, "in root"},
		"no author":         {func(q *ListQuery) { q.Author = "" }, "in root"},
		"no cluster to see": {func(q *ListQuery) { q.Clusters = Clusters{Only: []string{}} }, ""},
		"no cluster except": {func(q *ListQuery) { q.Clusters.Except = []string{} }, "in root"},
	} {
		if got := names(c.narrow); got != c.want {
			t.Errorf("%s = %q, want %q", name, got, c.want)
		}
	}
}

// Every character a value may hold is matched as typed, an empty list of values keeps nothing out, and the pages of a
// narrowed list hold each of its rows.
func TestPostgres_ANarrowedListMatchesItsValuesAsTyped(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	odd := []string{`NULL`, `a,b`, `{c}`, `"d"`, `e\f`, ` g `, `h'i`, `%_`, `가`}
	for i, v := range odd {
		id := create(t, s, testDoc(fmt.Sprintf("d%d", i), v), v, Shared).Doc.Metadata.ID
		if _, err := s.Pool.Exec(ctx, `UPDATE dash_dashboards SET title = $2, search_title = $2, tags = ARRAY[$2], metrics = ARRAY[$2] WHERE id = $1`, id, v); err != nil {
			t.Fatal(err)
		}
		if _, err := s.GrantPut(ctx, id, Grant{Kind: GrantUser, Principal: v, Level: LevelView, CreatedBy: v}, nil); err != nil {
			t.Fatal(err)
		}
	}
	for i, v := range odd {
		for what, narrow := range map[string]func(*ListQuery){
			"tag":    func(q *ListQuery) { q.Search.Tags = []string{v} },
			"folder": func(q *ListQuery) { q.Search.Folders = []string{v} },
			"metric": func(q *ListQuery) { q.Search.Metrics = []string{v} },
			"author": func(q *ListQuery) { q.Author = v },
		} {
			q := ListQuery{Viewer: v, Clusters: Clusters{Every: true}, Limit: 10}
			narrow(&q)
			rows, _, err := s.List(ctx, q)
			if err != nil || len(rows) != 1 || rows[0].Name != fmt.Sprintf("d%d", i) || len(rows[0].Grants) != 1 {
				t.Errorf("%s %q = %v %v", what, v, names(rows), err)
			}
		}
	}
	q := ListQuery{Viewer: "nobody", Clusters: Clusters{Every: true}, Limit: 2}
	q.Search.Folders = odd
	seen := map[string]bool{}
	for {
		rows, next, err := s.List(ctx, q)
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range rows {
			seen[r.Name] = true
		}
		if next == "" {
			break
		}
		q.After = next
	}
	if len(seen) != len(odd) {
		t.Errorf("pages of a narrowed list hold %d of %d", len(seen), len(odd))
	}
}

// A statement of a narrowed list that fails answers with its error, not an empty list, and the connection serves the
// next one; after a list is given up while it waits, the next one is answered.
func TestPostgres_ANarrowedListThatFailsSaysSoAndTheNextIsAnswered(t *testing.T) {
	ctx := context.Background()
	base := PG{Pool: freshMigratedDatabase(t)}
	create(t, base, testDoc("d", "f"), "u1", Shared)
	s := onePool(t, base.Pool, &sent{})
	pid := func() (n int) {
		t.Helper()
		if err := s.Pool.QueryRow(ctx, `SELECT pg_backend_pid()`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	q := ListQuery{Viewer: "u1", Clusters: Clusters{Every: true}, Limit: 10}
	q.Search.Folders = []string{"f"}
	answered := func() {
		t.Helper()
		if rows, _, err := s.List(ctx, q); err != nil || len(rows) != 1 {
			t.Fatalf("list = %d rows %v", len(rows), err)
		}
	}
	answered()
	first := pid()
	exec := func(sql string) {
		t.Helper()
		if _, err := base.Pool.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	exec(`ALTER TABLE dash_stars RENAME TO dash_stars_gone`) // a list with the stars first fails
	q.StarsFirst = true
	if rows, _, err := s.List(ctx, q); err == nil {
		t.Errorf("a failed list = %d rows and no error", len(rows))
	}
	q.StarsFirst = false
	exec(`ALTER TABLE dash_stars_gone RENAME TO dash_stars`)
	answered()

	if got := pid(); got != first {
		t.Errorf("the connection was replaced after a failed statement: %d, %d", first, got)
	}

	tx, err := base.Pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `LOCK TABLE dash_dashboards IN ACCESS EXCLUSIVE MODE`); err != nil {
		t.Fatal(err)
	}
	short, cancel := context.WithTimeout(ctx, 200*time.Millisecond)
	defer cancel()
	if rows, _, err := s.List(short, q); err == nil {
		t.Errorf("a list given up = %d rows and no error", len(rows))
	}
	if err := tx.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	answered()
}
