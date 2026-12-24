package api

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

type trashAnswer struct {
	Items []struct {
		ID        string `json:"id"`
		Name      string `json:"name"`
		DeletedAt string `json:"deleted_at"`
		PurgeAt   string `json:"purge_at"`
	} `json:"items"`
	KeepDays int  `json:"keep_days"`
	More     bool `json:"more"`
}

func (hs *harness) trash(p auth.TokenPayload) (trashAnswer, int) {
	hs.t.Helper()
	rec := hs.do(p, http.MethodGet, "/trash", nil)
	var a trashAnswer
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &a); err != nil {
			hs.t.Fatal(err)
		}
	}
	return a, rec.Code
}

func (hs *harness) remove(p auth.TokenPayload, id string) {
	hs.t.Helper()
	if rec := hs.do(p, http.MethodDelete, "/"+id, nil); rec.Code != http.StatusNoContent {
		hs.t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
}

func TestADeletedDashboardIsListedAndComesBackAtItsVersionWithItsRow(t *testing.T) {
	hs, _ := newTrashHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	if l, code := hs.trash(writer); code != http.StatusOK || len(l.Items) != 0 {
		t.Fatalf("the trash before a delete = %d %+v", code, l)
	}
	hs.remove(writer, id)
	l, code := hs.trash(otherWriter)
	if code != http.StatusOK || len(l.Items) != 1 || l.Items[0].ID != id || l.Items[0].Name != "web" || l.KeepDays != 30 ||
		l.Items[0].DeletedAt != "2026-12-01T09:00:00Z" || l.Items[0].PurgeAt != "2026-12-31T09:00:00Z" {
		t.Fatalf("the trash after a delete = %d %+v", code, l)
	}
	if rec := hs.do(writer, http.MethodGet, "/"+id, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("a deleted dashboard reads %d", rec.Code)
	}
	rec := hs.do(otherWriter, http.MethodPost, "/"+id+"/undelete", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("undelete = %d %s", rec.Code, rec.Body.String())
	}
	var e envelope
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil || e.Dashboard.Metadata.ID != id || e.Dashboard.Metadata.Version != 1 || e.Owner != writer.UserID {
		t.Fatalf("undelete answered %+v (%v)", e, err)
	}
	row := one(t, hs.rows.take())
	if row.Action != ActionUndelete || row.Result != audit.ResultSuccess || row.Service != audit.ServiceDashboards || row.TargetType != "dashboard" ||
		row.TargetID != id || row.Cluster != "c1" || row.ActorUserID != otherWriter.UserID || field(t, row.After, "name") != "web" {
		t.Fatalf("undelete row = %+v", row)
	}
	if hs.get(writer, id).Dashboard.Metadata.Name != "web" {
		t.Fatal("the dashboard is not read after its undelete")
	}
	if l, _ := hs.trash(writer); len(l.Items) != 0 {
		t.Fatalf("the trash after an undelete = %+v", l)
	}
}

func TestTheTrashShowsAndRestoresOnlyWhatThePersonCouldChange(t *testing.T) {
	hs, _ := newTrashHarness(t)
	shared := hs.create(writer, doc("shared"), "shared").Dashboard.Metadata.ID
	private := hs.create(writer, doc("private"), "private").Dashboard.Metadata.ID
	hs.remove(writer, shared)
	hs.remove(writer, private)
	if l, _ := hs.trash(writer); len(l.Items) != 2 {
		t.Fatalf("the owner's trash = %+v", l)
	}
	if l, code := hs.trash(otherWriter); code != http.StatusOK || len(l.Items) != 1 || l.Items[0].ID != shared {
		t.Fatalf("another writer's trash = %d %+v", code, l)
	}
	for name, p := range map[string]auth.TokenPayload{"elsewhere": elsewhere, "limited": limited} {
		if l, code := hs.trash(p); code != http.StatusOK || len(l.Items) != 0 {
			t.Fatalf("%s's trash = %d %+v", name, code, l)
		}
	}
	for name, p := range map[string]auth.TokenPayload{"reader": reader, "nobody": nobody} {
		if _, code := hs.trash(p); code != http.StatusForbidden {
			t.Fatalf("%s's trash = %d, want 403", name, code)
		}
	}
	if l, _ := hs.trash(admin); len(l.Items) != 1 {
		t.Fatalf("an admin's trash holds the shared one and not another's private one: %+v", l)
	}
	want := map[string]struct {
		p      auth.TokenPayload
		id     string
		status int
		code   string
	}{
		"reader":          {reader, shared, http.StatusForbidden, errPermission},
		"nobody":          {nobody, shared, http.StatusNotFound, errNotFound},
		"limited":         {limited, shared, http.StatusForbidden, errNamespaceLimited},
		"another cluster": {elsewhere, shared, http.StatusNotFound, errNotFound},
		"a private one":   {otherWriter, private, http.StatusNotFound, errNotFound},
	}
	for name, c := range want {
		if rec := hs.do(c.p, http.MethodPost, "/"+c.id+"/undelete", nil); rec.Code != c.status {
			t.Fatalf("%s: undelete = %d %s, want %d", name, rec.Code, rec.Body.String(), c.status)
		}
		row := one(t, hs.rows.take())
		if row.Action != ActionUndelete || row.Result != audit.ResultFailure || row.Error != c.code {
			t.Fatalf("%s: row = %+v", name, row)
		}
	}
	if l, _ := hs.trash(writer); len(l.Items) != 2 {
		t.Fatalf("the refused undeletes changed the trash: %+v", l)
	}
}

func TestAnUndeleteRefusesAPastDashboardANameTakenAndAGoneLibraryPanel(t *testing.T) {
	hs, tr := newTrashHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	hs.remove(writer, id)
	hs.create(writer, doc("web"), "shared") // the name is taken now
	rec := hs.do(writer, http.MethodPost, "/"+id+"/undelete", nil)
	if row := one(t, hs.rows.take()); rec.Code != http.StatusConflict || row.Error != errNameTaken || row.Result != audit.ResultFailure {
		t.Fatalf("a name taken = %d %s, row %+v", rec.Code, rec.Body.String(), row)
	}
	if l, _ := hs.trash(writer); len(l.Items) != 1 {
		t.Fatalf("a refused undelete left the trash %+v", l)
	}
	tr.expired[id] = true
	if l, _ := hs.trash(writer); len(l.Items) != 0 {
		t.Fatalf("a dashboard past its days is listed: %+v", l)
	}
	rec = hs.do(writer, http.MethodPost, "/"+id+"/undelete", nil)
	if row := one(t, hs.rows.take()); rec.Code != http.StatusNotFound || row.Error != errNotFound {
		t.Fatalf("a past dashboard = %d, row %+v", rec.Code, row)
	}

	lib := hs.createLibrary(writer, "cpu", "shared", libPanel("up"))
	linked := hs.create(writer, linkedDoc("linked", lib.ID, "p1"), "shared").Dashboard.Metadata.ID
	hs.remove(writer, linked)
	hs.lib.deleted[lib.ID] = true
	rec = hs.do(writer, http.MethodPost, "/"+linked+"/undelete", nil)
	if row := one(t, hs.rows.take()); rec.Code != http.StatusConflict || row.Error != errLibraryMissing {
		t.Fatalf("a library panel gone = %d %s, row %+v", rec.Code, rec.Body.String(), row)
	}
}

func TestAnUndeleteLinksTheLibraryPanelsAgainWithTheirRows(t *testing.T) {
	hs, _ := newTrashHarness(t)
	lib := hs.createLibrary(writer, "cpu", "shared", libPanel("up"))
	id := hs.create(writer, linkedDoc("linked", lib.ID, "p1", "p2"), "shared").Dashboard.Metadata.ID
	hs.remove(writer, id)
	if hs.lib.usesOf(lib.ID) != 0 {
		t.Fatal("a deleted dashboard still uses the library panel")
	}
	if rec := hs.do(writer, http.MethodPost, "/"+id+"/undelete", nil); rec.Code != http.StatusOK {
		t.Fatalf("undelete = %d %s", rec.Code, rec.Body.String())
	}
	if hs.lib.usesOf(lib.ID) != 1 {
		t.Fatal("the undeleted dashboard does not use the library panel")
	}
	got := hs.rows.take()
	actions := map[string]int{}
	for _, r := range got {
		actions[r.Action]++
	}
	if len(got) != 3 || actions[ActionUndelete] != 1 || actions[ActionLibraryConnect] != 2 {
		t.Fatalf("rows = %v", actions)
	}
}

func TestUndeleteRemovesTheExpiredAndLeavesOneRowWithTheCount(t *testing.T) {
	hs, tr := newTrashHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	hs.remove(writer, id)
	before := tr.purges
	hs.do(writer, http.MethodPost, "/"+id+"/undelete", nil)
	if got := hs.rows.take(); len(got) != 1 || tr.purges != before+1 {
		t.Fatalf("with nothing expired: rows %d, purges %d more", len(got), tr.purges-before)
	}
	hs.remove(writer, id)
	tr.purged = 3
	hs.do(writer, http.MethodPost, "/"+id+"/undelete", nil)
	got := hs.rows.take()
	if len(got) != 2 || got[1].Action != ActionPurge || got[1].Result != audit.ResultSuccess || got[1].ActorUserID != writer.UserID ||
		field(t, got[1].After, "removed") != float64(3) || field(t, got[1].After, "keep_days") != float64(30) {
		t.Fatalf("rows = %+v", got)
	}
	// a refused undelete purges nothing
	hs.remove(writer, id)
	before = tr.purges
	hs.do(reader, http.MethodPost, "/"+id+"/undelete", nil)
	if tr.purges != before {
		t.Fatal("a refused undelete purged")
	}
}

func TestTheTrashRoutesAreOffWithoutAStoreAndAnUndeleteReadsNoBody(t *testing.T) {
	hs := newHarnessWithoutTrash(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	if _, code := hs.trash(writer); code != http.StatusNotFound {
		t.Fatalf("the trash without a store = %d", code)
	}
	if rec := hs.do(writer, http.MethodPost, "/"+id+"/undelete", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("undelete without a store = %d", rec.Code)
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Fatalf("a route that is off left rows %+v", got)
	}

	hs, _ = newTrashHarness(t)
	id = hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	hs.remove(writer, id)
	if rec := hs.do(writer, http.MethodPost, "/"+id+"/undelete", `{"x":1}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("a body = %d", rec.Code)
	}
	if rec := hs.do(writer, http.MethodPost, "/not-an-id/undelete", nil); rec.Code != http.StatusBadRequest {
		t.Fatalf("a bad id = %d", rec.Code)
	}
	if got := hs.rows.take(); len(got) != 2 || got[0].Result != audit.ResultFailure {
		t.Fatalf("rows = %+v", got)
	}
	if rec := hs.do(writer, http.MethodPost, "/"+id+"/undelete", `{}`); rec.Code != http.StatusOK {
		t.Fatalf("an empty object = %d", rec.Code)
	}
}

func TestTheWritableClustersFollowTheRuleOfAChange(t *testing.T) {
	for name, c := range map[string]struct {
		p      auth.TokenPayload
		cl     string
		expect bool
	}{
		"writer c1":      {writer, "c1", true},
		"writer c2":      {writer, "c2", false},
		"reader c1":      {reader, "c1", false},
		"limited c1":     {limited, "c1", false},
		"admin c1":       {admin, "c1", true},
		"elsewhere c2":   {elsewhere, "c2", true},
		"writer every":   {writer, "*", false},
		"admin every":    {admin, "*", true},
		"admin empty":    {admin, "", true},
		"nobody c1":      {nobody, "c1", false},
		"limited others": {limited, "c2", false},
	} {
		want := refusalOf(c.p, PermWrite, c.cl) == nil
		if want != c.expect {
			t.Fatalf("%s: the rule says %v", name, want)
		}
		if got := writableClusters(c.p).Has(c.cl); got != want {
			t.Fatalf("%s: writableClusters.Has = %v, the rule %v", name, got, want)
		}
	}
}

func TestADeleteAlsoRemovesWhatIsPastItsDaysAndAReadOfTheTrashDoesNot(t *testing.T) {
	hs, tr := newTrashHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	tr.purged = 2
	if rec := hs.do(writer, http.MethodDelete, "/"+id, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d", rec.Code)
	}
	got := hs.rows.take()
	if len(got) != 2 || got[0].Action != ActionDelete || got[1].Action != ActionPurge || got[1].ActorUserID != writer.UserID ||
		field(t, got[1].After, "removed") != float64(2) {
		t.Fatalf("rows after a delete = %+v", got)
	}
	// a delete that is refused purges nothing
	before := tr.purges
	hs.do(reader, http.MethodDelete, "/"+id, nil)
	hs.rows.take()
	if tr.purges != before {
		t.Fatal("a refused delete purged")
	}
	// a read of the trash purges nothing, whoever reads and whatever is past its days
	tr.purged = 4
	before = tr.purges
	if _, code := hs.trash(otherWriter); code != http.StatusOK {
		t.Fatalf("trash = %d", code)
	}
	if got = hs.rows.take(); len(got) != 0 || tr.purges != before {
		t.Fatalf("a read of the trash purged: rows %+v, %d purges", got, tr.purges-before)
	}
}

func TestTheNotesOfADeletedDashboardAreKeptAndComeBackWithIt(t *testing.T) {
	hs, _ := newTrashHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	if _, rec := hs.addNote(writer, id, map[string]any{"time": "2026-12-01T10:00:00Z", "text": "deploy"}); rec.Code != http.StatusCreated {
		t.Fatalf("add = %d", rec.Code)
	}
	hs.remove(writer, id)
	if _, code := hs.notes(writer, id, ""); code != http.StatusNotFound {
		t.Fatalf("the notes of a deleted dashboard read %d", code)
	}
	if rec := hs.do(writer, http.MethodPost, "/"+id+"/undelete", nil); rec.Code != http.StatusOK {
		t.Fatalf("undelete = %d", rec.Code)
	}
	if l, code := hs.notes(writer, id, ""); code != http.StatusOK || len(l.Annotations) != 1 || l.Annotations[0].Text != "deploy" {
		t.Fatalf("the notes after an undelete = %d %+v", code, l)
	}
}

func TestAnUndeleteAnswersAnIDThePersonMayNotKnowOfAsOneThatIsNotThere(t *testing.T) {
	hs, _ := newTrashHarness(t)
	shared := hs.create(writer, doc("shared"), "shared").Dashboard.Metadata.ID
	private := hs.create(writer, doc("private"), "private").Dashboard.Metadata.ID
	hs.remove(writer, shared)
	hs.remove(writer, private)
	const none = "00000000-0000-4000-8000-000000000000"
	for name, c := range map[string]struct {
		p  auth.TokenPayload
		id string
	}{
		"another's private one": {otherWriter, private},
		"of another cluster":    {elsewhere, shared},
		"with no permission":    {nobody, shared},
	} {
		want := hs.do(c.p, http.MethodPost, "/"+none+"/undelete", nil)
		got := hs.do(c.p, http.MethodPost, "/"+c.id+"/undelete", nil)
		if got.Code != http.StatusNotFound || got.Code != want.Code || got.Body.String() != want.Body.String() {
			t.Errorf("%s: undelete = %d %s, an id of none = %d %s", name, got.Code, got.Body.String(), want.Code, want.Body.String())
		}
		hs.rows.take()
	}
}
