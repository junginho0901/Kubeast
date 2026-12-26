package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

func linkTo(name string, v variableEnvelope) model.Variable {
	return model.Variable{Name: name, Kind: v.Variable.Kind, Library: &model.VariableRef{ID: v.ID}}
}

func withVariables(d model.Dashboard, vars ...model.Variable) model.Dashboard {
	d.Spec.Variables = vars
	return d
}

func (hs *harness) makeVariable(p auditPerson, name, cluster, visibility string, v model.Variable) variableEnvelope {
	hs.t.Helper()
	rec := hs.do(p, http.MethodPost, "/library-variables", variableReq(name, cluster, visibility, v))
	if rec.Code != http.StatusCreated {
		hs.t.Fatalf("create library variable = %d %s", rec.Code, rec.Body.String())
	}
	var e variableEnvelope
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
		hs.t.Fatal(err)
	}
	hs.rows.take()
	return e
}

func (hs *harness) stored(id string) model.Dashboard {
	hs.t.Helper()
	d, err := hs.store.Get(context.Background(), id)
	if err != nil {
		hs.t.Fatal(err)
	}
	return d.Doc
}

// linkOnly fails unless the stored variable is its link and what is the dashboard's own.
func linkOnly(t *testing.T, v model.Variable, lib variableEnvelope) {
	t.Helper()
	if v.Library == nil || *v.Library != (model.VariableRef{ID: lib.ID}) || v.Query != nil || v.Store != "" || v.Source != "" || v.Ext != nil {
		t.Fatalf("stored variable = %+v, link = %+v", v, v.Library)
	}
}

func actionsOf(t *testing.T, rows []audit.Record) []string {
	t.Helper()
	var out []string
	for _, r := range rows {
		out = append(out, r.Action)
	}
	return out
}

func TestALinkedVariableIsStoredAsItsLinkAndReadFilled(t *testing.T) {
	hs := newHarness(t)
	lib := hs.makeVariable(writer, "job", "c1", "shared", queryVariable("up"))
	rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": withVariables(doc("web"), linkTo("job", lib)), "visibility": "shared"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	made := readEnvelope(t, rec.Body.Bytes())
	id := made.Dashboard.Metadata.ID
	got := made.Dashboard.Spec.Variables[0]
	if got.Query == nil || got.Query.Expr != "up" || *got.Library != (model.VariableRef{ID: lib.ID, Name: "job", Version: 1}) {
		t.Fatalf("create answered %+v %+v", got, got.Library)
	}
	linkOnly(t, hs.stored(id).Spec.Variables[0], lib)
	rows := hs.rows.take()
	if !slices.Contains(actionsOf(t, rows), ActionVariableConnect) {
		t.Fatalf("rows = %v", actionsOf(t, rows))
	}

	// the screen sends back what it read: with another title the link stays
	e := hs.get(writer, id)
	e.Dashboard.Metadata.Title = "Renamed"
	recPut, after := hs.put(writer, e.Dashboard, "shared")
	if recPut.Code != http.StatusOK || after.Dashboard.Spec.Variables[0].Query.Expr != "up" {
		t.Fatalf("unchanged round trip = %d %s", recPut.Code, recPut.Body.String())
	}
	linkOnly(t, hs.stored(id).Spec.Variables[0], lib)

	// a definition edited in that editor is refused, not dropped
	e = hs.get(writer, id)
	e.Dashboard.Spec.Variables[0].Query.Expr = "edited"
	recPut, _ = hs.put(writer, e.Dashboard, "shared")
	if recPut.Code != http.StatusBadRequest || !strings.Contains(recPut.Body.String(), "differs from library variable") {
		t.Fatalf("edited definition = %d %s", recPut.Code, recPut.Body.String())
	}
	linkOnly(t, hs.stored(id).Spec.Variables[0], lib)

	// a PATCH that names the title alone keeps the link
	recPatch, _ := hs.patchDoc(writer, id, map[string]any{"version": hs.stored(id).Metadata.Version,
		"operations": operations(t, `[{"op":"replace","path":"/metadata/title","value":"Patched"}]`)})
	if recPatch.Code != http.StatusOK {
		t.Fatalf("patch = %d %s", recPatch.Code, recPatch.Body.String())
	}
	linkOnly(t, hs.stored(id).Spec.Variables[0], lib)

	// read before the library changed: the link stays and the old definition sent is not taken
	stale := hs.get(writer, id)
	up := variableReq("job", "c1", "shared", queryVariable("up2"))
	up["version"] = 1
	if rec := hs.do(writer, http.MethodPut, "/library-variables/"+lib.ID, up); rec.Code != http.StatusOK {
		t.Fatalf("library update = %d %s", rec.Code, rec.Body.String())
	}
	recPut, after = hs.put(writer, stale.Dashboard, "shared")
	if recPut.Code != http.StatusOK || after.Dashboard.Spec.Variables[0].Query.Expr != "up2" {
		t.Fatalf("stale round trip = %d %s", recPut.Code, recPut.Body.String())
	}
	linkOnly(t, hs.stored(id).Spec.Variables[0], lib)

	// the summary view of the AI and the export say what the variable is
	summary := hs.do(writer, http.MethodGet, "/"+id+"?view=summary", nil)
	if summary.Code != http.StatusOK || !strings.Contains(summary.Body.String(), `"libraryVariable":{"id":"`+lib.ID) {
		t.Fatalf("summary = %d %s", summary.Code, summary.Body.String())
	}
	exp, _ := hs.export(writer, id, "classic")
	if exp.Code != http.StatusOK || !strings.Contains(exp.Body.String(), "written as a plain variable") || !strings.Contains(exp.Body.String(), "up2") {
		t.Fatalf("export = %d %s", exp.Code, exp.Body.String())
	}

	// taking the link off keeps the definition as the dashboard's own
	hs.rows.take()
	e = hs.get(writer, id)
	e.Dashboard.Spec.Variables[0].Library = nil
	if rec, _ := hs.put(writer, e.Dashboard, "shared"); rec.Code != http.StatusOK {
		t.Fatalf("unlink = %d %s", rec.Code, rec.Body.String())
	}
	if v := hs.stored(id).Spec.Variables[0]; v.Library != nil || v.Query == nil || v.Query.Expr != "up2" {
		t.Fatalf("unlinked = %+v", v)
	}
	if rows := hs.rows.take(); !slices.Contains(actionsOf(t, rows), ActionVariableDisconnect) {
		t.Fatalf("rows = %v", actionsOf(t, rows))
	}
}

