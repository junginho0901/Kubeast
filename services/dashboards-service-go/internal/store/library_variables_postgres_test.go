package store

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
)

func queryDefinition(expr string) model.Variable {
	return model.Variable{Kind: model.VarQuery, Store: model.StorePrometheus, Query: &model.VariableQuery{Fn: "label_values", Expr: expr, Label: "job"}}
}

func newVariable(t *testing.T, s PG, name, cluster, visibility, owner string) LibraryVariable {
	t.Helper()
	v, err := s.LibraryVariableCreate(context.Background(), LibraryVariable{ID: uuid.NewString(), Name: name, Cluster: cluster,
		Owner: owner, Visibility: visibility, Variable: queryDefinition(name)})
	if err != nil {
		t.Fatalf("create library variable %s: %v", name, err)
	}
	return v
}

func useVariable(t *testing.T, pool *pgxpool.Pool, dashboard, name, variable string) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), `INSERT INTO dash_library_variable_uses (dashboard_id, variable_name, library_variable_id)
		VALUES ($1, $2, $3)`, dashboard, name, variable); err != nil {
		t.Fatal(err)
	}
}

func TestPostgres_ALibraryVariableKeepsItsDefinitionVersionAndUses(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	def := queryDefinition("up")
	def.Name, def.Hide, def.Current = "dropped", 2, json.RawMessage(`{"value":"x"}`)
	v, err := s.LibraryVariableCreate(ctx, LibraryVariable{ID: uuid.NewString(), UID: "uid-v", Name: "job", Cluster: "c1", Owner: "u1",
		Visibility: Shared, Variable: def})
	if err != nil || v.Version != 1 || v.Variable.Name != "job" || v.Variable.Hide != 0 || v.Variable.Current != nil {
		t.Fatalf("create = %+v %v", v, err)
	}
	var keys []string
	if err := s.Pool.QueryRow(ctx, `SELECT array_agg(k ORDER BY k) FROM dash_library_variables, jsonb_object_keys(model) AS k`).Scan(&keys); err != nil ||
		slices.Contains(keys, "name") || slices.Contains(keys, "current") || slices.Contains(keys, "hide") || !slices.Contains(keys, "kind") {
		t.Fatalf("stored keys = %v %v", keys, err)
	}
	if _, err := s.LibraryVariableCreate(ctx, LibraryVariable{ID: uuid.NewString(), Name: "job", Cluster: "c1", Owner: "u1", Visibility: Private, Variable: def}); !errors.Is(err, ErrLibraryVariableNameTaken) {
		t.Fatalf("same name = %v", err)
	}
	// a uid is one among the shared ones alone
	private, err := s.LibraryVariableCreate(ctx, LibraryVariable{ID: uuid.NewString(), UID: "uid-v", Name: "other", Cluster: "c1", Owner: "u2", Visibility: Private, Variable: def})
	if err != nil {
		t.Fatalf("a private one with a shared one's uid = %v", err)
	}
	private.Visibility = Shared
	if _, err := s.LibraryVariableUpdate(ctx, private.ID, 1, private, nil); !errors.Is(err, ErrLibraryVariableUIDTaken) {
		t.Fatalf("shared with a taken uid = %v", err)
	}
	// a write's check is given the uid of the row it holds
	var held string
	_, _ = s.LibraryVariableUpdate(ctx, v.ID, 99, v, func(h Held) error { held = h.UID; return nil })
	if held != "uid-v" {
		t.Fatalf("held uid = %q", held)
	}
	if err := s.LibraryVariableDelete(ctx, private.ID, nil); err != nil {
		t.Fatal(err)
	}

	// the list keeps to what the viewer may see
	newVariable(t, s, "private", "c1", Private, "u2")
	newVariable(t, s, "far", "c2", Shared, "u2")
	for _, c := range []struct {
		q    LibraryListQuery
		want string
	}{
		{LibraryListQuery{Viewer: "u1", Clusters: Clusters{Only: []string{"c1"}}, Limit: 10}, "job"},
		{LibraryListQuery{Viewer: "u2", Clusters: Clusters{Only: []string{"c1", "c2"}}, Limit: 10}, "far job private"},
		{LibraryListQuery{Viewer: "u2", Clusters: Clusters{Every: true, Except: []string{"c2"}}, Kind: model.VarQuery, Text: "priv", Limit: 10}, "private"},
		{LibraryListQuery{Viewer: "u2", Clusters: Clusters{Every: true}, Kind: model.VarCustom, Limit: 10}, ""},
	} {
		rows, _, err := s.LibraryVariableList(ctx, c.q)
		var names []string
		for _, r := range rows {
			names = append(names, r.Name)
		}
		slices.Sort(names)
		if got := strings.Join(names, " "); err != nil || got != c.want {
			t.Errorf("list %+v = %q %v, want %q", c.q, got, err, c.want)
		}
	}

	// a second update at the version the first was read at is refused
	v.Variable = queryDefinition("up2")
	got, err := s.LibraryVariableUpdate(ctx, v.ID, 1, v, nil)
	if err != nil || got.Version != 2 || got.Variable.Query.Expr != "up2" {
		t.Fatalf("update = %+v %v", got, err)
	}
	var conflict *VersionConflict
	if _, err := s.LibraryVariableUpdate(ctx, v.ID, 1, v, nil); !errors.As(err, &conflict) || conflict.Current != 2 {
		t.Fatalf("a stale update = %v", err)
	}

	d1 := create(t, s, testDoc("one", "team-a"), "u1", Shared)
	d2 := create(t, s, testDoc("two", "team-a"), "u1", Private)
	useVariable(t, s.Pool, d1.Doc.Metadata.ID, "a", v.ID)
	useVariable(t, s.Pool, d1.Doc.Metadata.ID, "b", v.ID)
	useVariable(t, s.Pool, d2.Doc.Metadata.ID, "a", v.ID)
	if got, err := s.LibraryVariableGet(ctx, v.ID); err != nil || got.Uses != 2 {
		t.Fatalf("uses count = %+v %v", got, err)
	}
	uses, err := s.LibraryVariableUses(ctx, v.ID)
	if err != nil || len(uses) != 3 || uses[0].Title != "Web one" || uses[0].Variable != "a" {
		t.Fatalf("uses = %+v %v", uses, err)
	}
	var inUse *LibraryVariableInUse
	if err := s.LibraryVariableDelete(ctx, v.ID, nil); !errors.As(err, &inUse) || inUse.Uses != 2 {
		t.Fatalf("delete in use = %v", err)
	}
	if _, err := s.Pool.Exec(ctx, `DELETE FROM dash_library_variable_uses`); err != nil {
		t.Fatal(err)
	}
	if err := s.LibraryVariableDelete(ctx, v.ID, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.LibraryVariableGet(ctx, v.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a deleted one = %v", err)
	}
}

// downSQL is the Down half of the library variables' migration, as written.
func downSQL(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile("../../../pkg/dbmigrate/migrations/00063_dash_library_variables.sql")
	if err != nil {
		t.Fatal(err)
	}
	_, down, ok := strings.Cut(string(b), "-- +goose Down\n")
	if !ok {
		t.Fatal("no Down")
	}
	return down
}

// Going down, a dashboard, its versions and a deleted one keep their linked variables as their own, where the dashboard
// could be filled from the library; the rest stay links. The documents then pass the checks of a server that knows no
// link.
func TestPostgres_DownGivesLinkedVariablesTheirDefinition(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	shared := newVariable(t, s, "shared", "c1", Shared, "u9")
	every := newVariable(t, s, "every", "*", Shared, "u9")
	mine := newVariable(t, s, "mine", "c1", Private, "u1")
	theirs := newVariable(t, s, "theirs", "c1", Private, "u9")
	far := newVariable(t, s, "far", "c2", Shared, "u9")
	unused := newVariable(t, s, "unused", "*", Shared, "u9")
	gone := newVariable(t, s, "gone", "c1", Shared, "u9")

	link := func(name, id string) string {
		return `{"name":"` + name + `","kind":"query","hide":1,"libraryVariable":{"id":"` + id + `"}}`
	}
	// the value picked on the dashboard stays with the linked variable
	picked := strings.Replace(link("a", shared.ID), `"hide":1`, `"hide":1,"current":{"value":"picked"}`, 1)
	variables := "[" + strings.Join([]string{`{"name":"own","kind":"textbox"}`, picked, link("b", every.ID), link("c", mine.ID),
		link("d", theirs.ID), link("e", far.ID), link("f", gone.ID)}, ",") + "]"
	docs := map[string]Dashboard{}
	for name, visibility := range map[string]string{"open": Shared, "personal": Private, "trashed": Shared, "moved": Shared} {
		d := create(t, s, testDoc(name, "team-a"), "u1", visibility)
		id := d.Doc.Metadata.ID
		docs[name] = d
		if _, err := s.Pool.Exec(ctx, `UPDATE dash_dashboards SET spec = jsonb_set(spec, '{variables}', $2::jsonb) WHERE id = $1`, id, variables); err != nil {
			t.Fatal(err)
		}
		// the version also held a variable of every cluster the dashboard no longer uses
		old := strings.TrimSuffix(variables, "]") + "," + link("g", unused.ID) + "]"
		if _, err := s.Pool.Exec(ctx, `UPDATE dash_versions SET document = jsonb_set(document, '{spec,variables}', $2::jsonb) WHERE dashboard_id = $1`, id, old); err != nil {
			t.Fatal(err)
		}
		useVariable(t, s.Pool, id, "b", every.ID)
	}
	if _, err := s.Pool.Exec(ctx, `UPDATE dash_dashboards SET deleted_at = now() WHERE id = $1`, docs["trashed"].Doc.Metadata.ID); err != nil {
		t.Fatal(err)
	}
	// this one's version was saved while the dashboard was of another cluster
	if _, err := s.Pool.Exec(ctx, `UPDATE dash_versions SET scope_cluster = 'c2' WHERE dashboard_id = $1`, docs["moved"].Doc.Metadata.ID); err != nil {
		t.Fatal(err)
	}
	// a deleted library variable still gives its definition
	if err := s.LibraryVariableDelete(ctx, gone.ID, nil); err != nil {
		t.Fatal(err)
	}

	if _, err := s.Pool.Exec(ctx, downSQL(t)); err != nil {
		t.Fatalf("down: %v", err)
	}

	check := func(where string, raw []byte, linked []string) {
		t.Helper()
		var list []map[string]json.RawMessage
		if err := json.Unmarshal(raw, &list); err != nil {
			t.Fatalf("%s: %v", where, err)
		}
		var still []string
		var own []model.Variable
		for _, v := range list {
			var name string
			_ = json.Unmarshal(v["name"], &name)
			if _, ok := v["libraryVariable"]; ok {
				still = append(still, name)
				continue
			}
			b, _ := json.Marshal(v)
			var va model.Variable
			if err := json.Unmarshal(b, &va); err != nil {
				t.Fatalf("%s: %v", where, err)
			}
			if name == "a" && !strings.Contains(string(va.Current), "picked") {
				t.Errorf("%s: the value picked is lost: %s", where, b)
			}
			if name != "own" && (va.Query == nil || va.Hide != 1) {
				t.Errorf("%s: %s = %s", where, name, b)
			}
			own = append(own, va)
		}
		if !slices.Equal(still, linked) {
			t.Errorf("%s: links left = %v, want %v", where, still, linked)
		}
		d := testDoc("checked", "team-a")
		d.Spec.Variables = own
		if problems := model.Validate(&d); len(problems) > 0 {
			t.Errorf("%s: %+v", where, problems)
		}
	}
	for name, want := range map[string]struct{ now, version []string }{
		"open":     {[]string{"c", "d", "e"}, []string{"c", "d", "e", "g"}},
		"personal": {[]string{"d", "e"}, []string{"d", "e", "g"}},
		"trashed":  {[]string{"c", "d", "e"}, []string{"c", "d", "e", "g"}},
		"moved":    {[]string{"c", "d", "e"}, []string{"a", "c", "d", "f", "g"}},
	} {
		id := docs[name].Doc.Metadata.ID
		var spec, version []byte
		if err := s.Pool.QueryRow(ctx, `SELECT d.spec->'variables', w.document->'spec'->'variables' FROM dash_dashboards d
			JOIN dash_versions w ON w.dashboard_id = d.id WHERE d.id = $1`, id).Scan(&spec, &version); err != nil {
			t.Fatal(err)
		}
		check(name, spec, want.now)
		check(name+" version", version, want.version)
	}

	// up again
	if _, err := s.Pool.Exec(ctx, `DELETE FROM goose_db_version WHERE version_id >= 62`); err != nil {
		t.Fatal(err)
	}
	if _, err := dbmigrate.Up(ctx, s.Pool); err != nil {
		t.Fatalf("up again: %v", err)
	}
	newVariable(t, s, "shared", "c1", Shared, "u9")
}
