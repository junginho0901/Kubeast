package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

var (
	// an administrator of another cluster, and one of c1 limited to a namespace of it
	otherClusterAdmin = person("u-cadmin", nil, auth.PermissionMatrix{"c2": {"*"}})
	namespaceAdmin    = person("u-cadmin", map[string][]string{"c1": {"web"}}, auth.PermissionMatrix{"c1": {"*"}})
)

// secretWords are of a document no administrator's answer may carry before access is taken.
var secretWords = []string{"secret_metric_in_a_query_total", "Requests"}

func silent(t *testing.T, what string, body string) {
	t.Helper()
	for _, w := range secretWords {
		if strings.Contains(body, w) {
			t.Fatalf("%s tells of the document: %s", what, body)
		}
	}
}

func TestAdminAccessOpensAnothersPrivateDashboardAfterItsRow(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("mine"), "private").Dashboard.Metadata.ID
	if _, code := hs.read(clusterAdmin, id); code != http.StatusNotFound {
		t.Fatalf("before access = %d, want 404", code)
	}
	hs.rows.take()
	rec := hs.do(clusterAdmin, http.MethodPost, "/"+id+"/admin-access", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("access = %d %s", rec.Code, rec.Body.String())
	}
	silent(t, "the answer", rec.Body.String())
	row := one(t, hs.rows.take())
	if row.Action != ActionAdminAccess || row.TargetID != id || row.ActorUserID != clusterAdmin.UserID || field(t, row.After, "owner") != writer.UserID {
		t.Fatalf("row = %+v after %s", row, row.After)
	}
	got, code := hs.read(clusterAdmin, id)
	if code != http.StatusOK || got.AdminAccessUntil == nil {
		t.Fatalf("with access = %d %+v", code, got)
	}
	// its owner is told who opened it
	mine, _ := hs.read(writer, id)
	if len(mine.AdminAccess) != 1 || mine.AdminAccess[0].By.ID != clusterAdmin.UserID || mine.AdminAccess[0].Until == nil {
		t.Fatalf("the owner is told %+v", mine.AdminAccess)
	}
	// the access gives nobody the dashboard and changes no rule of it
	if rec := hs.giveTo(clusterAdmin, id, "user", otherWriter.UserID, "view"); rec.Code == http.StatusOK {
		t.Fatalf("an administrator's access gave it on: %s", rec.Body.String())
	}
	private := got.Dashboard
	private.Metadata.Name = "theirs"
	if rec := hs.do(clusterAdmin, http.MethodPut, "/"+id, map[string]any{"dashboard": private}); rec.Code != http.StatusForbidden {
		t.Fatalf("a rename of a private one = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(clusterAdmin, http.MethodPut, "/"+id, map[string]any{"dashboard": got.Dashboard, "edit_access": "owner"}); rec.Code != http.StatusForbidden {
		t.Fatalf("view only set by an access = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	if rec := hs.do(clusterAdmin, http.MethodDelete, "/"+id+"/admin-access", nil); rec.Code != http.StatusNoContent {
		t.Fatalf("end = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Action != ActionAdminAccessEnd || row.Error != "" {
		t.Fatalf("end row = %+v", row)
	}
	if _, code := hs.read(clusterAdmin, id); code != http.StatusNotFound {
		t.Fatalf("after the end = %d, want 404", code)
	}
	if rec := hs.do(clusterAdmin, http.MethodDelete, "/"+id+"/admin-access", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("a second end = %d %s", rec.Code, rec.Body.String())
	}
}

func TestAdminRoutesRefuseEveryoneElse(t *testing.T) {
	hs := newHarness(t)
	private := hs.create(writer, doc("mine"), "private").Dashboard.Metadata.ID
	shared := hs.create(writer, doc("ours"), "shared").Dashboard.Metadata.ID
	body := map[string]any{"owner_user_id": otherWriter.UserID}
	for _, who := range []auth.TokenPayload{otherWriter, otherClusterAdmin, namespaceAdmin} {
		for _, c := range []struct {
			method, path string
			body         any
		}{
			{http.MethodPost, "/" + private + "/admin-access", nil},
			{http.MethodPut, "/" + private + "/owner", body},
			{http.MethodPut, "/" + shared + "/owner", body},
		} {
			rec := hs.do(who, c.method, c.path, c.body)
			if rec.Code != http.StatusForbidden && rec.Code != http.StatusNotFound {
				t.Fatalf("%v %s %s = %d %s", who.Perms, c.method, c.path, rec.Code, rec.Body.String())
			}
			silent(t, c.path, rec.Body.String())
		}
	}
	for _, who := range []auth.TokenPayload{otherWriter, namespaceAdmin} {
		if rec := hs.do(who, http.MethodGet, "/managed", nil); rec.Code != http.StatusForbidden {
			t.Fatalf("%v: managed = %d %s", who.Perms, rec.Code, rec.Body.String())
		}
	}
	// another cluster's administrator lists nothing of this one
	if rec := hs.do(otherClusterAdmin, http.MethodGet, "/managed", nil); rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), "mine") {
		t.Fatalf("another cluster's list = %d %s", rec.Code, rec.Body.String())
	}
	for _, id := range []string{private, shared} {
		if got := hs.store.rows[id]; got.Owner != writer.UserID || len(got.Grants) != 0 {
			t.Fatalf("the dashboard is %+v", got)
		}
	}
	// a shared one they see already
	rec := hs.do(clusterAdmin, http.MethodPost, "/"+shared+"/admin-access", nil)
	if rec.Code != http.StatusConflict || codeOf(rec) != errAccessNotNeeded {
		t.Fatalf("access to a seen one = %d %s", rec.Code, rec.Body.String())
	}
}

