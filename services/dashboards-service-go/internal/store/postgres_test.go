package store

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
)

// Runs against PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (as services/pkg/dbmigrate; skipped when unset): a
// throwaway database migrated with the real migrations, dropped after.
const testDatabaseURLEnv = "DBMIGRATE_TEST_DATABASE_URL"

func freshMigratedDatabase(t *testing.T) *pgxpool.Pool {
	t.Helper()
	raw := os.Getenv(testDatabaseURLEnv)
	if raw == "" {
		t.Skipf("%s not set: needs a PostgreSQL server", testDatabaseURLEnv)
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	name := fmt.Sprintf("dash_store_test_%d", time.Now().UnixNano())
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatalf("create database: %v", err)
	}
	u, _ := url.Parse(raw)
	u.Path = "/" + name
	pool, err := pgxpool.New(ctx, u.String())
	if err != nil {
		t.Fatalf("pool: %v", err)
	}
	t.Cleanup(func() {
		pool.Close()
		_, _ = admin.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)")
		admin.Close(ctx)
	})
	if _, err := dbmigrate.Up(ctx, pool); err != nil {
		t.Fatalf("migrations: %v", err)
	}
	return pool
}

func testDoc(name, folder string) model.Dashboard {
	return model.Dashboard{
		APIVersion: model.APIVersion, Kind: model.Kind,
		Metadata: model.Metadata{ID: uuid.NewString(), Name: name, Title: "Web " + name, Folder: folder, Tags: []string{"web", "red"},
			Scope: model.Scope{Cluster: "c1", Namespaces: []string{"web"}}},
		Spec: model.Spec{
			Time: model.TimeRange{From: "now-6h", To: "now"},
			Panels: map[string]model.Panel{"req-rate": {Title: "Requests", Kind: "timeseries",
				Queries: []model.Query{{RefID: "A", Store: model.StorePrometheus, Expr: `sum(rate(http_requests_total[5m]))`}}}},
			Layout: model.Layout{Items: []model.LayoutItem{{Panel: "req-rate", X: 0, Y: 0, W: 12, H: 8}}},
		},
		Source: &model.Source{Kind: model.SourceGrafanaV1, UID: "abc"},
	}
}

var keepAll = Retention{Keep: 50, MaxAge: 30 * 24 * time.Hour}

func create(t *testing.T, s PG, doc model.Dashboard, owner, visibility string) Dashboard {
	t.Helper()
	d, err := s.Create(context.Background(), Dashboard{Doc: doc, Owner: owner, Visibility: visibility}, "first", keepAll)
	if err != nil {
		t.Fatalf("create %s: %v", doc.Metadata.Name, err)
	}
	return d
}

func save(t *testing.T, s PG, d Dashboard, title string, keep Retention) Dashboard {
	t.Helper()
	doc := d.Doc
	doc.Metadata.Title = title
	got, err := s.Update(context.Background(), d.Doc.Metadata.ID, d.Doc.Metadata.Version, doc, d.Visibility, "u2", "again", keep, nil)
	if err != nil {
		t.Fatalf("update to %q: %v", title, err)
	}
	return got
}

