package api

import (
	"net/http"
	"strings"
	"testing"
)

// An admin holds every permission key but is no owner: another person's private dashboard is not found by them, and
// the visibility of another person's dashboard is changed by its owner alone. The name and folder of a shared one are
// changed by its owner and the administrators of its cluster.
func TestAnAdminDoesNotReadAnothersPrivateDashboard(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("mine"), "private").Dashboard.Metadata.ID
	if rec := hs.do(admin, http.MethodGet, "/"+id, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("an admin's read of another's private dashboard = %d %s, want 404", rec.Code, rec.Body.String())
	}
	if rec := hs.do(writer, http.MethodGet, "/"+id, nil); rec.Code != http.StatusOK {
		t.Fatalf("the owner's read = %d %s", rec.Code, rec.Body.String())
	}
}

func TestAnAdminRenamesAndMovesAnothersSharedDashboardButNotItsVisibility(t *testing.T) {
	hs := newHarness(t)
	created := hs.create(writer, doc("web"), "shared")
	id := created.Dashboard.Metadata.ID
	hs.rows.take()
	rec := hs.do(admin, http.MethodPut, "/"+id, map[string]any{"dashboard": created.Dashboard, "visibility": "private"})
	if rec.Code != http.StatusForbidden || !strings.Contains(detail(t, rec), "owner") {
		t.Fatalf("an admin's making another's private = %d %s, want 403", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Error != errPermission || field(t, row.After, "permission") != "owner" {
		t.Fatalf("its row = %+v after %s", row, row.After)
	}
	moved := created.Dashboard
	moved.Metadata.Name, moved.Metadata.Folder = "web-2", "team-b"
	if rec := hs.do(admin, http.MethodPut, "/"+id, map[string]any{"dashboard": moved}); rec.Code != http.StatusOK {
		t.Fatalf("an admin's rename and move of another's shared dashboard = %d %s", rec.Code, rec.Body.String())
	}
	if got := hs.store.rows[id]; got.Doc.Metadata.Name != "web-2" || got.Doc.Metadata.Folder != "team-b" || got.Owner != writer.UserID || got.Visibility != "shared" {
		t.Fatalf("the dashboard is %+v", got)
	}
}