func TestAdminNothingIsOpenedToldOrMovedWithoutItsRow(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("mine"), "private").Dashboard.Metadata.ID
	hs.rows.broken = true
	for _, c := range []struct {
		method, path string
		body         any
	}{
		{http.MethodPost, "/" + id + "/admin-access", nil},
		{http.MethodGet, "/managed", nil},
		{http.MethodPut, "/" + id + "/owner", map[string]any{"owner_user_id": otherWriter.UserID}},
	} {
		rec := hs.do(clusterAdmin, c.method, c.path, c.body)
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("%s %s = %d %s, want 503", c.method, c.path, rec.Code, rec.Body.String())
		}
		if strings.Contains(rec.Body.String(), "mine") {
			t.Fatalf("%s told the name: %s", c.path, rec.Body.String())
		}
	}
	if got := hs.store.rows[id]; got.Owner != writer.UserID || len(got.Grants) != 0 {
		t.Fatalf("the dashboard is %+v", got)
	}
}

func TestAdminListTellsNamesAndLeavesARow(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("mine"), "private").Dashboard.Metadata.ID
	gone := hs.create(otherWriter, doc("left"), "private").Dashboard.Metadata.ID
	delete(hs.given.people, otherWriter.UserID)
	hs.rows.take()
	rec := hs.do(clusterAdmin, http.MethodGet, "/managed", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), id) || !strings.Contains(rec.Body.String(), gone) {
		t.Fatalf("managed = %d %s", rec.Code, rec.Body.String())
	}
	silent(t, "the list", rec.Body.String())
	if row := one(t, hs.rows.take()); row.Action != ActionAdminList || field(t, row.After, "returned") != float64(2) {
		t.Fatalf("row = %+v after %s", row, row.After)
	}
	rec = hs.do(clusterAdmin, http.MethodGet, "/managed?owner_deleted=true", nil)
	if strings.Contains(rec.Body.String(), id) || !strings.Contains(rec.Body.String(), gone) {
		t.Fatalf("owner_deleted = %s", rec.Body.String())
	}
}

