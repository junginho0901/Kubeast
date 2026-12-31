package api

import (
	"encoding/json"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/importer/grafana"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

type auditPerson = auth.TokenPayload

func libPanel(expr string) model.Panel {
	return model.Panel{Title: "CPU", Kind: "timeseries", Queries: []model.Query{{RefID: "A", Store: model.StorePrometheus, Expr: expr}}}
}

func (hs *harness) createLibrary(p auditPerson, name, visibility string, panel model.Panel) libraryEnvelope {
	hs.t.Helper()
	rec := hs.do(p, http.MethodPost, "/library-panels", map[string]any{"name": name, "cluster": "c1", "visibility": visibility, "panel": panel})
	if rec.Code != http.StatusCreated {
		hs.t.Fatalf("create library panel = %d %s", rec.Code, rec.Body.String())
	}
	var e libraryEnvelope
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
		hs.t.Fatal(err)
	}
	hs.rows.take()
	return e
}

// linkedDoc is a dashboard whose panels named keys are the library panel's.
func linkedDoc(name, lib string, keys ...string) model.Dashboard {
	d := doc(name)
	for _, k := range keys {
		d.Spec.Panels[k] = model.Panel{Kind: "timeseries", Library: &model.LibraryRef{ID: lib}}
		d.Spec.Layout.Items = append(d.Spec.Layout.Items, model.LayoutItem{Panel: k, X: 12, Y: 8 * len(d.Spec.Layout.Items), W: 12, H: 8})
	}
	return d
}

func (hs *harness) get(p auditPerson, id string) envelope {
	hs.t.Helper()
	rec := hs.do(p, http.MethodGet, "/"+id, nil)
	if rec.Code != http.StatusOK {
		hs.t.Fatalf("get = %d %s", rec.Code, rec.Body.String())
	}
	var e envelope
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
		hs.t.Fatal(err)
	}
	return e
}

func actions(rows []audit.Record) []string {
	var out []string
	for _, r := range rows {
		out = append(out, r.Action+":"+r.Result)
	}
	return out
}