func TestOnlyALibraryVariableThePersonMayUseIsLinked(t *testing.T) {
	hs := newHarness(t)
	theirs := hs.makeVariable(otherWriter, "theirs", "c1", "private", queryVariable("up"))
	mine := hs.makeVariable(writer, "mine", "c1", "private", queryVariable("up"))
	far := hs.makeVariable(admin, "far", "c2", "shared", queryVariable("up"))
	try := func(p auditPerson, visibility string, v model.Variable) (int, string) {
		rec := hs.do(p, http.MethodPost, "/", map[string]any{"dashboard": withVariables(doc("web"), v), "visibility": visibility})
		return rec.Code, rec.Body.String()
	}
	const path = "spec.variables[0].libraryVariable.id"
	gone := variableEnvelope{ID: "00000000-0000-4000-9000-000000000000", Variable: queryVariable("up")}
	for name, v := range map[string]variableEnvelope{"another person's private one": theirs, "of no id": gone, "of a cluster not read": far} {
		code, body := try(writer, "private", linkTo("job", v))
		t.Log(name)
		refused(t, code, body, path, noVariableForLink)
		if strings.Contains(body, "theirs") || strings.Contains(body, "far") {
			t.Errorf("%s: the refusal names it: %s", name, body)
		}
	}
	if code, body := try(writer, "shared", linkTo("job", mine)); code != http.StatusBadRequest || !strings.Contains(body, "is private") {
		t.Fatalf("own private on a shared dashboard = %d %s", code, body)
	}
	if code, body := try(writer, "private", linkTo("job", mine)); code != http.StatusCreated {
		t.Fatalf("own private on a private dashboard = %d %s", code, body)
	}
	if code, body := try(admin, "shared", linkTo("job", far)); code != http.StatusBadRequest || !strings.Contains(body, "of its own cluster") {
		t.Fatalf("another cluster = %d %s", code, body)
	}
}

