package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

// A change of a note keeps who made it and when, says who changed it, and takes the panel the note already names even
// when the dashboard no longer has it, and no other it does not have.
func TestAnnotationUpdate(t *testing.T) {
	hs := newHarness(t)
	e := hs.create(writer, doc("web"), "shared")
	id := e.Dashboard.Metadata.ID
	const panel = "req-rate"
	at := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	rec := hs.do(writer, http.MethodPost, "/"+id+"/annotations", map[string]any{"time": at, "text": "deploy", "panel": panel, "tags": []string{"a"}})
	var made annotationEnvelope
	if rec.Code != http.StatusCreated || json.Unmarshal(rec.Body.Bytes(), &made) != nil {
		t.Fatalf("add = %d %s", rec.Code, rec.Body.String())
	}
	if made.UpdatedBy != "" || made.UpdatedAt != nil {
		t.Fatalf("a new note was changed by %q at %v", made.UpdatedBy, made.UpdatedAt)
	}
	// the panel goes away
	delete(hs.store.rows[id].Doc.Spec.Panels, panel)
	hs.rows.take()
	path := "/" + id + "/annotations/" + made.ID
	rec = hs.do(otherWriter, http.MethodPut, path, map[string]any{"time": at.Add(time.Hour), "text": "rollback", "panel": panel})
	var got annotationEnvelope
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &got) != nil {
		t.Fatalf("change = %d %s", rec.Code, rec.Body.String())
	}
	if got.Author != writer.UserID || got.UpdatedBy != otherWriter.UserID || got.UpdatedAt == nil || got.Text != "rollback" || !got.Time.Equal(at.Add(time.Hour)) || got.Panel != panel {
		t.Fatalf("changed note = %+v", got)
	}
	row := one(t, hs.rows.take())
	if row.Action != ActionAnnotationUpdate || row.Result != "success" {
		t.Fatalf("row = %s %s", row.Action, row.Result)
	}
	for _, p := range [][]byte{row.Before, row.After} {
		for _, text := range []string{"deploy", "rollback"} {
			if strings.Contains(string(p), text) {
				t.Errorf("the row holds the note's text: %s", p)
			}
		}
	}
	if rec = hs.do(writer, http.MethodPut, path, map[string]any{"time": at, "text": "x", "panel": "nope"}); rec.Code != http.StatusBadRequest {
		t.Errorf("another panel the dashboard lacks = %d %s, want 400", rec.Code, rec.Body.String())
	}
	if rec = hs.do(writer, http.MethodPut, path, map[string]any{"time": at, "text": " "}); rec.Code != http.StatusBadRequest {
		t.Errorf("an empty text = %d, want 400", rec.Code)
	}
	if rec = hs.do(writer, http.MethodPut, "/"+id+"/annotations/"+id, map[string]any{"time": at, "text": "x"}); rec.Code != http.StatusNotFound {
		t.Errorf("no such note = %d, want 404", rec.Code)
	}
}
