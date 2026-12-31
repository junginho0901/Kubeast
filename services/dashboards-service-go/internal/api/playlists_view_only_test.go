package api

import (
	"encoding/json"
	"net/http"
	"testing"
)

// A shared playlist that is view only for others: only its owner and the cluster's administrators change or delete
// it, and only they say whether it is.
func TestAViewOnlyPlaylistIsItsOwnersAndTheAdministrators(t *testing.T) {
	hs := newHarness(t)
	pl := hs.playlist(writer, map[string]any{"name": "wall", "cluster": "c1", "visibility": "shared", "dashboards": []string{}})
	if pl.EditAccess != "inherit" || !pl.CanEdit {
		t.Fatalf("made = %q can_edit %v", pl.EditAccess, pl.CanEdit)
	}
	body := func(version int, access string) map[string]any {
		b := map[string]any{"name": "wall", "cluster": "c1", "visibility": "shared", "interval_seconds": 90, "dashboards": []string{}, "version": version}
		if access != "" {
			b["edit_access"] = access
		}
		return b
	}
	at := "/playlists/" + pl.ID

	if rec := hs.do(otherWriter, http.MethodPut, at, body(1, "owner")); rec.Code != http.StatusForbidden {
		t.Fatalf("another makes it view only = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(writer, http.MethodPut, at, body(1, "everyone")); rec.Code != http.StatusBadRequest {
		t.Fatalf("an unknown value = %d", rec.Code)
	}
	if rec := hs.do(writer, http.MethodPut, at, body(1, "owner")); rec.Code != http.StatusOK {
		t.Fatalf("the owner makes it view only = %d %s", rec.Code, rec.Body.String())
	}

	var got playlistEnvelope
	rec := hs.do(otherWriter, http.MethodGet, at, nil)
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	if rec.Code != http.StatusOK || got.EditAccess != "owner" || got.CanEdit {
		t.Fatalf("to another = %d %q can_edit %v", rec.Code, got.EditAccess, got.CanEdit)
	}
	for _, method := range []string{http.MethodPut, http.MethodDelete} {
		var sent any
		if method == http.MethodPut {
			sent = body(2, "")
		}
		if rec := hs.do(otherWriter, method, at, sent); rec.Code != http.StatusForbidden {
			t.Errorf("%s by another = %d %s", method, rec.Code, rec.Body.String())
		}
	}
	// a save that says nothing of it keeps it
	rec = hs.do(admin, http.MethodPut, at, body(2, ""))
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	if rec.Code != http.StatusOK || got.EditAccess != "owner" || !got.CanEdit {
		t.Fatalf("an administrator = %d %q can_edit %v", rec.Code, got.EditAccess, got.CanEdit)
	}
	if rec := hs.do(admin, http.MethodDelete, at, nil); rec.Code != http.StatusNoContent && rec.Code != http.StatusOK {
		t.Fatalf("an administrator deletes = %d %s", rec.Code, rec.Body.String())
	}
}
