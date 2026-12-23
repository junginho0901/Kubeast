package api

import (
	"net/http"
	"testing"
	"time"
)

// A temporary dashboard that is deleted and then reaches its end is no one's to bring back: the trash lists none
// and an undelete is refused, as a read of it is.
func TestAnEndedTemporaryDashboardIsNotInTheTrashAndIsNotRestored(t *testing.T) {
	hs, now := temporaryHarness(t)
	rec, e := hs.createTemporary(writer, "scratch", 2, "shared")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	id := e.Dashboard.Metadata.ID
	hs.remove(writer, id)
	if l, code := hs.trash(writer); code != http.StatusOK || len(l.Items) != 1 {
		t.Fatalf("the trash before its end = %d %+v", code, l)
	}
	*now = now.Add(3 * time.Hour)
	if l, code := hs.trash(writer); code != http.StatusOK || len(l.Items) != 0 {
		t.Fatalf("the trash after its end = %d %+v, want none", code, l)
	}
	if rec := hs.do(writer, http.MethodPost, "/"+id+"/undelete", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("an undelete after its end = %d %s, want 404", rec.Code, rec.Body.String())
	}
}