func keptVersions(t *testing.T, s PG, id string) []int {
	t.Helper()
	vs, err := s.Versions(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	var out []int
	for _, v := range vs {
		out = append(out, v.Version)
	}
	slices.Sort(out)
	return out
}

func TestPostgres_ADashboardGoesInAndComesOutAsItWas(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	doc := testDoc("web", "team-a")
	d := create(t, s, doc, "u1", Private)
	got, err := s.Get(ctx, d.Doc.Metadata.ID)
	if err != nil {
		t.Fatal(err)
	}
	want := doc
	want.Metadata.Version = 1
	if !reflect.DeepEqual(got.Doc, want) || got.Owner != "u1" || got.Visibility != Private {
		t.Fatalf("stored:\n got %+v\nwant %+v", got.Doc, want)
	}
	if got.Doc.Spec.Panels["req-rate"].Queries[0].Expr != `sum(rate(http_requests_total[5m]))` || got.Doc.Source.UID != "abc" {
		t.Fatalf("the spec or the source changed: %+v", got.Doc)
	}
	if mine, _, _ := s.List(ctx, ListQuery{Viewer: "u1", Clusters: Clusters{Every: true}, Limit: 10}); len(mine) != 1 {
		t.Fatalf("the owner lists %d", len(mine))
	}
	if theirs, _, _ := s.List(ctx, ListQuery{Viewer: "u2", Clusters: Clusters{Every: true}, Limit: 10}); len(theirs) != 0 {
		t.Fatalf("another lists %d of a private dashboard", len(theirs))
	}
	if _, err := s.Get(ctx, "not-a-uuid"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("an id that is no UUID: %v", err)
	}

	d2 := save(t, s, d, "Web, changed", keepAll)
	if d2.Doc.Metadata.Version != 2 || d2.Doc.Metadata.Title != "Web, changed" {
		t.Fatalf("after a save: %+v", d2.Doc.Metadata)
	}
	old, err := s.VersionDocument(ctx, d.Doc.Metadata.ID, 1)
	if err != nil || old.Metadata.Title != "Web web" || old.Metadata.ID != "" || old.Spec.Panels["req-rate"].Title != "Requests" {
		t.Fatalf("version 1's document: %+v, %v", old.Metadata, err)
	}
	if err := s.Delete(ctx, d.Doc.Metadata.ID, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Get(ctx, d.Doc.Metadata.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a deleted dashboard reads: %v", err)
	}
	if _, err := s.Versions(ctx, d.Doc.Metadata.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a deleted dashboard's versions read: %v", err)
	}
	if err := s.Delete(ctx, d.Doc.Metadata.ID, nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a second delete: %v", err)
	}
	// Its name is free again; its rows stay.
	create(t, s, testDoc("web", "team-a"), "u1", Shared)
	var rows int
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM dash_dashboards`).Scan(&rows); err != nil || rows != 2 {
		t.Fatalf("%d dashboard rows (%v), want the deleted one kept", rows, err)
	}
}

// A name is once among its owner's dashboards of a folder: another person's dashboard of the same folder and name,
// which the first person may not be able to read, does not take it.
func TestPostgres_ANameIsOnceInAFolderAndASaveAtAnOldVersionIsRefused(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	d := create(t, s, testDoc("web", "team-a"), "u1", Shared)
	if _, err := s.Create(ctx, Dashboard{Doc: testDoc("web", "team-a"), Owner: "u1", Visibility: Private}, "", keepAll); !errors.Is(err, ErrNameTaken) {
		t.Fatalf("the same name in the folder: %v", err)
	}
	create(t, s, testDoc("web", "team-a"), "u2", Private)
	create(t, s, testDoc("web", "team-b"), "u2", Shared)
	other := create(t, s, testDoc("api", "team-a"), "u1", Shared)
	renamed := other.Doc
	renamed.Metadata.Name = "web"
	if _, err := s.Update(ctx, other.Doc.Metadata.ID, 1, renamed, Shared, "u1", "", keepAll, nil); !errors.Is(err, ErrNameTaken) {
		t.Fatalf("a rename onto a taken name: %v", err)
	}
	var conflict *VersionConflict
	if _, err := s.Update(ctx, d.Doc.Metadata.ID, 5, d.Doc, Shared, "u1", "", keepAll, nil); !errors.As(err, &conflict) || conflict.Current != 1 || conflict.Asked != 5 {
		t.Fatalf("a save at version 5 of version 1: %v", err)
	}
	if got := keptVersions(t, s, d.Doc.Metadata.ID); !slices.Equal(got, []int{1}) {
		t.Fatalf("the refused saves left versions %v", got)
	}
}

// A dashboard keeps its newest Keep versions and those younger than MaxAge, in the transaction of each save.
func TestPostgres_TheVersionsPastTheRetentionAreDropped(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}

	countOnly := Retention{Keep: 3}
	d := create(t, s, testDoc("count", "f"), "u1", Shared)
	for i := 2; i <= 6; i++ {
		d = save(t, s, d, fmt.Sprintf("title %d", i), countOnly)
	}
	if got := keptVersions(t, s, d.Doc.Metadata.ID); !slices.Equal(got, []int{4, 5, 6}) {
		t.Fatalf("keep 3 without an age kept %v, want [4 5 6]", got)
	}
	if _, err := s.VersionDocument(ctx, d.Doc.Metadata.ID, 3); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a dropped version reads: %v", err)
	}

	byAge := Retention{Keep: 3, MaxAge: time.Hour}
	e := create(t, s, testDoc("age", "f"), "u1", Shared)
	for i := 2; i <= 6; i++ {
		e = save(t, s, e, fmt.Sprintf("title %d", i), byAge)
	}
	if got := keptVersions(t, s, e.Doc.Metadata.ID); !slices.Equal(got, []int{1, 2, 3, 4, 5, 6}) {
		t.Fatalf("versions younger than an hour: kept %v, want all six", got)
	}
	if _, err := s.Pool.Exec(ctx, `UPDATE dash_versions SET created_at = now() - interval '2 hours'
		WHERE dashboard_id = $1 AND version <= 2`, e.Doc.Metadata.ID); err != nil {
		t.Fatal(err)
	}
	e = save(t, s, e, "title 7", byAge)
	if got := keptVersions(t, s, e.Doc.Metadata.ID); !slices.Equal(got, []int{3, 4, 5, 6, 7}) {
		t.Fatalf("after two versions aged past the hour: kept %v, want [3 4 5 6 7]", got)
	}
	if got := keptVersions(t, s, d.Doc.Metadata.ID); !slices.Equal(got, []int{4, 5, 6}) {
		t.Fatalf("another dashboard's save dropped versions of this one: %v", got)
	}
}

// The tables of migration 43: versions go with their dashboard, and a visibility other than the two is refused.
func TestPostgres_TheMigrationsTablesHoldTheirRules(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	d := create(t, s, testDoc("web", "f"), "u1", Shared)
	if _, err := s.Pool.Exec(ctx, `UPDATE dash_dashboards SET visibility = 'public' WHERE id = $1`, d.Doc.Metadata.ID); err == nil {
		t.Fatal("visibility 'public' was taken")
	}
	if _, err := s.Pool.Exec(ctx, `DELETE FROM dash_dashboards WHERE id = $1`, d.Doc.Metadata.ID); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM dash_versions WHERE dashboard_id = $1`, d.Doc.Metadata.ID).Scan(&n); err != nil || n != 0 {
		t.Fatalf("%d versions left of a removed dashboard (%v)", n, err)
	}
}
