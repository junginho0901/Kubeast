package api

import (
	"net/http"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// Moving a dashboard to another cluster is its owner's alone: a save of the whole document (the settings screen's) and
// a restore of a version of another cluster by another person who may read and write both clusters are refused (403,
// after.permission owner) with the failure row of their action, and nothing is saved. The owner's go, and a restore of
// a version of the dashboard's own cluster by that other person is not touched.
func TestOnlyItsOwnerMovesADashboardToAnotherCluster(t *testing.T) {
	const refused = "Only its owner moves a dashboard to another cluster"
	hs := newHarness(t)
	created := hs.create(ownerOfBoth, doc("web"), "shared").Dashboard
	id := created.Metadata.ID
	stored := func() (string, int) {
		d := hs.store.rows[id].Doc
		return d.Metadata.Scope.Cluster, d.Metadata.Version
	}
	refusedRow := func(what, action, cluster string) {
		t.Helper()
		row := one(t, hs.rows.take())
		if row.Action != action || row.Result != audit.ResultFailure || row.Error != errPermission ||
			field(t, row.After, "permission") != "owner" || row.Cluster != cluster || row.ActorUserID != otherOfBoth.UserID {
			t.Fatalf("%s: row = %+v after %s", what, row, row.After)
		}
	}
	send := func(p auth.TokenPayload, method, path string, body any) (int, string) {
		t.Helper()
		rec := hs.do(p, method, path, body)
		return rec.Code, detail(t, rec)
	}

	moved := created
	moved.Metadata.Scope.Cluster = "c2"
	if code, got := send(otherOfBoth, http.MethodPut, "/"+id, map[string]any{"dashboard": moved}); code != http.StatusForbidden || got != refused {
		t.Fatalf("another writer's move = %d %q", code, got)
	}
	refusedRow("another writer's move", ActionUpdate, "c1")
	if c, v := stored(); c != "c1" || v != 1 {
		t.Fatalf("after the refused move: %s, version %d", c, v)
	}
	if code, _ := send(ownerOfBoth, http.MethodPut, "/"+id, map[string]any{"dashboard": moved}); code != http.StatusOK {
		t.Fatalf("the owner's move = %d", code)
	}
	hs.rows.take()

	// version 1 of c1, version 2 of c2: restoring version 1 moves the dashboard back to c1
	if code, got := send(otherOfBoth, http.MethodPost, "/"+id+"/versions/1/restore", nil); code != http.StatusForbidden || got != refused {
		t.Fatalf("another writer's restore across clusters = %d %q", code, got)
	}
	refusedRow("another writer's restore across clusters", ActionRestore, "c2")
	if c, v := stored(); c != "c2" || v != 2 {
		t.Fatalf("after the refused restore: %s, version %d", c, v)
	}
	if code, _ := send(ownerOfBoth, http.MethodPost, "/"+id+"/versions/1/restore", nil); code != http.StatusOK {
		t.Fatalf("the owner's restore across clusters = %d", code)
	}
	hs.rows.take()

	// version 3 of c1 now: version 1, of c1 too, is restored by the other writer
	if code, _ := send(otherOfBoth, http.MethodPost, "/"+id+"/versions/1/restore", nil); code != http.StatusOK {
		t.Fatalf("another writer's restore of a version of the dashboard's own cluster = %d", code)
	}
	if row := one(t, hs.rows.take()); row.Action != ActionRestore || row.Result != audit.ResultSuccess {
		t.Fatalf("its row = %+v", row)
	}
	if c, v := stored(); c != "c1" || v != 4 {
		t.Fatalf("after the restores: %s, version %d", c, v)
	}
}