func TestAdminTakesADashboardForThemselvesOnlyWhenItsOwnerIsGone(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("mine"), "private").Dashboard.Metadata.ID
	body := map[string]any{"owner_user_id": clusterAdmin.UserID}
	rec := hs.do(clusterAdmin, http.MethodPut, "/"+id+"/owner", body)
	if rec.Code != http.StatusForbidden || hs.store.rows[id].Owner != writer.UserID {
		t.Fatalf("taking one whose owner is there = %d %s", rec.Code, rec.Body.String())
	}
	silent(t, "the refusal", rec.Body.String())
	delete(hs.given.people, writer.UserID)
	hs.rows.take()
	rec = hs.do(clusterAdmin, http.MethodPut, "/"+id+"/owner", body)
	if rec.Code != http.StatusOK || hs.store.rows[id].Owner != clusterAdmin.UserID {
		t.Fatalf("taking one whose owner is gone = %d %s", rec.Code, rec.Body.String())
	}
	silent(t, "the answer", rec.Body.String())
	if row := one(t, hs.rows.take()); row.Action != ActionTransfer || field(t, row.After, "by_admin") != true || field(t, row.Before, "owner") != writer.UserID {
		t.Fatalf("row = %+v after %s", row, row.After)
	}
}

func TestAdminAccessCannotChangeViewOnlyOfATeamDashboard(t *testing.T) {
	th := newTeamHarness(t)
	id := th.shareWithInfra().Dashboard.Metadata.ID
	if rec := th.do(clusterAdmin, http.MethodPost, "/"+id+"/admin-access", nil); rec.Code != http.StatusOK {
		t.Fatalf("access = %d %s", rec.Code, rec.Body.String())
	}
	got, _ := th.read(clusterAdmin, id)
	rec := th.do(clusterAdmin, http.MethodPut, "/"+id, map[string]any{"dashboard": got.Dashboard, "edit_access": "owner"})
	if rec.Code != http.StatusForbidden || th.store.rows[id].EditAccess == "owner" {
		t.Fatalf("view only set by an access = %d %s", rec.Code, rec.Body.String())
	}
}

func TestTransferByItsOwnerOfAPrivateOneHasTheDocumentChecked(t *testing.T) {
	hs := reachHarness(t)
	id := hs.create(reaches, withSource(doc("web"), "prometheus", "theirs"), "private").Dashboard.Metadata.ID
	hs.rows.take()
	rec := hs.do(reaches, http.MethodPut, "/"+id+"/owner", map[string]any{"owner_user_id": reader.UserID})
	refused(t, rec.Code, rec.Body.String(), "spec.panels.req-rate.queries[0].source", unreadableStore)
	if got := hs.store.rows[id]; got.Owner != reaches.UserID || len(got.Grants) != 0 {
		t.Fatalf("the dashboard is %+v", got)
	}
}

// What was read for the row of the audit log and for the checks is what the held row must still be.
func TestAdminAndTransferRefuseARowThatChangedSinceItWasRead(t *testing.T) {
	var stores *namedStores
	hs := newHarnessWith(t, func(hs *harness, a *API) {
		stores = reachStores(hs)
		a.Store = stores
	})
	id := hs.create(writer, doc("mine"), "private").Dashboard.Metadata.ID
	read := *hs.store.rows[id]
	stores.stale = &read
	to := map[string]any{"owner_user_id": otherWriter.UserID}
	for name, change := range map[string]func(*store.Dashboard){
		"the owner":   func(d *store.Dashboard) { d.Owner = reader.UserID },
		"the version": func(d *store.Dashboard) { d.Doc.Metadata.Version++ },
	} {
		now := read
		change(&now)
		hs.store.rows[id] = &now
		hs.rows.take()
		rec := hs.do(clusterAdmin, http.MethodPut, "/"+id+"/owner", to)
		if rec.Code != http.StatusConflict || codeOf(rec) != errVersionConflict || hs.store.rows[id].Owner != now.Owner {
			t.Fatalf("transfer after a change of %s = %d %s", name, rec.Code, rec.Body.String())
		}
		// the row written before and the failure's both say whose it was, under one request_id
		rows := hs.rows.take()
		if len(rows) != 2 || rows[0].RequestID == "" || rows[0].RequestID != rows[1].RequestID ||
			field(t, rows[0].Before, "owner") != writer.UserID || field(t, rows[1].Before, "owner") != writer.UserID || rows[1].Error == "" {
			t.Fatalf("rows = %+v", rows)
		}
	}
	now := read
	now.Visibility = store.Shared
	hs.store.rows[id] = &now
	rec := hs.do(clusterAdmin, http.MethodPost, "/"+id+"/admin-access", nil)
	if rec.Code != http.StatusConflict || codeOf(rec) != errVersionConflict || len(hs.store.rows[id].Grants) != 0 {
		t.Fatalf("access after a change of visibility = %d %s", rec.Code, rec.Body.String())
	}
}

