package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// list makes the folder's list through the routes and replaces "Everyone: Edit" with lines of "kind principal level".
func (hs *harness) list(path string, lines ...string) string {
	hs.t.Helper()
	rec := hs.do(admin, http.MethodPost, "/folders", map[string]any{"path": path})
	var f folderEnvelope
	if rec.Code != http.StatusCreated || json.Unmarshal(rec.Body.Bytes(), &f) != nil {
		hs.t.Fatalf("list of %s = %d %s", path, rec.Code, rec.Body.String())
	}
	for _, line := range lines {
		hs.line(f.ID, line)
	}
	if len(lines) > 0 && !strings.Contains(strings.Join(lines, ";"), "everyone all") {
		if rec := hs.do(admin, http.MethodDelete, "/folders/"+f.ID+"/grants/everyone/all", nil); rec.Code != http.StatusNoContent && rec.Code != http.StatusNotFound {
			hs.t.Fatalf("narrow %s = %d %s", path, rec.Code, rec.Body.String())
		}
	}
	return f.ID
}

func (hs *harness) line(id, line string) {
	hs.t.Helper()
	p := strings.Fields(line)
	if rec := hs.do(admin, http.MethodPut, "/folders/"+id+"/grants/"+p[0]+"/"+p[1], map[string]any{"level": p[2]}); rec.Code != http.StatusOK {
		hs.t.Fatalf("line %q = %d %s", line, rec.Code, rec.Body.String())
	}
}

// in creates writer's shared dashboard in folder.
func (hs *harness) in(folder, name string) string {
	hs.t.Helper()
	d := doc(name)
	d.Metadata.Folder = folder
	return hs.create(writer, d, "shared").Dashboard.Metadata.ID
}

func (hs *harness) read(p auth.TokenPayload, id string) (envelope, int) {
	hs.t.Helper()
	rec := hs.do(p, http.MethodGet, "/"+id, nil)
	var e envelope
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
			hs.t.Fatal(err)
		}
	}
	return e, rec.Code
}

// move saves the dashboard into folder, as p; confirm sends confirm_widen.
func (hs *harness) move(p auth.TokenPayload, id, folder string, confirm bool) *httptest.ResponseRecorder {
	hs.t.Helper()
	e, code := hs.read(p, id)
	if code != http.StatusOK {
		hs.t.Fatalf("read before a move = %d", code)
	}
	d := e.Dashboard
	d.Metadata.Folder = folder
	body := map[string]any{"dashboard": d}
	if confirm {
		body["confirm_widen"] = true
	}
	return hs.do(p, http.MethodPut, "/"+id, body)
}

func (hs *harness) namesListed(p auth.TokenPayload) []string {
	hs.t.Helper()
	var out struct{ Items []summary }
	if err := json.Unmarshal(hs.do(p, http.MethodGet, "/", nil).Body.Bytes(), &out); err != nil {
		hs.t.Fatal(err)
	}
	var names []string
	for _, i := range out.Items {
		names = append(names, i.Name)
	}
	return names
}

func codeOf(rec *httptest.ResponseRecorder) string {
	var out struct{ Code string }
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return out.Code
}