func TestAVariableOfEveryClusterStaysWithItsDashboard(t *testing.T) {
	hs := newHarness(t)
	all := hs.makeVariable(admin, "everywhere", "*", "shared", queryVariable("up"))
	made := hs.create(admin, withVariables(doc("web"), linkTo("job", all)), "shared")
	id := made.Dashboard.Metadata.ID

	// who reads the dashboard reads it filled, and keeps the link with a change of their own
	e := hs.get(writer, id)
	if v := e.Dashboard.Spec.Variables[0]; v.Query == nil || v.Library.Missing {
		t.Fatalf("read = %+v %+v", v, v.Library)
	}
	e.Dashboard.Metadata.Title = "Renamed"
	if rec, _ := hs.put(writer, e.Dashboard, "shared"); rec.Code != http.StatusOK {
		t.Fatalf("kept link = %d %s", rec.Code, rec.Body.String())
	}
	linkOnly(t, hs.stored(id).Spec.Variables[0], all)

	// a copy is a new link, refused in the words for no such id
	rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": withVariables(doc("copy"), linkTo("job", all)), "visibility": "shared"})
	refused(t, rec.Code, rec.Body.String(), "spec.variables[0].libraryVariable.id", noVariableForLink)

	// after an unlink the old version does not fill it for who may not read it
	e = hs.get(writer, id)
	e.Dashboard.Spec.Variables = nil
	if rec, _ := hs.put(writer, e.Dashboard, "shared"); rec.Code != http.StatusOK {
		t.Fatalf("remove = %d %s", rec.Code, rec.Body.String())
	}
	old := hs.do(writer, http.MethodGet, "/"+id+"/versions/1", nil)
	v := readEnvelope(t, old.Body.Bytes()).Dashboard.Spec.Variables[0]
	if old.Code != http.StatusOK || v.Query != nil || v.Library == nil || !v.Library.Missing || v.Library.Name != "" {
		t.Fatalf("old version = %d %s", old.Code, old.Body.String())
	}
	if v := readEnvelope(t, hs.do(admin, http.MethodGet, "/"+id+"/versions/1", nil).Body.Bytes()).Dashboard.Spec.Variables[0]; v.Query == nil {
		t.Fatalf("the admin's old version = %+v", v)
	}
}

func TestANewLinkNeedsWhatItReadsAndCounts(t *testing.T) {
	hs := newHarness(t)
	reading := hs.makeVariable(writer, "pod", "c1", "shared", queryVariable(`up{namespace="$ns"}`))
	ns := model.Variable{Name: "ns", Kind: model.VarCustom, Options: []model.VariableOption{{Value: "a"}}}
	made := 0
	try := func(vars ...model.Variable) (int, string) {
		made++
		rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": withVariables(doc(fmt.Sprintf("web%d", made)), vars...), "visibility": "shared"})
		return rec.Code, rec.Body.String()
	}
	for name, vars := range map[string][]model.Variable{"without it": {linkTo("pod", reading)}, "below": {linkTo("pod", reading), ns}} {
		if code, body := try(vars...); code != http.StatusBadRequest || !strings.Contains(body, "it reads $ns") {
			t.Fatalf("%s = %d %s", name, code, body)
		}
	}
	if code, body := try(ns, linkTo("pod", reading)); code != http.StatusCreated {
		t.Fatalf("above = %d %s", code, body)
	}

	plain := hs.makeVariable(writer, "job", "c1", "shared", queryVariable("up"))
	links := func(n int) []model.Variable {
		var out []model.Variable
		for i := range n {
			out = append(out, linkTo(fmt.Sprintf("v%d", i), plain))
		}
		return out
	}
	if code, body := try(links(maxVariableLinks + 1)...); code != http.StatusBadRequest || !strings.Contains(body, "at most 20 library variables") {
		t.Fatalf("21 links = %d %s", code, body)
	}
	if code, body := try(links(maxVariableLinks)...); code != http.StatusCreated {
		t.Fatalf("20 links = %d %s", code, body)
	}
}