func TestLibraryPanelWritesLeaveTheirRowsAndFollowThePermissions(t *testing.T) {
	hs := newHarness(t)
	rec := hs.do(writer, http.MethodPost, "/library-panels", map[string]any{"name": "cpu", "cluster": "c1", "visibility": "shared", "panel": libPanel("up")})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	var lib libraryEnvelope
	_ = json.Unmarshal(rec.Body.Bytes(), &lib)
	row := one(t, hs.rows.take())
	if row.Action != ActionLibraryCreate || row.TargetType != "library_panel" || row.TargetID != lib.ID || row.Result != audit.ResultSuccess {
		t.Fatalf("create row = %+v", row)
	}
	if strings.Contains(string(row.After), "up") && strings.Contains(string(row.After), `"expr"`) {
		t.Fatalf("the row holds a query: %s", row.After)
	}
	// a reader reads it and writes nothing; one with no dashboards permission sees none
	if rec := hs.do(reader, http.MethodGet, "/library-panels/"+lib.ID, nil); rec.Code != http.StatusOK {
		t.Fatalf("reader get = %d", rec.Code)
	}
	rec = hs.do(reader, http.MethodPost, "/library-panels", map[string]any{"name": "x", "cluster": "c1", "panel": libPanel("up")})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("reader create = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Result != audit.ResultFailure || row.Error != errPermission {
		t.Fatalf("refused create row = %+v", row)
	}
	if rec := hs.do(nobody, http.MethodGet, "/library-panels", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("nobody list = %d", rec.Code)
	}
	// a private one is its owner's alone
	priv := hs.createLibrary(writer, "mine", "private", libPanel("up"))
	if rec := hs.do(otherWriter, http.MethodGet, "/library-panels/"+priv.ID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("other's get of a private one = %d", rec.Code)
	}
	if rec := hs.do(otherWriter, http.MethodPut, "/library-panels/"+priv.ID, map[string]any{"name": "mine", "cluster": "c1", "panel": libPanel("up"), "version": 1}); rec.Code != http.StatusNotFound {
		t.Fatalf("other's put of a private one = %d", rec.Code)
	}
	hs.rows.take()
	var list struct{ Items []librarySummary }
	_ = json.Unmarshal(hs.do(otherWriter, http.MethodGet, "/library-panels", nil).Body.Bytes(), &list)
	if len(list.Items) != 1 || list.Items[0].ID != lib.ID {
		t.Fatalf("other's list = %+v, want the shared one only", list.Items)
	}
	// another writer changes the content of a shared one, not its name
	rec = hs.do(otherWriter, http.MethodPut, "/library-panels/"+lib.ID, map[string]any{"name": "cpu", "cluster": "c1", "visibility": "shared", "panel": libPanel("up2"), "version": 1})
	if rec.Code != http.StatusOK {
		t.Fatalf("other's content change = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Action != ActionLibraryUpdate || row.ActorUserID != otherWriter.UserID {
		t.Fatalf("update row = %+v", row)
	}
	rec = hs.do(otherWriter, http.MethodPut, "/library-panels/"+lib.ID, map[string]any{"name": "renamed", "cluster": "c1", "visibility": "shared", "panel": libPanel("up2"), "version": 2})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("other's rename = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	// a save at another version is a conflict
	rec = hs.do(writer, http.MethodPut, "/library-panels/"+lib.ID, map[string]any{"name": "cpu", "cluster": "c1", "visibility": "shared", "panel": libPanel("up3"), "version": 1})
	if rec.Code != http.StatusConflict {
		t.Fatalf("stale put = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Error != errVersionConflict {
		t.Fatalf("conflict row = %+v", row)
	}
	// a name taken
	rec = hs.do(writer, http.MethodPost, "/library-panels", map[string]any{"name": "cpu", "cluster": "c1", "panel": libPanel("up")})
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate = %d", rec.Code)
	}
	// an invalid panel
	rec = hs.do(writer, http.MethodPost, "/library-panels", map[string]any{"name": "bad", "cluster": "c1", "panel": map[string]any{"kind": "nope"}})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"panel.kind"`) {
		t.Fatalf("bad kind = %d %s", rec.Code, rec.Body.String())
	}
}

func TestADashboardStoresTheLinkAndReadsTheLibraryPanelsContent(t *testing.T) {
	hs := newHarness(t)
	lib := hs.createLibrary(writer, "cpu", "shared", libPanel("up"))
	e := hs.create(writer, linkedDoc("web", lib.ID, "cpu-a", "cpu-b"), "shared")
	id := e.Dashboard.Metadata.ID
	// what is stored is the link and the kind alone
	stored := hs.store.rows[id].Doc.Spec.Panels["cpu-a"]
	if stored.Library == nil || stored.Library.ID != lib.ID || stored.Library.Name != "" || len(stored.Queries) != 0 || stored.Title != "" {
		t.Fatalf("stored panel = %+v", stored)
	}
	got := hs.get(writer, id).Dashboard.Spec.Panels["cpu-a"]
	if got.Library == nil || got.Library.Name != "cpu" || got.Library.Uses != 1 || got.Library.Version != 1 || len(got.Queries) != 1 || got.Queries[0].Expr != "up" {
		t.Fatalf("read panel = %+v / %+v", got, got.Library)
	}
	// a change of the library panel reaches every dashboard that uses it
	other := hs.create(writer, linkedDoc("web2", lib.ID, "cpu-c"), "shared")
	rec := hs.do(writer, http.MethodPut, "/library-panels/"+lib.ID, map[string]any{"name": "cpu", "cluster": "c1", "visibility": "shared", "panel": libPanel("up2"), "version": 1})
	if rec.Code != http.StatusOK {
		t.Fatalf("update = %d %s", rec.Code, rec.Body.String())
	}
	var upd libraryEnvelope
	_ = json.Unmarshal(rec.Body.Bytes(), &upd)
	if upd.Uses != 2 || upd.Version != 2 {
		t.Fatalf("updated library panel = %+v, want 2 uses at version 2", upd)
	}
	for _, d := range []string{id, other.Dashboard.Metadata.ID} {
		for _, p := range hs.get(writer, d).Dashboard.Spec.Panels {
			if p.Library != nil && (p.Queries[0].Expr != "up2" || p.Library.Uses != 2 || p.Library.Version != 2) {
				t.Fatalf("dashboard %s shows %+v", d, p)
			}
		}
	}
	// the uses list names the dashboards
	var uses struct {
		Uses  int
		Items []map[string]string
	}
	_ = json.Unmarshal(hs.do(writer, http.MethodGet, "/library-panels/"+lib.ID+"/uses", nil).Body.Bytes(), &uses)
	if uses.Uses != 2 || len(uses.Items) != 3 {
		t.Fatalf("uses = %+v", uses)
	}
}

func TestAnyNumberOfLinkedPanelsIsOneReadOfTheLibrary(t *testing.T) {
	hs := newHarness(t)
	a := hs.createLibrary(writer, "a", "shared", libPanel("up"))
	b := hs.createLibrary(writer, "b", "shared", libPanel("up"))
	d := linkedDoc("many", a.ID, "p1", "p2", "p3", "p4")
	d.Spec.Panels["p4"] = model.Panel{Kind: "timeseries", Library: &model.LibraryRef{ID: b.ID}}
	id := hs.create(writer, d, "shared").Dashboard.Metadata.ID
	before := hs.lib.reads
	hs.get(writer, id)
	if n := hs.lib.reads - before; n != 1 {
		t.Fatalf("a read of a dashboard with 4 linked panels made %d reads of the library, want 1", n)
	}
	before = hs.lib.reads
	hs.get(writer, hs.create(writer, doc("plain"), "shared").Dashboard.Metadata.ID)
	if n := hs.lib.reads - before; n != 0 {
		t.Fatalf("a dashboard with no linked panel read the library %d times", n)
	}
}

func TestAConnectionIsAuditedAtTheSaveThatMakesAndEndsIt(t *testing.T) {
	hs := newHarness(t)
	lib := hs.createLibrary(writer, "cpu", "shared", libPanel("up"))
	rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": linkedDoc("web", lib.ID, "cpu-a"), "visibility": "shared"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	var e envelope
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	rows := hs.rows.take()
	if got := actions(rows); len(got) != 2 || got[0] != ActionCreate+":success" || got[1] != ActionLibraryConnect+":success" {
		t.Fatalf("rows = %v", got)
	}
	if c := rows[1]; c.TargetType != "library_panel" || c.TargetID != lib.ID || field(t, c.After, "panel") != "cpu-a" || field(t, c.After, "dashboard_id") != e.Dashboard.Metadata.ID {
		t.Fatalf("connect row = %+v %s", c, c.After)
	}
	// a delete of the library panel in use is refused, with its row
	rec = hs.do(writer, http.MethodDelete, "/library-panels/"+lib.ID, nil)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), `"uses":1`) {
		t.Fatalf("delete in use = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Action != ActionLibraryDelete || row.Error != errInUse {
		t.Fatalf("refused delete row = %+v", row)
	}
	// unlinking: the dashboard is saved with the panel's own content, which ends the connection
	read := hs.get(writer, e.Dashboard.Metadata.ID)
	p := read.Dashboard.Spec.Panels["cpu-a"]
	p.Library = nil
	read.Dashboard.Spec.Panels["cpu-a"] = p
	if rec := hs.do(writer, http.MethodPut, "/"+e.Dashboard.Metadata.ID, map[string]any{"dashboard": read.Dashboard}); rec.Code != http.StatusOK {
		t.Fatalf("unlink = %d %s", rec.Code, rec.Body.String())
	}
	if got := actions(hs.rows.take()); len(got) != 2 || got[1] != ActionLibraryDisconnect+":success" {
		t.Fatalf("unlink rows = %v", got)
	}
	if kept := hs.store.rows[e.Dashboard.Metadata.ID].Doc.Spec.Panels["cpu-a"]; kept.Library != nil || len(kept.Queries) != 1 {
		t.Fatalf("the unlinked panel = %+v, want its own content", kept)
	}
	// now nothing uses it, and the delete goes through
	if rec := hs.do(writer, http.MethodDelete, "/library-panels/"+lib.ID, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d", rec.Code)
	}
	if got := actions(hs.rows.take()); len(got) != 1 || got[0] != ActionLibraryDelete+":success" {
		t.Fatalf("delete rows = %v", got)
	}
	// a delete of a dashboard ends its connections too
	lib2 := hs.createLibrary(writer, "mem", "shared", libPanel("up"))
	d2 := hs.create(writer, linkedDoc("web3", lib2.ID, "m"), "shared").Dashboard.Metadata.ID
	hs.rows.take()
	if rec := hs.do(writer, http.MethodDelete, "/"+d2, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("dashboard delete = %d", rec.Code)
	}
	if got := actions(hs.rows.take()); len(got) != 2 || got[1] != ActionLibraryDisconnect+":success" {
		t.Fatalf("dashboard delete rows = %v", got)
	}
}

func TestASaveOfADashboardChangesNoLibraryPanelByTheWay(t *testing.T) {
	hs := newHarness(t)
	lib := hs.createLibrary(writer, "cpu", "shared", libPanel("up"))
	id := hs.create(writer, linkedDoc("web", lib.ID, "cpu-a"), "shared").Dashboard.Metadata.ID
	read := hs.get(writer, id)
	p := read.Dashboard.Spec.Panels["cpu-a"]
	p.Queries[0].Expr = "changed"
	read.Dashboard.Spec.Panels["cpu-a"] = p
	rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": read.Dashboard})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "save the change to the library panel") {
		t.Fatalf("edit through the dashboard = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Result != audit.ResultFailure || row.Error != errInvalid {
		t.Fatalf("row = %+v", row)
	}
	// the dashboard's own repeat and show rule are its own
	read = hs.get(writer, id)
	p = read.Dashboard.Spec.Panels["cpu-a"]
	p.Show = &model.ShowRule{Visibility: model.ShowHidden, Conditions: []model.ShowCondition{{Kind: model.CondData, HasData: new(bool)}}}
	read.Dashboard.Spec.Panels["cpu-a"] = p
	if rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": read.Dashboard}); rec.Code != http.StatusOK {
		t.Fatalf("a show rule on a linked panel = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	// a content read before the library panel moved on is no edit
	rec = hs.do(writer, http.MethodPut, "/library-panels/"+lib.ID, map[string]any{"name": "cpu", "cluster": "c1", "visibility": "shared", "panel": libPanel("newer"), "version": 1})
	if rec.Code != http.StatusOK {
		t.Fatalf("library update = %d", rec.Code)
	}
	hs.rows.take()
	stale := hs.get(writer, id)
	sp := stale.Dashboard.Spec.Panels["cpu-a"]
	sp.Library.Version = 1
	sp.Queries[0].Expr = "up"
	stale.Dashboard.Spec.Panels["cpu-a"] = sp
	if rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": stale.Dashboard}); rec.Code != http.StatusOK {
		t.Fatalf("a stale read saved = %d %s", rec.Code, rec.Body.String())
	}
	if hs.get(writer, id).Dashboard.Spec.Panels["cpu-a"].Queries[0].Expr != "newer" {
		t.Fatal("a stale save changed the library panel's content")
	}
}

func TestADashboardCannotUseALibraryPanelItMayNotReadOrThatIsNotThere(t *testing.T) {
	hs := newHarness(t)
	priv := hs.createLibrary(writer, "mine", "private", libPanel("up"))
	rec := hs.do(otherWriter, http.MethodPost, "/", map[string]any{"dashboard": linkedDoc("web", priv.ID, "p")})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "no library panel you may use has this id") {
		t.Fatalf("link to another's private one = %d %s", rec.Code, rec.Body.String())
	}
	rec = hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": linkedDoc("web", "00000000-0000-4000-8000-0000000000ff", "p")})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("link to none = %d %s", rec.Code, rec.Body.String())
	}
	rec = hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": linkedDoc("web", "not-a-uuid", "p")})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "libraryPanel.id") {
		t.Fatalf("link to a non-id = %d %s", rec.Code, rec.Body.String())
	}
}

func TestAnImportLinksGrafanaLibraryPanelsByUIDAndWarnsOfTheOthers(t *testing.T) {
	hs := newHarness(t)
	raw, err := os.ReadFile("../importer/grafana/testdata/library-panels.json")
	if err != nil {
		t.Fatal(err)
	}
	rec := hs.do(writer, http.MethodPost, "/library-panels", map[string]any{"name": "CPU by pod", "uid": "lib-cpu", "cluster": "c1", "visibility": "shared", "panel": libPanel("up")})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	rec = hs.do(writer, http.MethodPost, "/import/preview", map[string]any{"grafana": json.RawMessage(raw), "cluster": "c1"})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "linked to library panel") || !strings.Contains(rec.Body.String(), "lib-mem") {
		t.Fatalf("preview = %d %s", rec.Code, rec.Body.String())
	}
	rec = hs.do(writer, http.MethodPost, "/import", map[string]any{"grafana": json.RawMessage(raw), "cluster": "c1"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import = %d %s", rec.Code, rec.Body.String())
	}
	var answer struct {
		Dashboard model.Dashboard
		Report    importReport
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &answer)
	linked, warned := 0, false
	for _, p := range answer.Dashboard.Spec.Panels {
		if p.Library != nil {
			linked++
			if p.Library.Name != "CPU by pod" || len(p.Queries) != 1 || p.Queries[0].Expr != "up" {
				t.Fatalf("a linked panel = %+v", p)
			}
		}
	}
	for _, f := range answer.Report.Adjusted {
		if strings.Contains(f.Reason, "lib-mem") && strings.Contains(f.Reason, "not in this Kubeast's library") {
			warned = true
		}
	}
	if linked == 0 || !warned {
		t.Fatalf("linked %d panels, warned of the missing one %v: %+v", linked, warned, answer.Report.Adjusted)
	}
	got := actions(hs.rows.take())
	if len(got) < 2 || got[0] != ActionImport+":success" || got[1] != ActionLibraryConnect+":success" {
		t.Fatalf("rows = %v", got)
	}
}

func TestAnExportWritesALinkedPanelAsAPlainOneAndSaysSo(t *testing.T) {
	hs := newHarness(t)
	lib := hs.createLibrary(writer, "cpu", "shared", libPanel("up"))
	id := hs.create(writer, linkedDoc("web", lib.ID, "cpu-a"), "shared").Dashboard.Metadata.ID
	rec := hs.do(writer, http.MethodGet, "/"+id+"/export", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `\"expr\":\"up\"`) && !strings.Contains(rec.Body.String(), `"expr":"up"`) {
		t.Fatalf("export = %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "not linked to a library panel") {
		t.Fatalf("the report does not say the copy is unlinked: %s", rec.Body.String())
	}
}

var _ = store.Shared

// A save that renames to what another has says name_taken, as a create does.
func TestASaveThatNamesWhatAnotherHasAnswersItsCode(t *testing.T) {
	hs := newHarness(t)
	hs.create(writer, doc("web"), "private")
	api := hs.create(writer, doc("api"), "private").Dashboard
	api.Metadata.Name = "web"
	hs.createLibrary(writer, "cpu", "private", libPanel("up"))
	lib := hs.createLibrary(writer, "mem", "private", libPanel("up"))
	hs.createVariable(writer, "job", "c1", "private")
	other := hs.createVariable(writer, "pod", "c1", "private")
	hs.playlist(writer, map[string]any{"name": "wall", "cluster": "c1", "dashboards": []string{}})
	pl := hs.playlist(writer, map[string]any{"name": "desk", "cluster": "c1", "dashboards": []string{}})
	rename := variableReq("job", "c1", "private", queryVariable("up"))
	rename["version"] = 1
	for path, body := range map[string]any{
		"/" + api.Metadata.ID:            map[string]any{"dashboard": api},
		"/library-panels/" + lib.ID:      map[string]any{"name": "cpu", "cluster": "c1", "visibility": "private", "panel": libPanel("up"), "version": 1},
		"/library-variables/" + other.ID: rename,
		"/playlists/" + pl.ID:            map[string]any{"name": "wall", "cluster": "c1", "visibility": "private", "dashboards": []string{}, "version": 1},
	} {
		if rec := hs.do(writer, http.MethodPut, path, body); rec.Code != http.StatusConflict || codeOf(rec) != errNameTaken {
			t.Errorf("%s = %d %s", path, rec.Code, rec.Body.String())
		}
	}
}

func TestALinkedPanelTakesTheLinesOfItsOwnCopyOutOfTheReport(t *testing.T) {
	hs := newHarness(t)
	rec := hs.do(writer, http.MethodPost, "/library-panels", map[string]any{"name": "logs", "uid": "lib-logs", "cluster": "c1", "visibility": "shared",
		"panel": model.Panel{Title: "L", Kind: "logs", Queries: []model.Query{{RefID: "A", Store: model.StoreLoki, Expr: `{app="a"}`}}}})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	raw := `{"title": "d", "schemaVersion": 42, "panels": [{"id": 1, "type": "logs", "title": "L", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8},
		"libraryPanel": {"uid": "lib-logs", "name": "logs"}, "options": {"madeUp": 1}},
		{"id": 2, "type": "status-history", "title": "s", "gridPos": {"x": 12, "y": 0, "w": 12, "h": 8}}]}`
	rec = hs.do(writer, http.MethodPost, "/import/preview", map[string]any{"grafana": json.RawMessage(raw), "cluster": "c1"})
	var answer struct{ Report importReport }
	_ = json.Unmarshal(rec.Body.Bytes(), &answer)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "linked to library panel") {
		t.Fatalf("preview = %d %s", rec.Code, rec.Body.String())
	}
	// the answer's dashboard holds the source file whole, so only the report is looked at
	own := func(f grafana.Finding) bool { return strings.HasPrefix(f.Path, "panels.p1.options") }
	if slices.ContainsFunc(answer.Report.Filled, own) || slices.ContainsFunc(answer.Report.Unsupported, own) {
		t.Errorf("the report still speaks of the panel's own copy: %+v", answer.Report)
	}
	// a line under the copy's ext goes too, and another panel's stays
	ofCopy := func(f grafana.Finding) bool { return strings.HasPrefix(f.Path, "panels.p1.") }
	if slices.ContainsFunc(answer.Report.Filled, ofCopy) || !slices.ContainsFunc(answer.Report.Filled, func(f grafana.Finding) bool { return strings.HasPrefix(f.Path, "panels.p2.") }) {
		t.Errorf("the filled lines of the linked copy stay, or the others went: %+v", answer.Report.Filled)
	}
}

// What the report says is not drawn goes with the copy too.
func TestALinkedCanvasTakesWhatIsNotDrawnOfItsOwnCopyOutOfTheReport(t *testing.T) {
	hs := newHarness(t)
	rec := hs.do(writer, http.MethodPost, "/library-panels", map[string]any{"name": "canvas", "uid": "lib-canvas", "cluster": "c1", "visibility": "shared",
		"panel": model.Panel{Title: "L", Kind: "canvas"}})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	raw := `{"title": "d", "schemaVersion": 42, "panels": [{"id": 1, "type": "canvas", "title": "L", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8},
		"libraryPanel": {"uid": "lib-canvas", "name": "canvas"}, "options": {"root": {"elements": [{"type": "rectangle", "name": "a", "constraint": {"horizontal": "right"}}]}}}]}`
	rec = hs.do(writer, http.MethodPost, "/import/preview", map[string]any{"grafana": json.RawMessage(raw), "cluster": "c1"})
	var answer struct{ Report importReport }
	_ = json.Unmarshal(rec.Body.Bytes(), &answer)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "linked to library panel") {
		t.Fatalf("preview = %d %s", rec.Code, rec.Body.String())
	}
	if slices.ContainsFunc(answer.Report.Unsupported, func(f grafana.Finding) bool { return strings.Contains(f.Reason, "canvas element constraints") }) {
		t.Errorf("the report still speaks of the panel's own copy: %+v", answer.Report.Unsupported)
	}
}

