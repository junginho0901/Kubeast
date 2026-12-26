package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/provision"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// A file a save's body checks would refuse fails alone: the files after it are applied and a gone one is missing.
func TestPostgres_AFileOfValuesNoSaveTakesStopsNoOther(t *testing.T) {
	w := newFilesWorld(t)
	good, _ := json.Marshal(doc("odd"))
	text := string(good)
	ext := func(v string) string { return strings.Replace(text, `"spec":{`, `"spec":{"ext":{"a":`+v+`},`, 1) }
	linked := func(ref string) string {
		return strings.Replace(text, `"panels":{`, `"panels":{"lib":{"kind":"timeseries","libraryPanel":`+ref+`},`, 1)
	}
	cases := map[string]string{
		"big number":     ext(`1e999999`),
		"small number":   ext(`1e-99999`),
		"long integer":   ext("1" + strings.Repeat("0", 200_000)),
		"NUL in a value": ext(`"x\u0000y"`),
		"NUL in folder": func() string {
			d := doc("odd")
			d.Metadata.Folder = "a\x00b"
			b, _ := json.Marshal(d)
			return string(b)
		}(),
		"NUL panel uid":    linked(`{"id":"` + uuid.NewString() + `","uid":"a\u0000b"}`),
		"NUL variable uid": strings.Replace(text, `"spec":{`, `"spec":{"variables":[{"name":"e","kind":"custom","libraryVariable":{"id":"`+uuid.NewString()+`","uid":"a\u0000b"}}],`, 1),
		"too many values":  ext("[" + strings.Repeat("{},", maxBodyValues) + "{}]"),
	}
	for name, content := range cases {
		execSQL(t, w.pool, `TRUNCATE dash_dashboards CASCADE`)
		p := w.pod(store.Shared)
		p.write("z-good", doc("good"))
		p.write("z-stale", doc("stale"))
		p.scan()
		p.write("a-odd", []byte(content))
		p.write("z-good", titled("good", "Edited"))
		p.remove("z-stale")
		s := p.scan()
		if failureOf(s, "a-odd") == "" || s.Updated != 1 || w.rowOf("good").title != "Edited" || w.count(`SELECT count(*) FROM dash_dashboards`) != 2 {
			t.Errorf("%s: %+v", name, s)
		}
		// the odd file's dashboard is not known, so nothing is said to be gone while it is there
		if w.rowOf("stale").missing || s.Complete {
			t.Errorf("%s: missing, or said to be judged: %+v", name, s)
		}
		p.remove("a-odd")
		if s := p.scan(); s.Missing != 1 || !s.Complete || !w.rowOf("stale").missing {
			t.Errorf("%s, without it: %+v", name, s)
		}
	}
}

func TestPostgres_ADatabaseErrorOfAValueFailsItsFileAlone(t *testing.T) {
	w := newFilesWorld(t)
	execSQL(t, w.pool, `CREATE SEQUENCE once;
		CREATE FUNCTION refuse_some() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.slug LIKE 'code-%' THEN RAISE EXCEPTION 'secret_database_words' USING ERRCODE = upper(substr(NEW.slug, 6)); END IF;
			IF NEW.slug = 'once' AND nextval('once') = 1 THEN RAISE EXCEPTION 'gone' USING ERRCODE = '23503'; END IF;
			RETURN NEW;
		END $$;
		CREATE TRIGGER refuse_some BEFORE INSERT ON dash_dashboards FOR EACH ROW EXECUTE FUNCTION refuse_some()`)
	p := w.pod(store.Shared)
	for _, name := range []string{"code-22003", "code-23514", "code-54000", "once", "z-good"} {
		p.write(name, doc(name))
	}
	s := p.scan()
	if len(s.Failures) != 3 || s.Created != 2 {
		t.Fatalf("%+v", s)
	}
	if b, _ := json.Marshal(s); strings.Contains(string(b), "secret_") {
		t.Fatalf("%s", b)
	}
	// any other error stops the source, to be tried again, and is not told
	p.write("code-57014", doc("code-57014"))
	if p.runner.Scan(t.Context()) {
		t.Fatal("the scan ended")
	}
	s = p.runner.Status().Sources[0]
	if b, _ := json.Marshal(s); strings.Contains(string(b), "secret_") || failureOf(s, "code-57014") != "not written, tried again" {
		t.Fatalf("%s", b)
	}
}