// A small document whose links filled in would be past what a dashboard may hold is refused before it is filled.
func TestTransferRefusesPrivateLibraryContentPastWhatADashboardHolds(t *testing.T) {
	hs := newHarness(t)
	lib := hs.createLibrary(writer, "cpu", "private", libPanel("up"))
	keys := make([]string, 50)
	for i := range keys {
		keys[i] = fmt.Sprintf("p%d", i)
	}
	id := hs.create(writer, linkedDoc("web", lib.ID, keys...), "private").Dashboard.Metadata.ID
	hs.lib.rows[lib.ID].Panel.Title = strings.Repeat("x", 100<<10)
	rec := hs.do(writer, http.MethodPut, "/"+id+"/owner", map[string]any{"owner_user_id": otherWriter.UserID})
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("transfer = %d %.200s", rec.Code, rec.Body.String())
	}
	// refused on the count of the links, before any is filled in: the size check of the filled document says otherwise
	if !strings.Contains(rec.Body.String(), "private library panels") {
		t.Fatalf("refused after it was filled in: %.200s", rec.Body.String())
	}
	if got := hs.store.rows[id]; got.Owner != writer.UserID || got.Doc.Spec.Panels["p0"].Library == nil || len(got.Grants) != 0 {
		t.Fatalf("the dashboard moved: %s", got.Owner)
	}
}

// Every refusal code the documents give with a 403 or a 409 is in the body of a write's refusal.
func TestARefusalAnswersTheCodeTheDocumentsGive(t *testing.T) {
	text, err := os.ReadFile("../../../../docs/dashboards.md")
	if err != nil {
		t.Fatal(err)
	}
	found := regexp.MustCompile("(403|409) `([a-z_]+)`").FindAllStringSubmatch(string(text), -1)
	if len(found) == 0 {
		t.Fatal("the documents name no code")
	}
	hs := newHarness(t)
	for _, m := range found {
		status, _ := strconv.Atoi(m[1])
		rec := httptest.NewRecorder()
		hs.api.begin(httptest.NewRequest(http.MethodPut, "/x", nil), writer, ActionUpdate).fail(rec, status, m[2], "detail", nil)
		if codeOf(rec) != m[2] {
			t.Errorf("%d %s is answered %s", status, m[2], rec.Body.String())
		}
	}
}

func TestTransferKeepsTheOldOwnerAnEditorAndNumbersATakenName(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
	hs.create(otherWriter, doc("web"), "private")
	rec := hs.do(writer, http.MethodPut, "/"+id+"/owner", map[string]any{"owner_user_id": otherWriter.UserID})
	var out transferAnswer
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil || out.Name != "web-2" || out.RenamedFrom != "web" || out.Owner.ID != otherWriter.UserID {
		t.Fatalf("transfer = %d %s", rec.Code, rec.Body.String())
	}
	mine, code := hs.read(writer, id)
	if code != http.StatusOK || !mine.CanEdit || mine.Owner != otherWriter.UserID {
		t.Fatalf("the old owner = %d %+v", code, mine)
	}
	theirs, _ := hs.read(otherWriter, id)
	if theirs.TransferredBy == nil || theirs.TransferredBy.By.ID != writer.UserID {
		t.Fatalf("the new owner is told %+v", theirs.TransferredBy)
	}
	// the old owner gives it on no more
	if rec := hs.giveTo(writer, id, "user", reader.UserID, "view"); rec.Code == http.StatusOK {
		t.Fatalf("the old owner gave it: %s", rec.Body.String())
	}
	if rec := hs.do(writer, http.MethodPut, "/"+id+"/owner", map[string]any{"owner_user_id": writer.UserID}); rec.Code == http.StatusOK {
		t.Fatalf("the old owner took it back: %s", rec.Body.String())
	}
}

