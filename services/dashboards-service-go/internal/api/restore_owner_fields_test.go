package api

import (
	"encoding/json"
	"net/http"
	"testing"
)

// docs/dashboards.md's permission table: a restore asks write on the dashboard's cluster and read on the cluster the
// version was saved on, and only a version of another cluster is its owner's alone. A shared dashboard's other writer
// restores a version of the same cluster saved before the owner renamed it, moved it to another folder and shared it:
// the version's content comes back, and the name, the folder and the visibility stay the owner's current ones.
func TestAnotherWriterRestoresAVersionOfTheSameClusterSavedUnderTheOldName(t *testing.T) {
	hs := newHarness(t)
	first := doc("web")
	first.Metadata.Title = "Web, as it was"
	created := hs.create(writer, first, "private")
	id := created.Dashboard.Metadata.ID
	renamed := created.Dashboard
	renamed.Metadata.Name, renamed.Metadata.Folder, renamed.Metadata.Title = "web-red", "team-b", "Web, renamed"
	if rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": renamed, "visibility": "shared"}); rec.Code != http.StatusOK {
		t.Fatalf("the owner's rename = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	rec := hs.do(otherWriter, http.MethodPost, "/"+id+"/versions/1/restore", nil)
	row := one(t, hs.rows.take())
	if rec.Code != http.StatusOK {
		t.Fatalf("another writer's restore of version 1 (cluster c1, as the dashboard) = %d %s; row error %q after %s",
			rec.Code, rec.Body.String(), row.Error, row.After)
	}
	var got envelope
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	m := got.Dashboard.Metadata
	if m.Title != "Web, as it was" || m.Version != 3 {
		t.Errorf("restored title %q at version %d, want version 1's title at version 3", m.Title, m.Version)
	}
	if m.Name != "web-red" || m.Folder != "team-b" || got.Visibility != "shared" || m.Scope.Cluster != "c1" || got.Owner != writer.UserID {
		t.Errorf("restored name %q folder %q visibility %q cluster %q owner %q: want the owner's current ones", m.Name, m.Folder, got.Visibility, m.Scope.Cluster, got.Owner)
	}
	if row.Error != "" || field(t, row.After, "restored_from") != float64(1) || field(t, row.After, "name") != "web-red" {
		t.Errorf("the restore's row %q after %s", row.Error, row.After)
	}
}

// The owner restoring the same version brings back its name; the folder stays the current one, as for everyone.
func TestTheOwnerRestoresAVersionWithItsNameAndFolder(t *testing.T) {
	hs := newHarness(t)
	created := hs.create(writer, doc("web"), "shared")
	id := created.Dashboard.Metadata.ID
	renamed := created.Dashboard
	renamed.Metadata.Name, renamed.Metadata.Folder = "web-red", "team-b"
	if rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": renamed}); rec.Code != http.StatusOK {
		t.Fatalf("the owner's rename = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	rec := hs.do(writer, http.MethodPost, "/"+id+"/versions/1/restore", nil)
	hs.rows.take()
	if rec.Code != http.StatusOK {
		t.Fatalf("the owner's restore = %d %s", rec.Code, rec.Body.String())
	}
	var got envelope
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if m := got.Dashboard.Metadata; m.Name != "web" || m.Folder != "team-b" {
		t.Errorf("the owner's restore gave name %q folder %q, want version 1's web and the current folder team-b", m.Name, m.Folder)
	}
}
