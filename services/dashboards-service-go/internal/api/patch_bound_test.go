package api

import (
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/jsonpatch"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

func TestAPatchOfMoreOperationsThanItMayHoldIsRefused(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	ops := make([]map[string]any, jsonpatch.MaxOperations+1)
	for i := range ops {
		ops[i] = map[string]any{"op": "test", "path": "/kind", "value": "Dashboard"}
	}
	rec, _ := hs.patchDoc(writer, id, map[string]any{"version": 1, "operations": ops})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "at most 100 operations") {
		t.Fatalf("patch of %d operations = %d %s", len(ops), rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Error != errInvalid || hs.store.rows[id].Doc.Metadata.Version != 1 {
		t.Fatalf("row = %+v", row)
	}
	rec, _ = hs.patchDoc(writer, id, map[string]any{"version": 1, "operations": ops[:jsonpatch.MaxOperations]})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch of %d operations = %d %s", jsonpatch.MaxOperations, rec.Code, rec.Body.String())
	}
}

// A patch may make a document as large as a save may send, and no larger: the editor can save again what it made.
func TestAPatchMakesADocumentUpToWhatASaveMaySend(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	near := strings.Repeat("d", model.MaxSpecBytes-2000)
	rec, got := hs.patchDoc(writer, id, map[string]any{"version": 1, "operations": []map[string]any{
		{"op": "add", "path": "/metadata/description", "value": near}}})
	if rec.Code != http.StatusOK {
		t.Fatalf("a patch to %d bytes = %d %s", len(near), rec.Code, rec.Body.String())
	}
	if n, err := model.SpecSize(&got.Dashboard); err != nil || n > model.MaxSpecBytes {
		t.Fatalf("the stored document is %d bytes (%v)", n, err)
	}
	hs.rows.take()
	rec, _ = hs.patchDoc(writer, id, map[string]any{"version": 2, "operations": []map[string]any{
		{"op": "replace", "path": "/metadata/description", "value": near + strings.Repeat("e", 3000)}}})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "past the") {
		t.Fatalf("a patch past the bound = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Error != errInvalid || hs.store.rows[id].Doc.Metadata.Version != 2 {
		t.Fatalf("row = %+v, version %d", row, hs.store.rows[id].Doc.Metadata.Version)
	}
}

// The document a patch makes is held to the cap a create and an update are held to (model.MaxSpecBytes), measured the
// same way: exactly the cap is saved, a byte more is refused before anything is stored.
func TestAPatchMakesADocumentOfExactlyWhatASaveMaySend(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	at := withDescription(t, hs.store.rows[id].Doc, model.SpecSize, model.MaxSpecBytes)
	add := func(description string) []map[string]any {
		return []map[string]any{{"op": "add", "path": "/metadata/description", "value": description}}
	}
	rec, _ := hs.patchDoc(writer, id, map[string]any{"version": 1, "operations": add(at.Metadata.Description + "<")})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("a patch to one byte past the cap = %d %.300s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Error != errInvalid || hs.store.rows[id].Doc.Metadata.Version != 1 {
		t.Fatalf("row = %+v, version %d", row, hs.store.rows[id].Doc.Metadata.Version)
	}
	rec, got := hs.patchDoc(writer, id, map[string]any{"version": 1, "operations": add(at.Metadata.Description)})
	if rec.Code != http.StatusOK {
		t.Fatalf("a patch to the cap = %d %.300s", rec.Code, rec.Body.String())
	}
	if n, err := model.SpecSize(&got.Dashboard); err != nil || n != model.MaxSpecBytes || got.Dashboard.Metadata.Version != 2 {
		t.Fatalf("the stored document is %d bytes (%v) at version %d", n, err, got.Dashboard.Metadata.Version)
	}
}
