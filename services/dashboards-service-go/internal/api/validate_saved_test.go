package api

import (
	"encoding/json"
	"net/http"
	"testing"
)

// The check a screen or the AI asks before a save (POST /validate) judges a document that names a stored dashboard as
// the save would: an old one over the tag limits is refused only what it adds. Any other document is checked whole.

func TestTheCheckBeforeASaveJudgesAnOldDashboardAsTheSaveDoes(t *testing.T) {
	hs := newHarness(t)
	id, old := storedOld(t, hs, manyTags(21), nil)
	valid := func(tags []string, withID bool) bool {
		d := old
		d.Metadata.Tags = tags
		if !withID {
			d.Metadata.ID = ""
		}
		rec := hs.do(writer, http.MethodPost, "/validate", d)
		if rec.Code != http.StatusOK {
			t.Fatalf("validate = %d %s", rec.Code, rec.Body.String())
		}
		var got struct {
			Valid bool `json:"valid"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		return got.Valid
	}
	if old.Metadata.ID != id {
		t.Fatalf("the stored document has id %q, not %q", old.Metadata.ID, id)
	}
	if !valid(manyTags(21), true) {
		t.Error("the stored tags, named by id, are refused")
	}
	if valid(append(manyTags(21), "one-more"), true) {
		t.Error("a tag added to a stored dashboard is accepted")
	}
	if valid(manyTags(21), false) {
		t.Error("the same tags in a document that names no stored dashboard are accepted")
	}
	// a person who cannot see the stored dashboard learns nothing from it: the check is the whole one
	d := old
	hs2 := newHarness(t)
	if rec := hs2.do(writer, http.MethodPost, "/validate", d); rec.Code != http.StatusOK || !json.Valid(rec.Body.Bytes()) {
		t.Fatalf("validate of an unknown id = %d %s", rec.Code, rec.Body.String())
	} else {
		var got struct {
			Valid bool `json:"valid"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &got)
		if got.Valid {
			t.Error("a document naming an id nobody stored is accepted with 21 tags")
		}
	}
}