// What the report says is not drawn goes with the copy too.
func TestALinkedPanelTakesWhatIsNotDrawnOfItsOwnCopyOutOfTheReport(t *testing.T) {
	hs := newHarness(t)
	rec := hs.do(writer, http.MethodPost, "/library-panels", map[string]any{"name": "note", "uid": "lib-note", "cluster": "c1", "visibility": "shared",
		"panel": model.Panel{Title: "L", Kind: "text", Options: json.RawMessage(`{"mode": "markdown", "content": "a"}`)}})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	raw := `{"title": "d", "schemaVersion": 42, "panels": [{"id": 1, "type": "text", "title": "L", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8},
		"libraryPanel": {"uid": "lib-note", "name": "note"}, "options": {"mode": "html", "content": "a"}}]}`
	rec = hs.do(writer, http.MethodPost, "/import/preview", map[string]any{"grafana": json.RawMessage(raw), "cluster": "c1"})
	var answer struct{ Report importReport }
	_ = json.Unmarshal(rec.Body.Bytes(), &answer)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "linked to library panel") {
		t.Fatalf("preview = %d %s", rec.Code, rec.Body.String())
	}
	if slices.ContainsFunc(answer.Report.Unsupported, func(f grafana.Finding) bool { return strings.Contains(f.Reason, "not drawn yet") }) {
		t.Errorf("the report still speaks of the panel's own copy: %+v", answer.Report.Unsupported)
	}
}
