package api

import (
	"encoding/json"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// itemIn creates writer's shared library item of the route path in folder and gives its id.
func (hs *harness) itemIn(path, folder, name string, extra map[string]any) string {
	hs.t.Helper()
	body := map[string]any{"name": name, "folder": folder, "cluster": "c1", "visibility": "shared"}
	for k, v := range extra {
		body[k] = v
	}
	rec := hs.do(writer, http.MethodPost, path, body)
	var out struct{ ID string }
	if rec.Code != http.StatusCreated || json.Unmarshal(rec.Body.Bytes(), &out) != nil {
		hs.t.Fatalf("create in %q = %d %s", folder, rec.Code, rec.Body.String())
	}
	hs.rows.take()
	return out.ID
}

func (hs *harness) putItem(p auth.TokenPayload, path, id, folder string, content map[string]any, confirm bool) (int, string) {
	hs.t.Helper()
	read := hs.do(writer, http.MethodGet, path+"/"+id, nil)
	var body map[string]any
	if read.Code != http.StatusOK || json.Unmarshal(read.Body.Bytes(), &body) != nil {
		hs.t.Fatalf("read before a change = %d %s", read.Code, read.Body.String())
	}
	send := map[string]any{"name": body["name"], "cluster": body["cluster"], "visibility": body["visibility"], "folder": folder, "version": body["version"]}
	for k, v := range content {
		send[k] = v
	}
	if confirm {
		send["confirm_widen"] = true
	}
	rec := hs.do(p, http.MethodPut, path+"/"+id, send)
	return rec.Code, codeOf(rec)
}

// What the dashboard no longer links is not read through its older versions by one the list leaves out.
func TestFoldersAnOldVersionShowsNoUnlinkedItemTheReaderCannotFind(t *testing.T) {
	hs := newHarness(t)
	lib := hs.itemIn("/library-panels", "team", "cpu", map[string]any{"panel": libPanel("up")})
	vars := hs.itemIn("/library-variables", "team", "job", map[string]any{"variable": queryVariable("up")})
	d := linkedDoc("board", lib, "lp")
	d.Spec.Variables = []model.Variable{{Name: "job", Kind: model.VarQuery, Library: &model.VariableRef{ID: vars}}}
	board := hs.create(writer, d, "shared").Dashboard.Metadata.ID
	now, _ := hs.read(writer, board)
	next := now.Dashboard
	next.Spec.Variables = nil
	delete(next.Spec.Panels, "lp")
	next.Spec.Layout.Items = slices.DeleteFunc(next.Spec.Layout.Items, func(i model.LayoutItem) bool { return i.Panel == "lp" })
	if rec, _ := hs.put(writer, next, "shared"); rec.Code != http.StatusOK {
		t.Fatalf("unlink = %d %s", rec.Code, rec.Body.String())
	}
	version := func(p auth.TokenPayload) model.Dashboard {
		rec := hs.do(p, http.MethodGet, "/"+board+"/versions/1", nil)
		var out struct{ Dashboard model.Dashboard }
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil {
			t.Fatalf("version = %d %s", rec.Code, rec.Body.String())
		}
		return out.Dashboard
	}
	if got := version(otherWriter); got.Spec.Panels["lp"].Library.Missing || got.Spec.Variables[0].Query == nil {
		t.Fatalf("with no list the version reads %+v", got.Spec)
	}
	hs.list("team", "user "+writer.UserID+" edit")
	if got := version(otherWriter); !got.Spec.Panels["lp"].Library.Missing || len(got.Spec.Panels["lp"].Queries) != 0 ||
		!got.Spec.Variables[0].Library.Missing || got.Spec.Variables[0].Query != nil {
		t.Errorf("outside the list the version reads %+v", got.Spec)
	}
	if got := version(writer); len(got.Spec.Panels["lp"].Queries) != 1 || got.Spec.Variables[0].Query == nil {
		t.Errorf("in the list the version reads %+v", got.Spec)
	}
}

// A copy of a linked panel on the same dashboard is saved by one who cannot find the library panel.
func TestFoldersACopyOfALinkedPanelIsNotANewLink(t *testing.T) {
	hs := newHarness(t)
	lib := hs.itemIn("/library-panels", "team", "cpu", map[string]any{"panel": libPanel("up")})
	board := hs.create(writer, linkedDoc("board", lib, "lp"), "shared").Dashboard.Metadata.ID
	hs.list("team", "user "+writer.UserID+" edit")
	read, _ := hs.read(otherWriter, board)
	next := read.Dashboard
	next.Spec.Panels["lp2"] = next.Spec.Panels["lp"]
	next.Spec.Layout.Items = append(next.Spec.Layout.Items, model.LayoutItem{Panel: "lp2", X: 0, Y: 100, W: 12, H: 8})
	if rec, _ := hs.put(otherWriter, next, "shared"); rec.Code != http.StatusOK {
		t.Fatalf("a copy of a linked panel = %d %s", rec.Code, rec.Body.String())
	}
	// into another dashboard it is a new link
	if rec := hs.do(otherWriter, http.MethodPost, "/", map[string]any{"dashboard": linkedDoc("other", lib, "lp"), "visibility": "shared"}); rec.Code != http.StatusBadRequest {
		t.Errorf("a new link = %d %s", rec.Code, rec.Body.String())
	}
}

func TestFoldersAListNarrowsTheLibraryAndEmptiesNoDashboard(t *testing.T) {
	hs := newHarness(t)
	panel := map[string]any{"panel": libPanel("up")}
	variable := map[string]any{"variable": queryVariable("up")}
	lib := hs.itemIn("/library-panels", "team", "cpu", panel)
	vars := hs.itemIn("/library-variables", "team", "job", map[string]any{"uid": "job-uid", "variable": queryVariable("up")})

	d := linkedDoc("board", lib, "lp")
	d.Spec.Variables = []model.Variable{{Name: "job", Kind: model.VarQuery, Library: &model.VariableRef{ID: vars}}}
	board := hs.create(writer, d, "shared").Dashboard.Metadata.ID
	list := hs.list("team", "user "+writer.UserID+" edit")
	out := otherWriter

	// what the dashboard links stays filled for one the list leaves out, and they still rename it
	e, code := hs.read(out, board)
	if code != http.StatusOK || len(e.Dashboard.Spec.Panels["lp"].Queries) != 1 || e.Dashboard.Spec.Variables[0].Query == nil {
		t.Fatalf("outside the list the dashboard reads %d %+v", code, e.Dashboard.Spec)
	}
	rec := hs.do(out, http.MethodPatch, "/"+board, map[string]any{"version": e.Dashboard.Metadata.Version,
		"operations": []any{map[string]any{"op": "replace", "path": "/metadata/title", "value": "renamed"}}})
	if rec.Code != http.StatusOK {
		t.Errorf("patch outside the list = %d %s", rec.Code, rec.Body.String())
	}

	// but they neither find the items nor link them anew
	for path, id := range map[string]string{"/library-panels": lib, "/library-variables": vars} {
		for _, call := range []struct{ method, path string }{{http.MethodGet, path + "/" + id}, {http.MethodGet, path + "/" + id + "/uses"},
			{http.MethodDelete, path + "/" + id}, {http.MethodPut, path + "/" + id}} {
			if rec := hs.do(out, call.method, call.path, map[string]any{}); rec.Code != http.StatusNotFound {
				t.Errorf("%s %s outside the list = %d %s", call.method, call.path, rec.Code, rec.Body.String())
			}
		}
		if rec := hs.do(out, http.MethodGet, path, nil); strings.Contains(rec.Body.String(), id) {
			t.Errorf("%s lists it outside the list: %s", path, rec.Body.String())
		}
		for who, p := range map[string]auth.TokenPayload{"one of the list": writer, "the administrator": admin} {
			if rec := hs.do(p, http.MethodGet, path+"/"+id, nil); rec.Code != http.StatusOK {
				t.Errorf("%s reads %s = %d", who, path, rec.Code)
			}
		}
	}
	for name, doc := range map[string]model.Dashboard{"panel": linkedDoc("new-a", lib, "lp"), "variable": {}} {
		if name == "variable" {
			doc = linkedDoc("new-b", lib)
			doc.Spec.Variables = d.Spec.Variables
		}
		rec := hs.do(out, http.MethodPost, "/", map[string]any{"dashboard": doc, "visibility": "private"})
		if rec.Code != http.StatusBadRequest {
			t.Errorf("a new link of the %s outside the list = %d %s", name, rec.Code, rec.Body.String())
		}
	}

	// putting an item into the folder asks its edit, and a shared variable of the same uid is still refused
	for path, extra := range map[string]map[string]any{"/library-panels": panel, "/library-variables": variable} {
		body := map[string]any{"name": "theirs", "folder": "team", "cluster": "c1", "visibility": "shared"}
		for k, v := range extra {
			body[k] = v
		}
		if rec := hs.do(out, http.MethodPost, path, body); rec.Code != http.StatusForbidden || codeOf(rec) != errFolder {
			t.Errorf("%s into the folder = %d %s", path, rec.Code, rec.Body.String())
		}
	}
	if rec := hs.do(out, http.MethodPost, "/library-variables", map[string]any{"name": "other", "uid": "job-uid", "cluster": "c1",
		"visibility": "shared", "variable": queryVariable("up")}); rec.Code != http.StatusConflict {
		t.Errorf("the uid of a narrowed variable = %d %s", rec.Code, rec.Body.String())
	}

	// the folder's window counts the dashboards outside it that link its items
	rec = hs.do(admin, http.MethodGet, "/folders/"+list, nil)
	var f folderEnvelope
	if json.Unmarshal(rec.Body.Bytes(), &f) != nil || f.LinksOutside == nil || *f.LinksOutside != 1 {
		t.Errorf("links outside = %s", rec.Body.String())
	}

	// only the owner moves an item out of the narrowed list, with their yes
	for path, c := range map[string]struct {
		id      string
		content map[string]any
	}{"/library-panels": {lib, panel}, "/library-variables": {vars, variable}} {
		if status, code := hs.putItem(admin, path, c.id, "free", c.content, true); status != http.StatusForbidden {
			t.Errorf("%s: the administrator moves it out = %d %s", path, status, code)
		}
		if status, code := hs.putItem(writer, path, c.id, "free", c.content, false); status != http.StatusConflict || code != errWidens {
			t.Errorf("%s: the owner unconfirmed = %d %s", path, status, code)
		}
		if status, code := hs.putItem(writer, path, c.id, "free", c.content, true); status != http.StatusOK {
			t.Errorf("%s: the owner confirmed = %d %s", path, status, code)
		}
		if rec := hs.do(out, http.MethodGet, path+"/"+c.id, nil); rec.Code != http.StatusOK {
			t.Errorf("%s: read after the move = %d", path, rec.Code)
		}
	}
}

func TestFoldersAnImportLinksNoLibraryPanelTheListKeeps(t *testing.T) {
	hs := newHarness(t)
	raw, err := os.ReadFile("../importer/grafana/testdata/library-panels.json")
	if err != nil {
		t.Fatal(err)
	}
	hs.itemIn("/library-panels", "team", "CPU by pod", map[string]any{"uid": "lib-cpu", "panel": libPanel("up")})
	hs.list("team", "user "+writer.UserID+" edit")
	rec := hs.do(otherWriter, http.MethodPost, "/import", map[string]any{"grafana": json.RawMessage(raw), "cluster": "c1"})
	var answer struct{ Dashboard model.Dashboard }
	if rec.Code != http.StatusCreated || json.Unmarshal(rec.Body.Bytes(), &answer) != nil {
		t.Fatalf("import = %d %s", rec.Code, rec.Body.String())
	}
	for name, p := range answer.Dashboard.Spec.Panels {
		if p.Library != nil {
			t.Errorf("panel %s is linked to a library panel the importer does not find", name)
		}
	}
}
