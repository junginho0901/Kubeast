package api

import (
	"net/http"
	"strings"
	"testing"
)

// An admin holds every permission key but is no owner: another person's private dashboard is not found by them, and
// the visibility, the name and the folder of another person's dashboard are changed by its owner alone.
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

func TestAnAdminDoesNotChangeTheNameFolderOrVisibilityOfAnothersDashboard(t *testing.T) {
	hs := newHarness(t)
	created := hs.create(writer, doc("web"), "shared")
	id := created.Dashboard.Metadata.ID
	hs.rows.take()
	renamed, moved := created.Dashboard, created.Dashboard
	renamed.Metadata.Name = "web-2"
	moved.Metadata.Folder = "team-b"
	for _, c := range []struct {
		name string
		body map[string]any
	}{
		{"rename", map[string]any{"dashboard": renamed}},
		{"move", map[string]any{"dashboard": moved}},
		{"visibility", map[string]any{"dashboard": created.Dashboard, "visibility": "private"}},
	} {
		rec := hs.do(admin, http.MethodPut, "/"+id, c.body)
		if rec.Code != http.StatusForbidden || !strings.Contains(detail(t, rec), "owner") {
			t.Fatalf("an admin's %s of another's dashboard = %d %s, want 403", c.name, rec.Code, rec.Body.String())
		}
		if row := one(t, hs.rows.take()); row.Error != errPermission || field(t, row.After, "permission") != "owner" {
			t.Fatalf("its row = %+v after %s", row, row.After)
		}
	}
	if got := hs.store.rows[id]; got.Doc.Metadata.Name != "web" || got.Doc.Metadata.Folder != "team-a" || got.Visibility != "shared" {
		t.Fatalf("the dashboard is %+v", got)
	}
}
