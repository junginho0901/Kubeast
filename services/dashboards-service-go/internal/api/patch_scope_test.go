package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A JSON Patch never moves a dashboard to another cluster, whoever sends it and however its operations write the
// cluster: the AI's patch tool calls PATCH with the person's own token, so the route refuses the move to everyone, with
// the invalid row, and a save of the whole document (PUT, the settings screen's) still moves it.

var (
	// the dashboard's owner (writer's id) holding the write key on both clusters
	ownerOfBoth = auth.TokenPayload{UserID: writer.UserID, Email: writer.Email,
		Perms: auth.PermissionMatrix{"c1": writer.Perms["c1"], "c2": writer.Perms["c1"]}}
	// another person holding the write key on both clusters
	otherOfBoth = auth.TokenPayload{UserID: otherWriter.UserID, Email: otherWriter.Email,
		Perms: auth.PermissionMatrix{"c1": writer.Perms["c1"], "c2": writer.Perms["c1"]}}
)

func TestAPatchThatMovesADashboardToAnotherClusterIsRefusedToEveryone(t *testing.T) {
	whole := doc("web")
	whole.Metadata.Scope.Cluster = "c2"
	whole.Metadata.Version = 1
	wholeJSON, err := json.Marshal(whole)
	if err != nil {
		t.Fatal(err)
	}
	moves := []struct{ name, ops string }{
		{"replace the cluster", `[{"op":"replace","path":"/metadata/scope/cluster","value":"c2"}]`},
		{"replace the cluster with every cluster", `[{"op":"replace","path":"/metadata/scope/cluster","value":"*"}]`},
		{"replace the scope", `[{"op":"replace","path":"/metadata/scope","value":{"cluster":"c2"}}]`},
		{"move a tag onto the cluster", `[{"op":"add","path":"/metadata/tags/-","value":"c2"},{"op":"move","from":"/metadata/tags/1","path":"/metadata/scope/cluster"}]`},
		{"copy the description onto the cluster", `[{"op":"add","path":"/metadata/description","value":"c2"},{"op":"copy","from":"/metadata/description","path":"/metadata/scope/cluster"}]`},
		{"remove the cluster", `[{"op":"remove","path":"/metadata/scope/cluster"}]`},
		{"replace the whole document", `[{"op":"replace","path":"","value":` + string(wholeJSON) + `}]`},
	}
	for _, who := range []struct {
		name string
		p    auth.TokenPayload
	}{{"its owner", ownerOfBoth}, {"another writer of both clusters", otherOfBoth}, {"an admin", admin}} {
		for _, m := range moves {
			t.Run(who.name+", "+m.name, func(t *testing.T) {
				hs := newHarness(t)
				id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
				rec, _ := hs.patchDoc(who.p, id, map[string]any{"version": 1, "operations": operations(t, m.ops)})
				if got := problemPaths(t, rec.Body.Bytes()); rec.Code != http.StatusBadRequest || len(got) != 1 || got[0] != "metadata.scope.cluster" {
					t.Fatalf("patch = %d %s", rec.Code, rec.Body.String())
				}
				if !strings.Contains(rec.Body.String(), "not changed by a patch") {
					t.Fatalf("the refusal does not say why: %s", rec.Body.String())
				}
				row := one(t, hs.rows.take())
				if row.Action != ActionUpdate || row.Result != audit.ResultFailure || row.Error != errInvalid || row.TargetID != id ||
					row.Cluster != "c1" || row.ActorUserID != who.p.UserID || field(t, row.After, "problems") != float64(1) {
					t.Fatalf("row = %+v after %s", row, row.After)
				}
				if now := hs.store.rows[id].Doc.Metadata; now.Version != 1 || now.Scope.Cluster != "c1" {
					t.Fatalf("after the refusal the dashboard is %+v", now)
				}
			})
		}
	}
}

// What a patch makes is compared with what is stored: operations that leave the cluster as it was, or touch the scope's
// namespaces only, are taken.
func TestAPatchThatLeavesTheClusterAsItWasIsTaken(t *testing.T) {
	for _, c := range []struct{ name, ops string }{
		{"there and back", `[{"op":"replace","path":"/metadata/scope/cluster","value":"c2"},{"op":"replace","path":"/metadata/scope/cluster","value":"c1"}]`},
		{"a test of the cluster", `[{"op":"test","path":"/metadata/scope/cluster","value":"c1"},{"op":"replace","path":"/metadata/title","value":"T"}]`},
		{"the scope's namespaces", `[{"op":"add","path":"/metadata/scope/namespaces","value":["web"]}]`},
	} {
		t.Run(c.name, func(t *testing.T) {
			hs := newHarness(t)
			id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
			rec, got := hs.patchDoc(ownerOfBoth, id, map[string]any{"version": 1, "operations": operations(t, c.ops)})
			if rec.Code != http.StatusOK || got.Dashboard.Metadata.Version != 2 || got.Dashboard.Metadata.Scope.Cluster != "c1" {
				t.Fatalf("patch = %d %s", rec.Code, rec.Body.String())
			}
			if row := one(t, hs.rows.take()); row.Result != audit.ResultSuccess || row.Cluster != "c1" {
				t.Fatalf("row = %+v", row)
			}
		})
	}
}

// The settings screen saves the whole document (PUT): a move there is decided as before, by the write key on both
// clusters.
func TestASaveOfTheWholeDocumentStillMovesADashboard(t *testing.T) {
	hs := newHarness(t)
	created := hs.create(writer, doc("web"), "shared").Dashboard
	id := created.Metadata.ID
	moved := created
	moved.Metadata.Scope.Cluster = "c2"
	if rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": moved}); rec.Code != http.StatusForbidden {
		t.Fatalf("a move by a writer of c1 alone = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Error != errPermission || field(t, row.After, "cluster") != "c2" {
		t.Fatalf("its row = %+v after %s", row, row.After)
	}
	rec := hs.do(ownerOfBoth, http.MethodPut, "/"+id, map[string]any{"dashboard": moved})
	if rec.Code != http.StatusOK || hs.store.rows[id].Doc.Metadata.Scope.Cluster != "c2" || hs.store.rows[id].Doc.Metadata.Version != 2 {
		t.Fatalf("the owner's move = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Action != ActionUpdate || row.Result != audit.ResultSuccess || row.Cluster != "c1" {
		t.Fatalf("its row = %+v", row)
	}
}