func TestWhatLinkedVariablesAddToAReadFitsABody(t *testing.T) {
	hs := newHarness(t)
	big := model.Variable{Kind: model.VarCustom, Options: []model.VariableOption{{Value: "a"}},
		Ext: map[string]json.RawMessage{"x": json.RawMessage("[" + strings.Repeat("0,", 6999) + "0]")}}
	lib := hs.makeVariable(writer, "big", "c1", "shared", big)
	var vars []model.Variable
	for i := range 15 {
		vars = append(vars, linkTo(fmt.Sprintf("v%d", i), lib))
	}
	rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": withVariables(doc("web"), vars...), "visibility": "shared"})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "JSON values together") {
		t.Fatalf("15 links of 7000 values = %d %s", rec.Code, rec.Body.String())
	}
}

func TestARestoreBringsTheLinkBack(t *testing.T) {
	hs := newHarness(t)
	lib := hs.makeVariable(writer, "job", "c1", "shared", queryVariable("up"))
	id := hs.create(writer, withVariables(doc("web"), linkTo("job", lib)), "shared").Dashboard.Metadata.ID
	e := hs.get(writer, id)
	e.Dashboard.Spec.Variables = nil
	if rec, _ := hs.put(writer, e.Dashboard, "shared"); rec.Code != http.StatusOK {
		t.Fatalf("remove = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	rec := hs.do(writer, http.MethodPost, "/"+id+"/versions/1/restore", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("restore = %d %s", rec.Code, rec.Body.String())
	}
	linkOnly(t, hs.stored(id).Spec.Variables[0], lib)
	if rows := hs.rows.take(); !slices.Contains(actionsOf(t, rows), ActionVariableConnect) {
		t.Fatalf("rows = %v", actionsOf(t, rows))
	}
}

func TestALinkedSourceAndClusterAreCheckedAsFilled(t *testing.T) {
	hs := reachHarness(t)
	far := queryVariable("up")
	far.Source = "far"
	stored := hs.makeVariable(reaches, "job", "c1", "shared", far)
	made := hs.create(reaches, withVariables(doc("web"), linkTo("job", stored)), "shared")

	// the source was on the stored dashboard: a title change by who may not read it passes
	e := hs.get(noPods, made.Dashboard.Metadata.ID)
	e.Dashboard.Metadata.Title = "Renamed"
	if rec, _ := hs.put(noPods, e.Dashboard, "shared"); rec.Code != http.StatusOK {
		t.Fatalf("kept source = %d %s", rec.Code, rec.Body.String())
	}
	rec := hs.do(noPods, http.MethodPost, "/", map[string]any{"dashboard": withVariables(doc("new"), linkTo("job", stored)), "visibility": "shared"})
	refused(t, rec.Code, rec.Body.String(), "spec.variables[0].source", unreadableStore)
	added := hs.create(noPods, doc("plain"), "shared").Dashboard
	added.Spec.Variables = []model.Variable{linkTo("job", stored)}
	rec, _ = hs.put(noPods, added, "shared")
	refused(t, rec.Code, rec.Body.String(), "spec.variables[0].source", unreadableStore)

	// a cluster variable's picked value is held to what the filled variable lists
	listed := model.Variable{Kind: model.VarCluster, Ext: map[string]json.RawMessage{"datasource.query": json.RawMessage(`"prometheus"`)}}
	for name, c := range map[string]struct {
		v       model.Variable
		current string
		code    int
	}{
		"a data source's default": {listed, `{"value":"default"}`, http.StatusCreated},
		"a cluster not read":      {model.Variable{Kind: model.VarCluster}, `{"value":"c2"}`, http.StatusBadRequest},
	} {
		lib := hs.makeVariable(reaches, "cluster"+fmt.Sprint(c.code), "c1", "shared", c.v)
		link := linkTo("cluster", lib)
		link.Current = json.RawMessage(c.current)
		rec := hs.do(reaches, http.MethodPost, "/", map[string]any{"dashboard": withVariables(doc("c"+fmt.Sprint(c.code)), link), "visibility": "shared"})
		if rec.Code != c.code {
			t.Errorf("%s = %d %s, want %d", name, rec.Code, rec.Body.String(), c.code)
		}
	}
}
