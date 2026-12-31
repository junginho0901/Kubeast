package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// narrowed is a harness with writer's shared dashboard "web" in team-a, whose list names lines alone.
func narrowed(t *testing.T, lines ...string) (hs *harness, id, list string) {
	t.Helper()
	hs = newHarness(t)
	id = hs.in("team-a", "web")
	list = hs.list("team-a", lines...)
	return hs, id, list
}

func TestFoldersLibraryItemsFollowTheListAndPlaylistsDoNot(t *testing.T) {
	hs := newHarness(t)
	rec := hs.do(writer, http.MethodPost, "/library-panels", map[string]any{"name": "cpu", "folder": "team-a", "cluster": "c1", "visibility": "shared", "panel": libPanel("up")})
	var lib libraryEnvelope
	if rec.Code != http.StatusCreated || json.Unmarshal(rec.Body.Bytes(), &lib) != nil {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	wall := hs.playlist(writer, map[string]any{"name": "wall", "cluster": "c1", "visibility": "shared", "dashboards": []string{}})
	hs.list("team-a", "user "+reader.UserID+" view")
	rec = hs.do(otherWriter, http.MethodPut, "/library-panels/"+lib.ID, map[string]any{"name": "cpu", "folder": "team-a", "cluster": "c1", "visibility": "shared", "panel": libPanel("up2"), "version": 1})
	if rec.Code != http.StatusNotFound {
		t.Errorf("a library panel in a narrowed folder is written by one outside the list = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(otherWriter, http.MethodDelete, "/library-panels/"+lib.ID, nil); rec.Code != http.StatusNotFound {
		t.Errorf("and deleted = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(otherWriter, http.MethodDelete, "/playlists/"+wall.ID, nil); rec.Code != http.StatusNoContent {
		t.Errorf("a playlist under a narrowed folder = %d %s", rec.Code, rec.Body.String())
	}
}

// A check of a shared save says which list its folder is under; a line written says the level it saw.
func TestFoldersThePlaceOfASaveAndTheLevelSeen(t *testing.T) {
	hs := newHarness(t)
	d := doc("web")
	d.Metadata.Folder = "team-a"
	place := func(p auditPerson, visibility string) string {
		var out struct{ Place struct{ List string } }
		rec := hs.do(p, http.MethodPost, "/validate?visibility="+visibility, d)
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil {
			t.Fatalf("validate = %d %s", rec.Code, rec.Body.String())
		}
		return out.Place.List
	}
	if got := place(admin, "shared"); got != "none" {
		t.Errorf("with no list = %q", got)
	}
	list := hs.list("team-a")
	if got := place(admin, "shared"); got != "open" {
		t.Errorf("a new list = %q", got)
	}
	line := "/folders/" + list + "/grants/user/" + reader.UserID
	if rec := hs.do(admin, http.MethodPut, line, map[string]any{"level": "view", "was": "edit"}); rec.Code != http.StatusConflict || codeOf(rec) != errLineChanged {
		t.Errorf("over a line that is not there = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(admin, http.MethodPut, line, map[string]any{"level": "view", "was": ""}); rec.Code != http.StatusOK {
		t.Errorf("a new line = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(admin, http.MethodDelete, "/folders/"+list+"/grants/everyone/all", nil); rec.Code != http.StatusNoContent {
		t.Fatalf("narrow = %d %s", rec.Code, rec.Body.String())
	}
	if got := place(admin, "shared"); got != "narrowed" {
		t.Errorf("a narrowed list = %q", got)
	}
	if got := place(admin, "private"); got != "" {
		t.Errorf("a private save = %q", got)
	}
	if got := place(otherWriter, "shared"); got != "" {
		t.Errorf("a save the folder refuses = %q", got)
	}
}

// Only a change of a narrowed list shares a row again: a hidden one stays hidden under lists that were open.
func TestFoldersAHiddenRowStaysUnderListsThatWereOpen(t *testing.T) {
	hs := newHarness(t)
	id := hs.in("team-a", "web")
	hs.store.rows[id].InFolder = true
	list := hs.list("team-a")
	hs.line(list, "user "+reader.UserID+" view")
	if !hs.store.rows[id].InFolder {
		t.Fatal("a line of an open list shared a hidden row")
	}
	if rec := hs.do(admin, http.MethodDelete, "/folders/"+list+"/grants/user/"+reader.UserID, nil); rec.Code != 204 {
		t.Fatalf("revoke = %d", rec.Code)
	}
	if rec := hs.do(admin, http.MethodDelete, "/folders/"+list, nil); rec.Code != 204 || !hs.store.rows[id].InFolder {
		t.Fatalf("an open list removed = %d, stored folder %v", rec.Code, hs.store.rows[id].InFolder)
	}
	if _, code := hs.read(otherWriter, id); code != 404 {
		t.Errorf("read by another = %d", code)
	}
}

func TestFoldersAViewerOfTheListFindsItEverywhere(t *testing.T) {
	hs, id, list := narrowed(t, "user "+otherWriter.UserID+" view")
	title := hs.store.rows[id].Doc.Metadata.Title
	panels := "/panels?cluster=c1&expr=secret_metric_in_a_query_total"
	for _, path := range []string{"/", panels} {
		if rec := hs.do(otherWriter, http.MethodGet, path, nil); !strings.Contains(rec.Body.String(), title) {
			t.Errorf("GET %s of a viewer of the list = %d %s", path, rec.Code, rec.Body.String())
		}
		if rec := hs.do(noTeam, http.MethodGet, path, nil); strings.Contains(rec.Body.String(), title) {
			t.Errorf("GET %s of one not in the list tells the title", path)
		}
	}
	if rec := hs.do(writer, http.MethodDelete, "/"+id, nil); rec.Code != 204 {
		t.Fatalf("delete = %d", rec.Code)
	}
	// view in the list brings nothing back
	if rec := hs.do(otherWriter, http.MethodPost, "/"+id+"/undelete", nil); rec.Code != 403 {
		t.Errorf("a viewer undeletes = %d %s", rec.Code, rec.Body.String())
	}
	hs.line(list, "user "+otherWriter.UserID+" edit")
	if rec := hs.do(otherWriter, http.MethodPost, "/"+id+"/undelete", nil); rec.Code != 200 {
		t.Errorf("an editor of the list undeletes = %d %s", rec.Code, rec.Body.String())
	}
}

func TestFoldersAHiddenRowInAPlaylistAndALibraryUse(t *testing.T) {
	hs := newHarness(t)
	lib := hs.createLibrary(writer, "cpu", "shared", libPanel("up"))
	d := linkedDoc("web", lib.ID, "linked")
	d.Metadata.Folder = "free"
	id := hs.create(writer, d, "shared").Dashboard.Metadata.ID
	wall := hs.playlist(writer, map[string]any{"name": "wall", "cluster": "c1", "visibility": "shared", "dashboards": []string{id}})
	hs.store.rows[id].InFolder = true
	for _, path := range []string{"/playlists/" + wall.ID, "/library-panels/" + lib.ID + "/uses"} {
		rec := hs.do(otherWriter, http.MethodGet, path, nil)
		if rec.Code != 200 || strings.Contains(rec.Body.String(), "Web web") || !strings.Contains(rec.Body.String(), `"hidden":1`) {
			t.Errorf("GET %s = %d %s", path, rec.Code, rec.Body.String())
		}
	}
}

func TestFoldersUnreadListsAnswerNothing(t *testing.T) {
	hs := newHarness(t)
	id := hs.in("team-a", "web")
	d, _ := hs.read(writer, id)
	hs.folders.fail = true
	for _, path := range []string{"/panels?cluster=c1&expr=secret_metric_in_a_query_total", "/trash"} {
		if rec := hs.do(otherWriter, http.MethodGet, path, nil); rec.Code != 500 {
			t.Errorf("GET %s = %d %s", path, rec.Code, rec.Body.String())
		}
	}
	if rec := hs.do(writer, http.MethodPost, "/validate?visibility=shared", d.Dashboard); rec.Code != 500 {
		t.Errorf("validate = %d %s", rec.Code, rec.Body.String())
	}
	preview := map[string]any{"grafana": json.RawMessage(sharedWithConstant), "cluster": "c1", "visibility": "shared"}
	if rec := hs.do(writer, http.MethodPost, "/import/preview", preview); rec.Code != 500 {
		t.Errorf("preview = %d %s", rec.Code, rec.Body.String())
	}
}

func TestFoldersAnImportIsHeldToTheFolder(t *testing.T) {
	hs := newHarness(t)
	hs.list("shut", "user "+reader.UserID+" view")
	body := map[string]any{"grafana": json.RawMessage(sharedWithConstant), "folder": "shut", "cluster": "c1", "visibility": "shared"}
	rec := hs.do(writer, http.MethodPost, "/import/preview", body)
	var pv previewAnswer
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &pv) != nil || len(pv.Refusals) != 1 || pv.Refusals[0].Code != errFolder {
		t.Errorf("preview = %d %s", rec.Code, rec.Body.String())
	}
	if rec, _ := hs.importDoc(writer, body); rec.Code != 403 || codeOf(rec) != errFolder {
		t.Errorf("import = %d %s", rec.Code, rec.Body.String())
	}
}

func TestFoldersEachChangeOfAListLeavesItsRow(t *testing.T) {
	hs := newHarness(t)
	rowIs := func(action, result string) audit.Record {
		t.Helper()
		row := one(t, hs.rows.take())
		if row.Action != action || row.Result != result || row.TargetType != "dashboard_folder" {
			t.Errorf("row = %s %s %s, want %s %s", row.Action, row.Result, row.TargetType, action, result)
		}
		return row
	}
	rec := hs.do(admin, http.MethodPost, "/folders", map[string]any{"path": "team-a"})
	var f folderEnvelope
	if rec.Code != 201 || json.Unmarshal(rec.Body.Bytes(), &f) != nil {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	if row := rowIs(ActionFolderCreate, audit.ResultSuccess); row.TargetID != f.ID || field(t, row.After, "path") != "team-a" {
		t.Errorf("create row = %+v", row)
	}
	line := "/folders/" + f.ID + "/grants/user/" + reader.UserID
	hs.do(admin, http.MethodPut, line, map[string]any{"level": "view"})
	rowIs(ActionFolderGrant, audit.ResultSuccess)
	hs.do(admin, http.MethodDelete, line, nil)
	rowIs(ActionFolderRevoke, audit.ResultSuccess)
	hs.do(admin, http.MethodDelete, "/folders/"+f.ID, nil)
	if row := rowIs(ActionFolderDelete, audit.ResultSuccess); field(t, row.Before, "path") != "team-a" {
		t.Errorf("delete row = %+v", row)
	}
	// the refusals too
	hs.do(writer, http.MethodPost, "/folders", map[string]any{"path": "team-a"})
	rowIs(ActionFolderCreate, audit.ResultFailure)
	hs.do(writer, http.MethodDelete, "/folders/"+f.ID, nil)
	rowIs(ActionFolderDelete, audit.ResultFailure)
	hs.do(writer, http.MethodPut, line, map[string]any{"level": "view"})
	rowIs(ActionFolderGrant, audit.ResultFailure)
	hs.do(writer, http.MethodDelete, line, nil)
	rowIs(ActionFolderRevoke, audit.ResultFailure)
}

func TestFoldersATeamDashboardDoesNotFollowTheListAndATeamLineOpens(t *testing.T) {
	th := newTeamHarness(t)
	team := th.shareWithInfra().Dashboard.Metadata.ID
	shared := th.create(infraOne, doc("other"), "shared").Dashboard.Metadata.ID
	list := th.list("team-a", "user "+reader.UserID+" view")
	if _, code := th.read(infraTwo, team); code != 200 {
		t.Errorf("a team dashboard under a narrowed list = %d", code)
	}
	if _, code := th.read(dataOne, shared); code != 404 {
		t.Errorf("a shared one, not in the list = %d", code)
	}
	th.line(list, "team 2 view")
	if _, code := th.read(infraTwo, shared); code != 200 {
		t.Errorf("one of a team the list names = %d", code)
	}
	if _, code := th.read(dataOne, shared); code != 404 {
		t.Errorf("one of another team = %d", code)
	}
}

// manage is judged again on the list as the write holds it.
func TestFoldersAManagerRemovedMeanwhileChangesNothing(t *testing.T) {
	hs, _, list := narrowed(t, "user "+otherWriter.UserID+" manage")
	hs.folders.meanwhile = func() {
		hs.folders.mu.Lock()
		defer hs.folders.mu.Unlock()
		hs.folders.lists[0].Grants = nil
	}
	rec := hs.do(otherWriter, http.MethodPut, "/folders/"+list+"/grants/user/"+noTeam.UserID, map[string]any{"level": "view"})
	if rec.Code != 403 || len(hs.folders.snapshot()[0].Grants) != 0 {
		t.Errorf("a change after manage was taken = %d %s", rec.Code, rec.Body.String())
	}
}

func TestFoldersMovesBetweenLists(t *testing.T) {
	hs := newHarness(t)
	id := hs.in("team-a", "web")
	a := hs.list("team-a", "user "+writer.UserID+" edit", "user "+otherWriter.UserID+" edit")
	b := hs.list("team-b", "user "+reader.UserID+" view")
	// without the list's edit any more, the owner still saves in place and moves below the same list
	if rec := hs.do(admin, http.MethodPut, "/folders/"+a+"/grants/user/"+writer.UserID, map[string]any{"level": "view"}); rec.Code != 200 {
		t.Fatal(rec.Code)
	}
	for _, folder := range []string{"team-a", "team-a/sub"} {
		if rec := hs.move(writer, id, folder, false); rec.Code != 200 {
			t.Errorf("save under the same list %s = %d %s", folder, rec.Code, rec.Body.String())
		}
	}
	// from one narrowed list to another: edit there, and the confirmation
	if rec := hs.move(writer, id, "team-b", true); rec.Code != 403 || codeOf(rec) != errFolder {
		t.Errorf("into a list without edit = %d %s", rec.Code, rec.Body.String())
	}
	hs.line(b, "user "+writer.UserID+" edit")
	if rec := hs.move(writer, id, "team-b", false); rec.Code != 409 || codeOf(rec) != errWidens {
		t.Errorf("unconfirmed = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.move(writer, id, "team-b", true); rec.Code != 200 || !hs.store.rows[id].InFolder {
		t.Errorf("confirmed = %d %s", rec.Code, rec.Body.String())
	}
}

func TestFoldersAPrivateOneIsSharedIntoItsFolderWithEditAlone(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("mine"), "private").Dashboard.Metadata.ID
	hs.list("team-a", "user "+reader.UserID+" view")
	e, _ := hs.read(writer, id)
	rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": e.Dashboard, "visibility": "shared"})
	if rec.Code != 403 || codeOf(rec) != errFolder || hs.store.rows[id].Visibility != store.Private {
		t.Errorf("share = %d %s", rec.Code, rec.Body.String())
	}
}

func TestFoldersWhatTheListTellsAndTheRowsOfThoseItLetsWrite(t *testing.T) {
	hs, id, list := narrowed(t, "user "+otherWriter.UserID+" edit", "user "+noTeam.UserID+" view")
	rec := hs.do(writer, http.MethodGet, "/"+id+"/access", nil)
	var access struct{ Folder *folderEnvelope }
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &access) != nil || access.Folder == nil || access.Folder.ID != list {
		t.Errorf("access = %d %s", rec.Code, rec.Body.String())
	}
	folders := func(p auth.TokenPayload) []folderSummary {
		var out struct{ Folders []folderSummary }
		_ = json.Unmarshal(hs.do(p, http.MethodGet, "/folders", nil).Body.Bytes(), &out)
		return out.Folders
	}
	for name, c := range map[string]struct {
		p         auth.TokenPayload
		level     string
		canChange bool
	}{"admin": {admin, "none", true}, "editor": {otherWriter, "edit", false}, "viewer": {noTeam, "view", false},
		// not named by the list, listed because a shared dashboard of theirs is under it
		"one whose dashboard is under it": {writer, "none", false}} {
		got := folders(c.p)
		if len(got) != 1 || got[0].CanChange != c.canChange || c.p.UserID != admin.UserID && got[0].Level != c.level {
			t.Errorf("folders of %s = %+v", name, got)
		}
	}
	if got := folders(reader); len(got) != 0 {
		t.Errorf("one the list does not name = %+v", got)
	}
	rec = hs.do(admin, http.MethodGet, "/folders/"+list, nil)
	var f folderEnvelope
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &f) != nil || f.Dashboards == nil || *f.Dashboards != 1 {
		t.Errorf("read = %d %s", rec.Code, rec.Body.String())
	}
	// another's save and delete say why they could write
	e, _ := hs.read(otherWriter, id)
	hs.rows.take()
	if rec := hs.do(otherWriter, http.MethodPut, "/"+id, map[string]any{"dashboard": e.Dashboard}); rec.Code != 200 {
		t.Fatalf("save = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); field(t, row.After, "via") != viaFolder {
		t.Errorf("save row = %s", row.After)
	}
	if rec := hs.do(otherWriter, http.MethodDelete, "/"+id, nil); rec.Code != 204 {
		t.Fatalf("delete = %d", rec.Code)
	}
	if row := one(t, hs.rows.take()); field(t, row.Before, "via") != viaFolder {
		t.Errorf("delete row = %s", row.Before)
	}
}