func TestPostgres_AFileWithABadNameOrFolderMarksNothingMissing(t *testing.T) {
	w := newFilesWorld(t)
	p := w.pod(store.Shared)
	p.write("web", doc("web"))
	p.scan()
	for _, edit := range []func(*model.Dashboard){
		func(d *model.Dashboard) { d.Metadata.Name = "Web!" },
		func(d *model.Dashboard) { d.Metadata.Name = "" },
		func(d *model.Dashboard) { d.Metadata.Folder = strings.Repeat("f", maxFolder+1) },
	} {
		d := doc("web")
		edit(&d)
		p.write("web", d)
		if s := p.scan(); len(s.Failures) != 1 || s.Missing != 0 || w.rowOf("web").missing {
			t.Fatalf("%+v", s)
		}
	}
}

func TestPostgres_AnUnreadFolderAndAnotherSourceLoseNothing(t *testing.T) {
	w := newFilesWorld(t)
	p := w.pod(store.Shared)
	two := &pod{harness: p.harness, dir: p.dir, runner: p.runner}
	two.runner.Sources = append(two.runner.Sources, provision.Source{Name: "other", ConfigMaps: []string{"cm"}, Visibility: store.Shared})
	other := filepath.Join(p.dir, "other", "cm")
	if err := os.MkdirAll(other, 0o755); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(doc("theirs"))
	if err := os.WriteFile(filepath.Join(other, "theirs.dashboard.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
	p.write("web", doc("web"))
	p.scan()
	theirs := func() (missing bool) {
		if err := w.pool.QueryRow(t.Context(), `SELECT provision_missing_since IS NOT NULL FROM dash_dashboards WHERE slug = 'theirs'`).Scan(&missing); err != nil {
			t.Fatal(err)
		}
		return missing
	}
	p.remove("web")
	if s := p.scan(); s.Missing != 1 || theirs() {
		t.Fatalf("%+v", s)
	}
	p.write("web", doc("web"))
	p.scan()
	// a file where the folder was: not an empty folder
	mine := filepath.Join(p.dir, "platform", "cm")
	if err := os.Rename(mine, mine+".gone"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(mine, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if s := p.scan(); s.Missing != 0 || len(s.Failures) != 1 || w.rowOf("web").missing {
		t.Fatalf("%+v", s)
	}
}

func TestPostgres_AFileFollowsItsUIDAndARestoredOneCountsItsLinks(t *testing.T) {
	w := newFilesWorld(t)
	p := w.pod(store.Shared)
	first := p.createLibrary(admin, "First", store.Shared, model.Panel{Title: "Lib", Kind: "timeseries"})
	second := p.createLibrary(admin, "Second", store.Shared, model.Panel{Title: "Lib", Kind: "timeseries"})
	execSQL(t, w.pool, `UPDATE dash_library_panels SET uid = 'moved' WHERE id = $1`, first.ID)
	d := linkedDoc("web", uuid.NewString(), "lib")
	d.Spec.Panels["lib"].Library.UID = "moved"
	p.write("web", d)
	p.scan()
	execSQL(t, w.pool, `UPDATE dash_library_panels SET uid = NULL WHERE id = $1`, first.ID)
	execSQL(t, w.pool, `UPDATE dash_library_panels SET uid = 'moved' WHERE id = $1`, second.ID)
	if s := p.scan(); s.Updated != 1 || w.documentOf(w.rowOf("web").id).Spec.Panels["lib"].Library.ID != second.ID {
		t.Fatalf("%+v", s)
	}
	p.remove("web")
	p.scan()
	if rec := p.do(writer, http.MethodDelete, "/"+w.rowOf("web").id, nil); rec.Code != http.StatusNoContent {
		t.Fatal(rec.Code)
	}
	p.write("web", d)
	if s := p.scan(); s.Restored != 1 || w.count(`SELECT count(*) FROM dash_library_panel_uses`) != 1 {
		t.Fatalf("%+v", s)
	}
	if rec := p.do(admin, http.MethodDelete, "/library-panels/"+second.ID, nil); rec.Code != http.StatusConflict {
		t.Fatalf("delete of a panel in use = %d", rec.Code)
	}
}

func TestPostgres_AFileThatDiffersFromItsItemOrHoldsTooMuchIsRefused(t *testing.T) {
	w := newFilesWorld(t)
	p := w.pod(store.Shared)
	lib := p.createLibrary(admin, "Requests", store.Shared, model.Panel{Title: "Lib", Kind: "timeseries"})
	custom := model.Variable{Kind: model.VarCustom, Options: []model.VariableOption{{Value: "a"}}}
	env := p.makeVariable(admin, "env", "c1", store.Shared, custom)
	reads := p.makeVariable(admin, "instance", "c1", store.Shared, queryVariable(`label_values(up{job="$job"}, instance)`))
	ref := func(name, id string) model.Variable {
		return model.Variable{Name: name, Kind: model.VarCustom, Library: &model.VariableRef{ID: id}}
	}

	own := linkedDoc("panel-differs", lib.ID, "lib")
	own.Spec.Panels["lib"] = model.Panel{Title: "Other", Kind: "timeseries", Library: &model.LibraryRef{ID: lib.ID}}
	p.write("panel-differs", own)
	other := ref("env", env.ID)
	other.Options = []model.VariableOption{{Value: "b"}}
	p.write("variable-differs", withVariables(doc("variable-differs"), other))
	p.write("nothing-above", withVariables(doc("nothing-above"), ref("instance", reads.ID)))
	var many []model.Variable
	for i := range maxVariableLinks + 1 {
		many = append(many, ref(fmt.Sprintf("v%d", i), env.ID))
	}
	p.write("too-many-links", withVariables(doc("too-many-links"), many...))
	var keys []string
	for i := range 12 {
		keys = append(keys, fmt.Sprintf("p%d", i))
	}
	execSQL(t, w.pool, `UPDATE dash_library_panels SET model = jsonb_set(model, '{description}', to_jsonb(repeat('x', 100000)))`)
	p.write("too-much", linkedDoc("too-much", lib.ID, keys...))
	// 5,000 numbers of 6 characters in the file are 301 each as stored
	b, _ := json.Marshal(doc("too-large"))
	p.write("too-large", []byte(strings.Replace(string(b), `"spec":{`, `"spec":{"ext":{"a":[`+strings.Repeat("1e300,", 5000)+`1]},`, 1)))

	s := p.scan()
	for file, words := range map[string]string{
		"panel-differs": "differs from library panel", "variable-differs": "differs from library variable",
		"nothing-above": "add a variable of that name above it", "too-many-links": "at most",
		"too-much": "more than a read fills in", "too-large": "larger than a save takes",
	} {
		if got := failureOf(s, file); !strings.Contains(got, words) {
			t.Errorf("%s: %q", file, got)
		}
	}
	if s.Created != 0 {
		t.Fatalf("%+v", s)
	}
}

// A failure names a panel by the start of its key, however long it is.
func TestPostgres_AFailureHoldsNoLongName(t *testing.T) {
	w := newFilesWorld(t)
	p := w.pod(store.Shared)
	d := doc("long")
	d.Spec.Panels[strings.Repeat("k", 150_000)] = model.Panel{Kind: "timeseries", Library: &model.LibraryRef{ID: uuid.NewString()}}
	p.write("long", d)
	if s := p.scan(); len(s.Failures) != 1 || len(s.Failures[0].Reason) > 1000 {
		t.Fatalf("%d bytes", len(failureOf(s, "long")))
	}
}

// A cluster variable that was a Grafana data source names no cluster, as the library keeps it.
func TestPostgres_ALinkedVariableIsReadAsTheLibraryKeepsIt(t *testing.T) {
	w := newFilesWorld(t)
	p := w.pod(store.Shared)
	v := p.makeVariable(admin, "ds", "c1", store.Shared, model.Variable{Kind: model.VarCluster,
		Ext: map[string]json.RawMessage{"datasource.query": json.RawMessage(`"prometheus"`)}})
	d := withVariables(doc("web"), model.Variable{Name: "ds", Kind: model.VarCluster, Current: json.RawMessage(`{"value":"Prometheus"}`),
		Library: &model.VariableRef{ID: v.ID}})
	p.write("web", d)
	if s := p.scan(); s.Created != 1 {
		t.Fatalf("%+v", s)
	}
}