// The old owner's private library panel: filled in while nobody else reads the dashboard, else left linked and named.
func TestTransferAndTheOldOwnersPrivateLibraryPanel(t *testing.T) {
	for _, given := range []bool{false, true} {
		t.Run(fmt.Sprintf("given=%v", given), func(t *testing.T) {
			hs := newHarness(t)
			lib := hs.createLibrary(writer, "cpu", "private", libPanel("own_private_expr"))
			id := hs.create(writer, linkedDoc("web", lib.ID, "p1"), "private").Dashboard.Metadata.ID
			if given {
				hs.gave(writer, id, "user", reader.UserID, "view")
			}
			rec := hs.do(writer, http.MethodPut, "/"+id+"/owner", map[string]any{"owner_user_id": otherWriter.UserID})
			var out transferAnswer
			if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil {
				t.Fatalf("transfer = %d %s", rec.Code, rec.Body.String())
			}
			linked := hs.store.rows[id].Doc.Spec.Panels["p1"].Library != nil
			if !given && (out.Unlinked != 1 || linked) {
				t.Fatalf("alone: %+v, linked %v", out, linked)
			}
			if given && (out.Unlinked != 0 || !linked || len(out.PrivatePanels) != 1) {
				t.Fatalf("given: %+v, linked %v", out, linked)
			}
			if strings.Contains(rec.Body.String(), "own_private_expr") {
				t.Fatalf("the answer carries the panel: %s", rec.Body.String())
			}
		})
	}
}

// An administrator who moves a shared dashboard is not told its private panels' content, and view only is not changed
// by a transfer.
func TestTransferOfASharedOneByAnAdministrator(t *testing.T) {
	hs := newHarness(t)
	e := hs.setAccess(writer, hs.create(writer, doc("web"), "shared"), "owner")
	id := e.Dashboard.Metadata.ID
	rec := hs.do(clusterAdmin, http.MethodPut, "/"+id+"/owner", map[string]any{"owner_user_id": otherWriter.UserID})
	if got := hs.store.rows[id]; rec.Code != http.StatusOK || got.Owner != otherWriter.UserID || got.EditAccess != "owner" {
		t.Fatalf("transfer = %d %s, %+v", rec.Code, rec.Body.String(), got)
	}
}

// A view-only team dashboard the administrator sees is not theirs to rename: the name and folder of shared ones alone.
func TestAdminDoesNotRenameAViewOnlyTeamDashboard(t *testing.T) {
	th := newTeamHarness(t)
	e := th.setAccess(infraOne, th.shareWithInfra(), "owner")
	d := e.Dashboard
	d.Metadata.Name = "theirs"
	rec := th.do(clusterAdmin, http.MethodPut, "/"+d.Metadata.ID, map[string]any{"dashboard": d})
	if rec.Code != http.StatusForbidden || th.store.rows[d.Metadata.ID].Doc.Metadata.Name != "web" {
		t.Fatalf("rename of a view-only team dashboard = %d %s", rec.Code, rec.Body.String())
	}
}

// The new owner is not told of their own access from before it was theirs, and a name that could not be read is said
// to be unread, not a deleted person's.
func TestAccessNotesLeaveOutTheOwnersOwnAndSayAnUnreadName(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
	if rec := hs.do(clusterAdmin, http.MethodPost, "/"+id+"/admin-access", nil); rec.Code != http.StatusOK {
		t.Fatalf("access = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(writer, http.MethodPut, "/"+id+"/owner", map[string]any{"owner_user_id": clusterAdmin.UserID}); rec.Code != http.StatusOK {
		t.Fatalf("transfer = %d %s", rec.Code, rec.Body.String())
	}
	got, code := hs.read(clusterAdmin, id)
	if code != http.StatusOK || len(got.AdminAccess) != 0 || got.TransferredBy == nil || got.TransferredBy.NameUnread {
		t.Fatalf("the new owner is told = %d %+v %+v", code, got.AdminAccess, got.TransferredBy)
	}
	hs.api.Grants.(*memGrants).peopleFail = errors.New("no database")
	if got, _ = hs.read(clusterAdmin, id); got.TransferredBy == nil || !got.TransferredBy.NameUnread {
		t.Fatalf("an unread name = %+v", got.TransferredBy)
	}
}
