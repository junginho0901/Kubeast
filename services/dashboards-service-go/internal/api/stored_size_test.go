package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// tooLargeRow checks the one row of a refusal past a cap: invalid, with the bytes and the cap.
func tooLargeRow(t *testing.T, hs *harness, action string, limit int) {
	t.Helper()
	row := one(t, hs.rows.take())
	if row.Action != action || row.Result != audit.ResultFailure || row.Error != errInvalid ||
		field(t, row.After, "limit_bytes") != float64(limit) {
		t.Fatalf("row = %+v after %s", row, row.After)
	}
	if b, _ := field(t, row.After, "bytes").(float64); int(b) <= limit {
		t.Fatalf("row after %s: bytes at most the cap", row.After)
	}
}

// withDescription gives d a description that makes size(d) n bytes; d has none.
func withDescription(t *testing.T, d model.Dashboard, size func(*model.Dashboard) (int, error), n int) model.Dashboard {
	t.Helper()
	if d.Metadata.Description != "" {
		t.Fatal("the document has a description")
	}
	base, err := size(&d)
	if err != nil {
		t.Fatal(err)
	}
	// "<" is one byte as the browser and the database write it, six as an HTML-escaping encoder would
	d.Metadata.Description = strings.Repeat("<", n-base-len(`,"description":""`))
	if got, _ := size(&d); got != n {
		t.Fatalf("the document is %d bytes, want %d", got, n)
	}
	return d
}

// A create or a save of a document past what a save may send (model.MaxSpecBytes, below what a stored dashboard may
// hold) is refused with 413, its size and that cap, and leaves a failure row; a document at the cap, measured with its
// id and version and without HTML escapes, is stored by both.
func TestADocumentPastWhatASaveMaySendIsRefused(t *testing.T) {
	hs := newHarness(t)
	big := doc("big")
	big.Metadata.Description = strings.Repeat("d", model.MaxStoredBytes)
	rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": big})
	if rec.Code != http.StatusRequestEntityTooLarge || !strings.Contains(detail(t, rec), fmt.Sprint(model.MaxSpecBytes)) {
		t.Fatalf("create past the cap = %d %.300s", rec.Code, rec.Body.String())
	}
	tooLargeRow(t, hs, ActionCreate, model.MaxSpecBytes)
	past := withDescription(t, doc("past"), model.SpecSize, model.MaxSpecBytes+1)
	if rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": past}); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("create one byte past the cap = %d %.300s", rec.Code, rec.Body.String())
	}
	tooLargeRow(t, hs, ActionCreate, model.MaxSpecBytes)
	if len(hs.store.rows) != 0 {
		t.Fatalf("%d dashboards stored", len(hs.store.rows))
	}

	asSaved := func(d *model.Dashboard) (int, error) { return model.SpecSize(savedAs(*d)) }
	created := hs.create(writer, withDescription(t, doc("fits"), asSaved, model.MaxSpecBytes), "shared")
	id := created.Dashboard.Metadata.ID

	// a save sends the id and the version too
	at := created.Dashboard
	at.Metadata.Description = ""
	at = withDescription(t, at, model.SpecSize, model.MaxSpecBytes)
	if rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": at}); rec.Code != http.StatusOK {
		t.Fatalf("a save at the cap = %d %.300s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	grown := at
	grown.Metadata.Version = 2
	grown.Metadata.Description += "<"
	rec = hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": grown})
	if rec.Code != http.StatusRequestEntityTooLarge || !strings.Contains(detail(t, rec), fmt.Sprint(model.MaxSpecBytes)) {
		t.Fatalf("a save one byte past the cap = %d %.300s", rec.Code, rec.Body.String())
	}
	tooLargeRow(t, hs, ActionUpdate, model.MaxSpecBytes)
	if v := hs.store.rows[id].Doc.Metadata.Version; v != 2 {
		t.Fatalf("the refused save left version %d", v)
	}
}

// A restore stores again what a kept version holds, which an import may have made larger than a save may send: it is
// held to what a stored dashboard may hold (model.MaxStoredBytes) alone. A version at that cap is restored; one a byte
// past it is refused with 413, that cap and its row.
func TestARestoreIsHeldToTheStoredCapAlone(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	at := withDescription(t, hs.store.rows[id].Doc, model.StoredSize, model.MaxStoredBytes)
	past := at
	past.Metadata.Description += "<"
	hs.store.versions[id][7], hs.store.versions[id][8] = at, past

	rec := hs.do(writer, http.MethodPost, "/"+id+"/versions/8/restore", nil)
	if rec.Code != http.StatusRequestEntityTooLarge || !strings.Contains(detail(t, rec), fmt.Sprint(model.MaxStoredBytes)) {
		t.Fatalf("a restore one byte past the stored cap = %d %.300s", rec.Code, rec.Body.String())
	}
	tooLargeRow(t, hs, ActionRestore, model.MaxStoredBytes)
	if rec := hs.do(writer, http.MethodPost, "/"+id+"/versions/7/restore", nil); rec.Code != http.StatusOK {
		t.Fatalf("a restore at the stored cap = %d %.300s", rec.Code, rec.Body.String())
	}
	stored := hs.store.rows[id].Doc
	if n, _ := model.StoredSize(&stored); n != model.MaxStoredBytes || stored.Metadata.Version != 2 {
		t.Fatalf("the restored dashboard is %d bytes at version %d", n, stored.Metadata.Version)
	}
}

// An import whose schema v2 elements, placed by many layout items, would write out more than the cap is refused with
// 413 and its row before it writes them out.
func TestAnImportOfAnElementPlacedManyTimesIsRefused(t *testing.T) {
	hs := newHarness(t)
	items := make([]string, 400)
	for i := range items {
		items[i] = fmt.Sprintf(`{"kind":"GridLayoutItem","spec":{"x":0,"y":%d,"width":1,"height":1,"element":{"kind":"ElementReference","name":"big"}}}`, i)
	}
	src := `{"apiVersion":"dashboard.grafana.app/v2","kind":"Dashboard","metadata":{"name":"many"},"spec":{"title":"Many",` +
		`"elements":{"big":{"kind":"Panel","spec":{"id":1,"title":"Big","vizConfig":{"kind":"VizConfig","group":"text","spec":{"options":{"content":"` +
		strings.Repeat("x", 100<<10) + `"}}}}}},` +
		`"layout":{"kind":"GridLayout","spec":{"items":[` + strings.Join(items, ",") + `]}}}}`
	body, _ := json.Marshal(map[string]any{"grafana": json.RawMessage(src), "cluster": "c1"})
	if len(body) > MaxImportBytes {
		t.Fatalf("the body is %d bytes, past the cap", len(body))
	}
	rec := hs.do(writer, http.MethodPost, "/import", string(body))
	if rec.Code != http.StatusRequestEntityTooLarge || !strings.Contains(detail(t, rec), fmt.Sprint(model.MaxStoredBytes)) {
		t.Fatalf("import = %d %.300s", rec.Code, rec.Body.String())
	}
	tooLargeRow(t, hs, ActionImport, model.MaxStoredBytes)
	if len(hs.store.rows) != 0 {
		t.Fatalf("%d dashboards stored", len(hs.store.rows))
	}
}
