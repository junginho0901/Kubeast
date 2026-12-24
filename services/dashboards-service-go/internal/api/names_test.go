package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// A name is unique among its owner's dashboards of a folder alone, so only the owner renames a dashboard or moves it
// to another folder: another person's save that would do it is refused with the owner row, their restore of a version
// saved under the old name keeps the name and folder the dashboard has now, and their save that keeps both goes through.
func TestOnlyTheOwnerRenamesOrMovesADashboard(t *testing.T) {
	hs := newHarness(t)
	created := hs.create(writer, doc("web"), "shared")
	id := created.Dashboard.Metadata.ID
	renamed := created.Dashboard
	renamed.Metadata.Name = "web-2"
	if rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": renamed}); rec.Code != http.StatusOK {
		t.Fatalf("the owner's rename = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	current := renamed
	current.Metadata.Version = 2
	for _, c := range []struct{ name, newName, newFolder string }{
		{"rename", "taken-by-me", "team-a"},
		{"move", "web-2", "team-b"},
	} {
		d := current
		d.Metadata.Name, d.Metadata.Folder = c.newName, c.newFolder
		rec := hs.do(otherWriter, http.MethodPut, "/"+id, map[string]any{"dashboard": d})
		if rec.Code != http.StatusForbidden || !strings.Contains(detail(t, rec), "owner") {
			t.Fatalf("another person's %s = %d %s", c.name, rec.Code, rec.Body.String())
		}
		if row := one(t, hs.rows.take()); row.Result != audit.ResultFailure || row.Error != errPermission || field(t, row.After, "permission") != "owner" {
			t.Fatalf("its row = %+v after %s", row, row.After)
		}
	}
	rec := hs.do(otherWriter, http.MethodPost, "/"+id+"/versions/1/restore", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("another person's restore of the version named web = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Action != ActionRestore || row.Error != "" || field(t, row.After, "name") != "web-2" {
		t.Fatalf("its row = %+v after %s", row, row.After)
	}
	current.Metadata.Version = 3
	current.Metadata.Title = "Changed by another"
	if rec := hs.do(otherWriter, http.MethodPut, "/"+id, map[string]any{"dashboard": current}); rec.Code != http.StatusOK {
		t.Fatalf("another person's save that keeps the name and folder = %d %s", rec.Code, rec.Body.String())
	}
	if got := hs.store.rows[id].Doc.Metadata; got.Name != "web-2" || got.Folder != "team-a" || got.Version != 4 {
		t.Fatalf("the dashboard is %+v", got)
	}
}

// An import whose title gives no name (no ASCII letter or digit, or none) is named "imported-" and the end of its id:
// two of one person in one folder take a name each, without the numbered names of a title's.
func TestAnUntitledImportIsNamedByItsID(t *testing.T) {
	hs := newHarness(t)
	for _, title := range []string{"노드 대시보드", "노드 대시보드", "", "—"} {
		src, _ := json.Marshal(map[string]any{"title": title, "schemaVersion": 39,
			"panels": []any{map[string]any{"id": 1, "type": "stat", "title": "Up", "gridPos": map[string]int{"x": 0, "y": 0, "w": 6, "h": 4},
				"targets": []any{map[string]string{"refId": "A", "expr": "up"}}}}})
		rec, got := hs.importDoc(writer, map[string]any{"grafana": json.RawMessage(src), "cluster": "c1", "folder": "team-a"})
		if rec.Code != http.StatusCreated {
			t.Fatalf("%q: import = %d %s", title, rec.Code, rec.Body.String())
		}
		id := got.Dashboard.Metadata.ID
		if want := "imported-" + strings.ReplaceAll(id, "-", "")[24:]; got.Dashboard.Metadata.Name != want || got.RenamedFrom != "" {
			t.Fatalf("%q: named %q (renamed from %q), want %q", title, got.Dashboard.Metadata.Name, got.RenamedFrom, want)
		}
	}
	src := json.RawMessage(`{"title":"Imported","schemaVersion":39,"panels":[{"id":1,"type":"stat","title":"Up","gridPos":{"x":0,"y":0,"w":6,"h":4},"targets":[{"refId":"A","expr":"up"}]}]}`)
	if _, got := hs.importDoc(writer, map[string]any{"grafana": src, "cluster": "c1", "folder": "team-a"}); got.Dashboard.Metadata.Name != "imported" {
		t.Fatalf("a title that gives a name: %q", got.Dashboard.Metadata.Name)
	}
}

// The preview of an import whose title gives no name says the import's rule, "imported-" and the end of the id the
// import makes, which it does not have: the name the import then stores is that rule with its id. A name the body
// sends, and a title that gives one, read as the import stores them.
func TestThePreviewOfAnUntitledImportSaysTheNameRuleTheImportFollows(t *testing.T) {
	hs := newHarness(t)
	grafana := func(title string) json.RawMessage {
		src, _ := json.Marshal(map[string]any{"title": title, "schemaVersion": 39,
			"panels": []any{map[string]any{"id": 1, "type": "stat", "title": "Up", "gridPos": map[string]int{"x": 0, "y": 0, "w": 6, "h": 4},
				"targets": []any{map[string]string{"refId": "A", "expr": "up"}}}}})
		return src
	}
	preview := func(body map[string]any) previewAnswer {
		t.Helper()
		rec := hs.do(reader, http.MethodPost, "/import/preview", body)
		var got previewAnswer
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != http.StatusOK || !got.Valid || got.Dashboard == nil {
			t.Fatalf("preview = %d %s", rec.Code, rec.Body.String())
		}
		return got
	}
	for _, title := range []string{"", "—"} {
		body := map[string]any{"grafana": grafana(title), "cluster": "c1", "folder": "team-a"}
		said := preview(body).Dashboard.Metadata.Name
		if said != untitledPattern || !strings.HasPrefix(said, "imported-") {
			t.Fatalf("%q: the preview names it %q, want %q", title, said, untitledPattern)
		}
		rec, got := hs.importDoc(writer, body)
		if rec.Code != http.StatusCreated {
			t.Fatalf("%q: import = %d %s", title, rec.Code, rec.Body.String())
		}
		id := got.Dashboard.Metadata.ID
		if got.Dashboard.Metadata.Name != untitledName(id) || got.Dashboard.Metadata.Name != "imported-"+strings.ReplaceAll(id, "-", "")[24:] {
			t.Fatalf("%q: the import named it %q, not the rule the preview said with its id %s", title, got.Dashboard.Metadata.Name, id)
		}
	}
	if got := preview(map[string]any{"grafana": grafana(""), "cluster": "c1", "name": "mine"}).Dashboard.Metadata.Name; got != "mine" {
		t.Fatalf("an untitled preview with a name sent: %q", got)
	}
	if got := preview(map[string]any{"grafana": grafana("Web Red"), "cluster": "c1"}).Dashboard.Metadata.Name; got != "web-red" {
		t.Fatalf("a titled preview: %q", got)
	}
}