func TestFoldersAListNarrowsTheSharedDashboardsUnderIt(t *testing.T) {
	hs := newHarness(t)
	top := hs.in("team-a", "top")
	sub := hs.in("/team-a//web/", "sub")
	other := hs.in("team-a2", "other")
	private := hs.create(writer, doc("mine"), "private").Dashboard.Metadata.ID

	// a new list starts as "Everyone: Edit" and changes nothing
	list := hs.list("team-a")
	if e, code := hs.read(otherWriter, top); code != 200 || !e.CanEdit {
		t.Fatalf("under a new list = %d can_edit %v", code, e.CanEdit)
	}
	hs.line(list, "user "+reader.UserID+" view")
	hs.line(list, "user "+otherWriter.UserID+" view")
	if rec := hs.do(admin, http.MethodDelete, "/folders/"+list+"/grants/everyone/all", nil); rec.Code != 204 {
		t.Fatalf("narrow = %d %s", rec.Code, rec.Body.String())
	}
	for _, id := range []string{top, sub} {
		if e, code := hs.read(otherWriter, id); code != 200 || e.CanEdit {
			t.Errorf("one in the list with view reads %s = %d can_edit %v", id, code, e.CanEdit)
		}
		if _, code := hs.read(noTeam, id); code != 404 {
			t.Errorf("one not in the list reads %s = %d", id, code)
		}
		if e, code := hs.read(writer, id); code != 200 || !e.CanEdit {
			t.Errorf("the owner, not in the list, = %d %v", code, e.CanEdit)
		}
		if e, code := hs.read(clusterAdmin, id); code != 200 || !e.CanEdit {
			t.Errorf("the cluster's administrator = %d %v", code, e.CanEdit)
		}
	}
	if _, code := hs.read(noTeam, other); code != 200 {
		t.Errorf("team-a2 is not under team-a: %d", code)
	}
	if _, code := hs.read(noTeam, private); code != 404 {
		t.Errorf("a private one = %d", code)
	}
	if got := hs.namesListed(noTeam); len(got) != 1 || got[0] != "other" {
		t.Errorf("the list of one not in the folder's list = %v", got)
	}
	// edit, and manage, edit; edit_access "owner" holds them to view
	hs.line(list, "user "+otherWriter.UserID+" edit")
	if e, _ := hs.read(otherWriter, top); !e.CanEdit {
		t.Error("edit in the list does not edit")
	}
	e, _ := hs.read(writer, top)
	if rec := hs.do(writer, http.MethodPut, "/"+top, map[string]any{"dashboard": e.Dashboard, "edit_access": "owner"}); rec.Code != 200 {
		t.Fatalf("view only = %d %s", rec.Code, rec.Body.String())
	}
	if e, _ := hs.read(otherWriter, top); e.CanEdit {
		t.Error("a view-only dashboard is edited by the list's edit")
	}
	// the nearest list alone holds
	child := hs.list("team-a/web", "user "+noTeam.UserID+" view") // begins with the lines of the list above
	if rec := hs.do(admin, http.MethodDelete, "/folders/"+child+"/grants/user/"+otherWriter.UserID, nil); rec.Code != 204 {
		t.Fatalf("take a line from the child = %d %s", rec.Code, rec.Body.String())
	}
	if _, code := hs.read(noTeam, sub); code != 200 {
		t.Error("the child's list does not hold below it")
	}
	if _, code := hs.read(otherWriter, sub); code != 404 {
		t.Error("the parent's list is added to the child's")
	}
	// removing the child gives the parent's back, removing the parent everyone
	for _, id := range []string{child, list} {
		if rec := hs.do(admin, http.MethodDelete, "/folders/"+id, nil); rec.Code != 204 {
			t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
		}
	}
	if _, code := hs.read(noTeam, sub); code != 200 || hs.store.rows[sub].InFolder {
		t.Errorf("after the lists went = %d, stored folder %v", code, hs.store.rows[sub].InFolder)
	}
}

func TestFoldersTeamAndGivenDashboardsDoNotFollowTheList(t *testing.T) {
	hs := newHarness(t)
	hs.store.userTeam = map[string][]int{noTeam.UserID: {7}}
	d := hs.in("team-a", "web")
	hs.list("team-a", "user "+reader.UserID+" view")
	if _, code := hs.read(otherWriter, d); code != 404 {
		t.Fatalf("not in the list = %d", code)
	}
	if rec := hs.giveTo(writer, d, "user", otherWriter.UserID, "edit"); rec.Code != 200 {
		t.Fatalf("give = %d %s", rec.Code, rec.Body.String())
	}
	if e, code := hs.read(otherWriter, d); code != 200 || !e.CanEdit {
		t.Errorf("one given it, outside the list = %d %v", code, e.CanEdit)
	}
}

func TestFoldersManageChangesItsOwnListAndNothingElse(t *testing.T) {
	hs := newHarness(t)
	d := hs.in("team-a", "web")
	list := hs.list("team-a", "user "+otherWriter.UserID+" manage", "user "+reader.UserID+" manage")
	other := hs.list("team-b")
	put := func(p auth.TokenPayload, id string) int {
		return hs.do(p, http.MethodPut, "/folders/"+id+"/grants/user/"+noTeam.UserID, map[string]any{"level": "view"}).Code
	}
	if put(otherWriter, list) != 200 || put(otherWriter, other) != 403 {
		t.Error("manage changes its own list alone")
	}
	if put(reader, list) != 403 {
		t.Error("one who writes no dashboard changes a list")
	}
	if put(writer, list) != 403 {
		t.Error("one without manage changes a list")
	}
	if rec := hs.do(otherWriter, http.MethodPost, "/folders", map[string]any{"path": "team-a/x"}); rec.Code != 403 {
		t.Errorf("manage makes a list = %d", rec.Code)
	}
	if rec := hs.do(otherWriter, http.MethodDelete, "/folders/"+list, nil); rec.Code != 403 {
		t.Errorf("manage removes its list = %d", rec.Code)
	}
	if rec := hs.do(clusterAdmin, http.MethodPost, "/folders", map[string]any{"path": "team-c"}); rec.Code != 403 {
		t.Errorf("one cluster's administrator makes a list = %d", rec.Code)
	}
	if rec := hs.giveTo(otherWriter, d, "user", noTeam.UserID, "view"); rec.Code != 403 {
		t.Errorf("manage of a folder gives its dashboard = %d", rec.Code)
	}
	if rec := hs.do(admin, http.MethodPut, "/folders/"+list+"/grants/everyone/all", map[string]any{"level": "manage"}); rec.Code != 400 {
		t.Errorf("everyone manages = %d", rec.Code)
	}
	if rec := hs.do(admin, http.MethodPut, "/folders/"+list+"/grants/user/nobody-here", map[string]any{"level": "view"}); rec.Code != 400 {
		t.Errorf("a line of no one = %d", rec.Code)
	}
	if rec := hs.do(admin, http.MethodPost, "/folders", map[string]any{"path": "/team-a/"}); rec.Code != 409 {
		t.Errorf("a second list of a path = %d", rec.Code)
	}
}

