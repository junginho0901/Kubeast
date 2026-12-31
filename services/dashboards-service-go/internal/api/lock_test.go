package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

func lockedDoc(d model.Dashboard, locked bool) model.Dashboard {
	ext := map[string]json.RawMessage{}
	for k, v := range d.Spec.Ext {
		ext[k] = v
	}
	if locked {
		ext[model.ExtEditable] = json.RawMessage("false")
	} else {
		ext[model.ExtEditable] = json.RawMessage("true")
	}
	d.Spec.Ext = ext
	return d
}

func (hs *harness) put(p auditPerson, d model.Dashboard, visibility string) (*httptest.ResponseRecorder, envelope) {
	hs.t.Helper()
	rec := hs.do(p, http.MethodPut, "/"+d.Metadata.ID, map[string]any{"dashboard": d, "visibility": visibility})
	var got envelope
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			hs.t.Fatal(err)
		}
	}
	return rec, got
}

// A locked dashboard (spec.ext.editable false) takes no write of its document: every way the server changes one — a save
// (update, rename, move to a folder, visibility), a patch (the AI's and the editor's), a restore of a version and a
// delete — is 409 dashboard_locked, with its row, whoever asks (the owner, another writer, an admin), and the dashboard
// is as it was. A save that only unlocks goes through. What is not the document (a note) is still taken.
func TestALockedDashboardTakesNoWriteButAnUnlock(t *testing.T) {
	hs := newHarness(t)
	created := hs.create(writer, doc("web"), "shared")
	id := created.Dashboard.Metadata.ID
	// version 2 differs from version 1 by more than the lock, so a restore of version 1 is no unlock
	edited := created.Dashboard
	edited.Metadata.Title = "Edited"
	rec, second := hs.put(writer, edited, "shared")
	if rec.Code != http.StatusOK {
		t.Fatalf("edit = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	// locking an unlocked dashboard is a save as any other
	rec, locked := hs.put(writer, lockedDoc(second.Dashboard, true), "shared")
	if rec.Code != http.StatusOK || !locked.Dashboard.Locked() {
		t.Fatalf("lock = %d %s", rec.Code, rec.Body.String())
	}
	row := one(t, hs.rows.take())
	if row.Action != ActionUpdate || row.Result != audit.ResultSuccess || !strings.Contains(string(row.After), `"locked":true`) {
		t.Fatalf("lock row = %+v", row)
	}
	version := locked.Dashboard.Metadata.Version

	for _, p := range []auditPerson{writer, otherWriter, admin} {
		for _, action := range writes {
			method, path, body := hs.writeCall(id, action)
			rec := hs.do(p, method, path, body)
			row := one(t, hs.rows.take())
			// what only the owner changes is refused as before for another person, the lock or not; the cluster's
			// administrator renames and moves another's shared one, so meets the lock there
			ownerAlone := p.UserID != writer.UserID && (action == "visibility" || p.UserID != admin.UserID && (action == "rename" || action == "move"))
			if ownerAlone {
				if rec.Code != http.StatusForbidden {
					t.Errorf("%s by %s = %d, want 403", action, p.UserID, rec.Code)
				}
				continue
			}
			if rec.Code != http.StatusConflict || row.Error != errLocked || row.Result != audit.ResultFailure {
				t.Errorf("%s %s by %s = %d %s, row %+v", action, path, p.UserID, rec.Code, rec.Body.String(), row)
			}
		}
	}
	if got := hs.get(writer, id); got.Dashboard.Metadata.Version != version || got.Dashboard.Metadata.Title != "Edited" || !got.Dashboard.Locked() {
		t.Fatalf("a refused write changed the dashboard: %+v", got.Dashboard.Metadata)
	}

	// not the document: a note
	if _, rec := hs.addNote(writer, id, map[string]any{"time": "2026-12-01T10:00:00+09:00", "text": "note"}); rec.Code != http.StatusCreated {
		t.Fatalf("a note on a locked dashboard = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()

	// unlocking and changing a thing in the same save is refused, as is unlocking while the visibility changes
	both := lockedDoc(locked.Dashboard, false)
	both.Metadata.Title = "Changed with the unlock"
	if rec, _ := hs.put(writer, both, "shared"); rec.Code != http.StatusConflict {
		t.Fatalf("unlock and change = %d %s", rec.Code, rec.Body.String())
	}
	if rec, _ := hs.put(writer, lockedDoc(locked.Dashboard, false), "private"); rec.Code != http.StatusConflict {
		t.Fatalf("unlock and visibility = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	// a save that keeps it locked and changes nothing changes nothing: refused too
	if rec, _ := hs.put(writer, locked.Dashboard, "shared"); rec.Code != http.StatusConflict {
		t.Fatalf("a save that keeps the lock = %d", rec.Code)
	}
	hs.rows.take()

	// unlock only: by the owner, or by another who may write it
	rec, unlocked := hs.put(otherWriter, lockedDoc(locked.Dashboard, false), "shared")
	if rec.Code != http.StatusOK || unlocked.Dashboard.Locked() {
		t.Fatalf("unlock = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Result != audit.ResultSuccess || !strings.Contains(string(row.After), `"locked":false`) {
		t.Fatalf("unlock row = %+v", row)
	}
	// and the dashboard takes writes again; the lock is no permission, so one who may not write is refused as before
	if rec, _ := hs.put(writer, func() model.Dashboard { d := unlocked.Dashboard; d.Metadata.Title = "Free"; return d }(), "shared"); rec.Code != http.StatusOK {
		t.Fatalf("write after unlock = %d %s", rec.Code, rec.Body.String())
	}
}

// The unlock by a patch of the one value goes through; a patch that also changes another value does not.
func TestALockedDashboardIsUnlockedByAPatchOfTheLockAlone(t *testing.T) {
	hs := newHarness(t)
	created := hs.create(writer, doc("web"), "shared")
	id := created.Dashboard.Metadata.ID
	_, locked := hs.put(writer, lockedDoc(created.Dashboard, true), "shared")
	v := locked.Dashboard.Metadata.Version
	more := operations(t, `[{"op":"replace","path":"/spec/ext/editable","value":true},{"op":"replace","path":"/metadata/title","value":"X"}]`)
	if rec, _ := hs.patchDoc(writer, id, map[string]any{"version": v, "operations": more}); rec.Code != http.StatusConflict {
		t.Fatalf("a patch that unlocks and changes the title = %d %s", rec.Code, rec.Body.String())
	}
	one1 := operations(t, `[{"op":"replace","path":"/spec/ext/editable","value":true}]`)
	if rec, got := hs.patchDoc(writer, id, map[string]any{"version": v, "operations": one1}); rec.Code != http.StatusOK || got.Dashboard.Locked() {
		t.Fatalf("a patch of the lock alone = %d %s", rec.Code, rec.Body.String())
	}
}

// A file that holds editable: false comes in locked, and its report says so.
func TestAnImportOfAFileThatIsNotEditableComesInLockedAndSaysSo(t *testing.T) {
	hs := newHarness(t)
	src := `{"title":"Fixed","schemaVersion":39,"editable":false,"panels":[{"id":1,"type":"stat","title":"Up","gridPos":{"x":0,"y":0,"w":6,"h":4},"targets":[{"refId":"A","expr":"up"}]}]}`
	rec, got := hs.importDoc(writer, map[string]any{"grafana": json.RawMessage(src), "cluster": "c1"})
	if rec.Code != http.StatusCreated || !got.Dashboard.Locked() || !got.Report.Locked {
		t.Fatalf("import = %d locked=%v report=%+v", rec.Code, got.Dashboard.Locked(), got.Report)
	}
	prev := hs.do(reader, http.MethodPost, "/import/preview", map[string]any{"grafana": json.RawMessage(src), "cluster": "c1"})
	var pv previewAnswer
	if err := json.Unmarshal(prev.Body.Bytes(), &pv); err != nil || pv.Report == nil || !pv.Report.Locked {
		t.Fatalf("preview = %d %s", prev.Code, prev.Body.String())
	}
	if rec := hs.do(writer, http.MethodDelete, "/"+got.Dashboard.Metadata.ID, nil); rec.Code != http.StatusConflict {
		t.Fatalf("deleting the locked import = %d", rec.Code)
	}
}

// The check on the held row decides, not a read before it: a row locked after that read still refuses, and only the
// save that does nothing but unlock passes.
func TestTheLockIsDecidedOnTheRowTheWriteHolds(t *testing.T) {
	d := doc("web")
	held := store.Held{Owner: "u", Visibility: store.Shared, Cluster: "c1", Locked: true, Current: &d}
	locked := lockedDoc(d, true)
	held.Current = &locked
	if e := lockRefusal(store.Held{Owner: "u"}, &d, "shared", nil, ""); e != nil {
		t.Fatalf("a row that is not locked refuses: %v", e)
	}
	if e := lockRefusal(held, &d, store.Shared, nil, ""); e != nil {
		t.Fatalf("a save that only unlocks was refused: %v", e)
	}
	changed := d
	changed.Metadata.Title = "x"
	for name, e := range map[string]*refusal{
		"other change": lockRefusal(held, &changed, store.Shared, nil, ""),
		"visibility":   lockRefusal(held, &d, store.Private, nil, ""),
		"delete":       lockRefusal(held, nil, "", nil, ""),
		"still locked": lockRefusal(held, &locked, store.Shared, nil, ""),
	} {
		if e == nil || e.status != http.StatusConflict || e.code != errLocked {
			t.Errorf("%s: %+v", name, e)
		}
	}
}