func TestFoldersWhoPutsADashboardInAndTakesItOut(t *testing.T) {
	hs := newHarness(t)
	open := hs.in("free", "web")
	narrow := hs.list("shut", "user "+reader.UserID+" view")
	// into a folder without edit: refused, private passes, the administrator passes
	d := doc("new")
	d.Metadata.Folder = "shut"
	rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": d, "visibility": "shared"})
	if rec.Code != 403 || codeOf(rec) != errFolder {
		t.Fatalf("create into the folder = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": d, "visibility": "private"}); rec.Code != 201 {
		t.Errorf("a private one into the folder = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.move(writer, open, "shut", false); rec.Code != 403 || codeOf(rec) != errFolder {
		t.Errorf("move into the folder = %d %s", rec.Code, rec.Body.String())
	}
	d.Metadata.Name = "of-admin"
	if rec := hs.do(admin, http.MethodPost, "/", map[string]any{"dashboard": d, "visibility": "shared"}); rec.Code != 201 {
		t.Errorf("the administrator's = %d %s", rec.Code, rec.Body.String())
	}

	// with edit it goes in; once in, taking it out widens: the owner alone, confirmed
	hs.line(narrow, "user "+writer.UserID+" edit")
	hs.line(narrow, "user "+otherWriter.UserID+" edit")
	if rec := hs.move(writer, open, "shut", false); rec.Code != 200 || !hs.store.rows[open].InFolder {
		t.Fatalf("move in = %d %s, stored folder %v", rec.Code, rec.Body.String(), hs.store.rows[open].InFolder)
	}
	for who, p := range map[string]auth.TokenPayload{"one with edit": otherWriter, "the administrator": admin} {
		if rec := hs.move(p, open, "free", true); rec.Code != 403 || codeOf(rec) != errWidens {
			t.Errorf("%s widens = %d %s", who, rec.Code, rec.Body.String())
		}
	}
	rec = hs.do(writer, http.MethodPatch, "/"+open, map[string]any{"version": hs.store.rows[open].Doc.Metadata.Version,
		"operations": []any{map[string]any{"op": "replace", "path": "/metadata/folder", "value": "free"}}})
	if rec.Code != 403 || codeOf(rec) != errWidens {
		t.Errorf("the owner's patch widens = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.move(writer, open, "free", false); rec.Code != 409 || codeOf(rec) != errWidens {
		t.Errorf("the owner's unconfirmed save = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	if rec := hs.move(writer, open, "free", true); rec.Code != 200 || hs.store.rows[open].InFolder {
		t.Fatalf("the owner's confirmed save = %d %s, stored folder %v", rec.Code, rec.Body.String(), hs.store.rows[open].InFolder)
	}
	if row := one(t, hs.rows.take()); field(t, row.After, "widened") != true || field(t, row.Before, "folder") != "shut" {
		t.Errorf("the row of a widening = %s -> %s", row.Before, row.After)
	}
}

// A row stored as "folder" under no narrowed list (an older release moved it) opens to nobody by being shared, until its
// owner says so.
func TestFoldersAHiddenDashboard(t *testing.T) {
	hs := newHarness(t)
	id := hs.in("free", "web")
	hs.store.rows[id].InFolder = true
	if _, code := hs.read(otherWriter, id); code != 404 {
		t.Fatalf("a hidden one is read by another = %d", code)
	}
	if got := hs.namesListed(otherWriter); len(got) != 0 {
		t.Errorf("a hidden one is listed: %v", got)
	}
	if e, code := hs.read(writer, id); code != 200 || !e.HiddenFromOthers {
		t.Fatalf("the owner = %d hidden %v", code, e.HiddenFromOthers)
	}
	if e, code := hs.read(clusterAdmin, id); code != 200 || !e.HiddenFromOthers {
		t.Errorf("the administrator = %d hidden %v", code, e.HiddenFromOthers)
	}
	// a save that keeps the folder keeps it hidden
	if rec := hs.move(writer, id, "free", false); rec.Code != 200 || !hs.store.rows[id].InFolder {
		t.Fatalf("an unconfirmed save = %d, stored folder %v", rec.Code, hs.store.rows[id].InFolder)
	}
	if rec := hs.move(clusterAdmin, id, "free", true); rec.Code != 200 || !hs.store.rows[id].InFolder {
		t.Errorf("another's confirmed save = %d, stored folder %v", rec.Code, hs.store.rows[id].InFolder)
	}
	if rec := hs.move(writer, id, "free", true); rec.Code != 200 || hs.store.rows[id].InFolder {
		t.Fatalf("the owner shares it again = %d, stored folder %v", rec.Code, hs.store.rows[id].InFolder)
	}
	if _, code := hs.read(otherWriter, id); code != 200 {
		t.Errorf("after = %d", code)
	}
}

func TestFoldersTitlesDoNotLeakThroughOtherAnswers(t *testing.T) {
	hs := newHarness(t)
	id := hs.in("shut", "secret")
	list := hs.list("shut", "user "+reader.UserID+" view")
	title := hs.store.rows[id].Doc.Metadata.Title
	for _, path := range []string{"/", "/folders", "/panels?cluster=c1&expr=secret_metric_in_a_query_total", "/trash"} {
		if rec := hs.do(noTeam, http.MethodGet, path, nil); strings.Contains(rec.Body.String(), title) {
			t.Errorf("GET %s tells the title: %s", path, rec.Body.String())
		}
	}
	// a deleted one comes back to those who edit it, not to one the list lets view
	if rec := hs.do(writer, http.MethodDelete, "/"+id, nil); rec.Code != 204 {
		t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
	}
	hs.line(list, "user "+otherWriter.UserID+" view")
	if rec := hs.do(otherWriter, http.MethodGet, "/trash", nil); strings.Contains(rec.Body.String(), title) {
		t.Errorf("the trash shows it to one with view: %s", rec.Body.String())
	}
	hs.line(list, "user "+otherWriter.UserID+" edit")
	if rec := hs.do(otherWriter, http.MethodGet, "/trash", nil); !strings.Contains(rec.Body.String(), title) {
		t.Errorf("the trash of one with edit = %d %s", rec.Code, rec.Body.String())
	}
}

func TestFoldersListsThatCannotBeReadAreA500(t *testing.T) {
	hs := newHarness(t)
	id := hs.in("team-a", "web")
	hs.folders.fail = true
	for _, path := range []string{"/", "/" + id} {
		if rec := hs.do(otherWriter, http.MethodGet, path, nil); rec.Code != 500 {
			t.Errorf("GET %s = %d %s", path, rec.Code, rec.Body.String())
		}
	}
	if _, code := hs.read(writer, id); code != 200 {
		t.Errorf("the owner's own read asks no list = %d", code)
	}
}

func TestFoldersValidateTellsWhatASaveWouldBeRefused(t *testing.T) {
	hs := newHarness(t)
	hs.list("shut", "user "+reader.UserID+" view")
	d := doc("web")
	d.Metadata.Folder = "shut"
	for query, want := range map[string]int{"?visibility=shared": 1, "?visibility=private": 0, "": 0} {
		rec := hs.do(writer, http.MethodPost, "/validate"+query, d)
		var out struct {
			Valid    bool
			Refusals []saveRefusal
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || !out.Valid || len(out.Refusals) != want {
			t.Errorf("validate%s = %d %s", query, rec.Code, rec.Body.String())
		}
	}
}

// The screens read the same table (folders.test.ts).
func TestFoldersThePathAsAListComparesIt(t *testing.T) {
	raw, err := os.ReadFile("testdata/folder_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var table struct {
		Lists []string
		Cases []struct {
			Folder, Canonical string
			Governing         *string
		}
	}
	if err := json.Unmarshal(raw, &table); err != nil || len(table.Cases) == 0 {
		t.Fatalf("folder_cases.json: %v, %d cases", err, len(table.Cases))
	}
	lists := make([]store.Folder, len(table.Lists))
	for i, p := range table.Lists {
		lists[i] = store.Folder{ID: p, Path: p}
	}
	for _, c := range table.Cases {
		if got := store.CanonicalFolder(c.Folder); got != c.Canonical {
			t.Errorf("%q compares as %q, want %q", c.Folder, got, c.Canonical)
		}
		want, got := "", ""
		if c.Governing != nil {
			want = *c.Governing
		}
		if l := store.Governing(lists, c.Folder); l != nil {
			got = l.Path
		}
		if got != want {
			t.Errorf("the list of %q = %q, want %q", c.Folder, got, want)
		}
	}
}
