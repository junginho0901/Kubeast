package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The people of these tests besides those of api_test.go: the seeded Read role on c1 limited to one namespace, as the
// token's "ns" claim says it, and nothing else; and a grant on c1 whose entry names no namespace, which a token never
// carries (auth.ParseNamespaces drops it).
var (
	nsReader = auth.TokenPayload{UserID: "u-ns-reader", Email: "ns-reader@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}},
		Namespaces: map[string][]string{"c1": {"web"}}}
	noneWriter = auth.TokenPayload{UserID: "u-none", Email: "none@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "resource.dashboard.write"}},
		Namespaces: map[string][]string{"c1": {}}}
)

// putAs stores a dashboard of cluster with visibility and hands it to owner: the admin makes it, since the API makes no
// dashboard of a cluster its maker may not write on. It answers the id.
func (hs *harness) putAs(owner auth.TokenPayload, name, cluster, visibility string) string {
	hs.t.Helper()
	d := doc(name)
	d.Metadata.Scope.Cluster = cluster
	id := hs.create(admin, d, visibility).Dashboard.Metadata.ID
	hs.store.mu.Lock()
	hs.store.rows[id].Owner = owner.UserID
	hs.store.mu.Unlock()
	return id
}

// listed is the ids of the list p is answered, sorted.
func (hs *harness) listed(p auth.TokenPayload) []string {
	hs.t.Helper()
	rec := hs.do(p, http.MethodGet, "/", nil)
	var list struct {
		Items []summary `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil || rec.Code != http.StatusOK {
		hs.t.Fatalf("list = %d %s", rec.Code, rec.Body.String())
	}
	ids := []string{}
	for _, it := range list.Items {
		ids = append(ids, it.ID)
	}
	slices.Sort(ids)
	return ids
}

// writes are the changes of a stored dashboard a person can ask.
var writes = []string{"update", "rename", "move", "visibility", "delete", "restore", "patch"}

// writeCall is the request of the write action of dashboard id as a person changing it sends it.
func (hs *harness) writeCall(id, action string) (method, path string, body any) {
	hs.t.Helper()
	hs.store.mu.Lock()
	current, visibility := hs.store.rows[id].Doc, hs.store.rows[id].Visibility
	hs.store.mu.Unlock()
	switch action {
	case "update":
		current.Metadata.Title = "Changed"
	case "rename":
		current.Metadata.Name += "-renamed"
	case "move":
		current.Metadata.Folder = "team-b"
	case "visibility":
		if visibility == "shared" {
			visibility = "private"
		} else {
			visibility = "shared"
		}
	case "delete":
		return http.MethodDelete, "/" + id, nil
	case "restore":
		return http.MethodPost, "/" + id + "/versions/1/restore", nil
	case "patch":
		return http.MethodPatch, "/" + id, map[string]any{"version": current.Metadata.Version,
			"operations": []map[string]any{{"op": "replace", "path": "/metadata/title", "value": "Changed"}}}
	default:
		hs.t.Fatalf("no write %q", action)
	}
	return http.MethodPut, "/" + id, map[string]any{"dashboard": current, "visibility": visibility}
}

// A grant limited to a namespace reads what a read of its whole cluster reads, the list, a dashboard and its
// versions, its own and the shared ones of that cluster, and exports, changes, makes and imports none. Another's
// private dashboard is not there, and one of every cluster ("*") or of a cluster it holds nothing on is refused, as to
// any grant of one cluster. Every cell of owner, visibility, scope and action, asked as a person asks it.
func TestAGrantLimitedToANamespaceReadsItsClustersDashboardsAndChangesNone(t *testing.T) {
	hs := newHarness(t)
	type cell struct{ owner, visibility, scope string }
	ids := map[cell]string{}
	var want []string
	for _, owner := range []string{"own", "other"} {
		for _, visibility := range []string{"private", "shared"} {
			for _, scope := range []string{"c1", "*", "c9"} {
				p := otherWriter
				if owner == "own" {
					p = nsReader
				}
				c := cell{owner, visibility, scope}
				ids[c] = hs.putAs(p, fmt.Sprintf("%s-%s-%d", owner, visibility, len(ids)), scope, visibility)
				if (owner == "own" || visibility == "shared") && scope == "c1" {
					want = append(want, ids[c])
				}
			}
		}
	}
	slices.Sort(want)
	if got := hs.listed(nsReader); !slices.Equal(got, want) {
		t.Fatalf("the list = %v, want the own and the shared ones of c1 %v", got, want)
	}

	for c, id := range ids {
		visible := c.owner == "own" || c.visibility == "shared"
		read := http.StatusOK
		switch {
		case !visible, c.scope != "c1":
			read = http.StatusNotFound
		}
		for _, path := range []string{"/" + id, "/" + id + "/versions", "/" + id + "/versions/1"} {
			if rec := hs.do(nsReader, http.MethodGet, path, nil); rec.Code != read {
				t.Errorf("%+v GET %s: %d %s, want %d", c, path, rec.Code, rec.Body.String(), read)
			}
		}
		export := http.StatusForbidden
		if !visible || c.scope != "c1" {
			export = http.StatusNotFound
		}
		rec, _ := hs.export(nsReader, id, "classic")
		if rec.Code != export {
			t.Errorf("%+v export: %d %s, want %d", c, rec.Code, rec.Body.String(), export)
		} else if visible && c.scope == "c1" && !strings.Contains(rec.Body.String(), "limited to namespaces: such a grant exports no dashboard") {
			t.Errorf("%+v export: %s, want the reason of a grant limited to namespaces", c, rec.Body.String())
		}
		if got := hs.rows.take(); len(got) != 0 {
			t.Fatalf("%+v: the reads left %d audit rows", c, len(got))
		}

		for _, action := range writes {
			method, path, body := hs.writeCall(id, action)
			status, code := http.StatusForbidden, errPermission
			if !visible || c.scope != "c1" {
				status, code = http.StatusNotFound, errNotFound
			}
			rec := hs.do(nsReader, method, path, body)
			if rec.Code != status {
				t.Errorf("%+v %s: %d %s, want %d", c, action, rec.Code, rec.Body.String(), status)
				hs.rows.take()
				continue
			}
			if row := one(t, hs.rows.take()); row.Result != audit.ResultFailure || row.Error != code || row.ActorUserID != nsReader.UserID || row.TargetID != id {
				t.Errorf("%+v %s: row = %s %q by %s of %s, want a failure %q", c, action, row.Result, row.Error, row.ActorUserID, row.TargetID, code)
			}
		}
	}

	small := json.RawMessage(`{"title":"Small","schemaVersion":39,"panels":[{"id":1,"type":"stat","title":"Up","gridPos":{"x":0,"y":0,"w":6,"h":4},"targets":[{"refId":"A","expr":"up"}]}]}`)
	for _, visibility := range []string{"private", "shared"} {
		for _, scope := range []string{"c1", "*", "c9"} {
			d := doc("new-" + visibility)
			d.Metadata.Scope.Cluster = scope
			made := hs.do(nsReader, http.MethodPost, "/", map[string]any{"dashboard": d, "visibility": visibility})
			imported, _ := hs.importDoc(nsReader, map[string]any{"grafana": small, "cluster": scope})
			for name, code := range map[string]int{"create": made.Code, "import": imported.Code} {
				if code != http.StatusForbidden {
					t.Errorf("%s of %s %s: %d, want 403", name, visibility, scope, code)
				}
			}
			got := hs.rows.take()
			if len(got) != 2 {
				t.Errorf("%s %s: %d rows, want one of the create and one of the import", visibility, scope, len(got))
			}
			for _, row := range got {
				if row.Result != audit.ResultFailure || row.Error != errPermission || row.ActorUserID != nsReader.UserID {
					t.Errorf("%s %s: row %s %s %q, want a failure %q", visibility, scope, row.Action, row.Result, row.Error, errPermission)
				}
			}
		}
	}
	checked, _ := json.Marshal(doc("checked"))
	if rec := hs.do(nsReader, http.MethodPost, "/validate", string(checked)); rec.Code != http.StatusOK {
		t.Errorf("a check: %d %s", rec.Code, rec.Body.String())
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Fatalf("a check left %d audit rows", len(got))
	}
	for c, id := range ids {
		if v := hs.store.rows[id].Doc.Metadata.Version; v != 1 || hs.store.deleted[id] || hs.store.rows[id].Visibility != c.visibility {
			t.Errorf("%+v: the dashboard changed: version %d, deleted %v, %s", c, v, hs.store.deleted[id], hs.store.rows[id].Visibility)
		}
	}
	if len(hs.store.rows) != len(ids) {
		t.Fatalf("%d dashboards stored, want %d", len(hs.store.rows), len(ids))
	}
}

// A grant limited to namespaces that holds the write key reads the same and still changes nothing: each write of a
// dashboard of its cluster, its own or a shared one, is refused with namespace_limited and leaves its row; the reads
// leave none.
func TestAGrantLimitedToNamespacesThatHoldsWriteChangesNoDashboard(t *testing.T) {
	hs := newHarness(t)
	shared := hs.create(writer, doc("shared"), "shared").Dashboard.Metadata.ID
	own := hs.putAs(limited, "own", "c1", "private")
	want := []string{own, shared}
	slices.Sort(want)
	if got := hs.listed(limited); !slices.Equal(got, want) {
		t.Fatalf("the list = %v, want %v", got, want)
	}
	for _, id := range []string{shared, own} {
		for _, path := range []string{"/" + id, "/" + id + "/versions", "/" + id + "/versions/1"} {
			if rec := hs.do(limited, http.MethodGet, path, nil); rec.Code != http.StatusOK {
				t.Errorf("GET %s: %d %s", path, rec.Code, rec.Body.String())
			}
		}
		if rec, _ := hs.export(limited, id, "v2"); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "exports no dashboard") {
			t.Errorf("export of %s: %d %s, want 403", id, rec.Code, rec.Body.String())
		}
		if got := hs.rows.take(); len(got) != 0 {
			t.Fatalf("the reads left %d audit rows", len(got))
		}
		for _, action := range writes {
			method, path, body := hs.writeCall(id, action)
			rec := hs.do(limited, method, path, body)
			if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "changes no dashboard") {
				t.Errorf("%s of %s: %d %s, want 403", action, id, rec.Code, rec.Body.String())
				hs.rows.take()
				continue
			}
			if row := one(t, hs.rows.take()); row.Result != audit.ResultFailure || row.Error != errNamespaceLimited || row.Cluster != "c1" || row.TargetID != id {
				t.Errorf("%s of %s: row = %s %q on %q of %s", action, id, row.Result, row.Error, row.Cluster, row.TargetID)
			}
		}
		if v := hs.store.rows[id].Doc.Metadata.Version; v != 1 || hs.store.deleted[id] {
			t.Errorf("%s changed: version %d, deleted %v", id, v, hs.store.deleted[id])
		}
	}
}

// Whether a dashboard names namespaces of its own (scope.namespaces) does not decide who reads it: the panels' reads
// are held to the grant's namespaces by the query pool, not by the document.
func TestADashboardsOwnNamespacesDoNotDecideWhoReadsIt(t *testing.T) {
	hs := newHarness(t)
	var want []string
	for i, namespaces := range [][]string{nil, {"web"}, {"api"}, {"web", "api"}} {
		d := doc(fmt.Sprintf("names-%d", i))
		d.Metadata.Scope.Namespaces = namespaces
		id := hs.create(writer, d, "shared").Dashboard.Metadata.ID
		want = append(want, id)
		if rec := hs.do(nsReader, http.MethodGet, "/"+id, nil); rec.Code != http.StatusOK {
			t.Errorf("a dashboard of namespaces %v: %d %s", namespaces, rec.Code, rec.Body.String())
		}
	}
	slices.Sort(want)
	if got := hs.listed(nsReader); !slices.Equal(got, want) {
		t.Fatalf("the list = %v, want %v", got, want)
	}
}

// An entry for a cluster that names no namespace reads nothing there, never everything: its dashboards are not
// listed and each read of one is 403; its writes are refused as those of any grant limited to namespaces. Beside a
// read of every cluster ("*"), the entry takes that one cluster out, where a grant limited to a namespace keeps it.
func TestAGrantLimitedToNoNamespaceReadsNoDashboardOfItsCluster(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	if got := hs.listed(noneWriter); len(got) != 0 {
		t.Fatalf("the list = %v, want none", got)
	}
	for _, path := range []string{"/" + id, "/" + id + "/versions", "/" + id + "/versions/1", "/" + id + "/export"} {
		if rec := hs.do(noneWriter, http.MethodGet, path, nil); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "limited to no namespace") {
			t.Errorf("GET %s: %d %s, want 403", path, rec.Code, rec.Body.String())
		}
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Fatalf("the reads left %d audit rows", len(got))
	}
	method, path, body := hs.writeCall(id, "update")
	if rec := hs.do(noneWriter, method, path, body); rec.Code != http.StatusForbidden {
		t.Errorf("update: %d %s, want 403", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Error != errNamespaceLimited {
		t.Errorf("update row = %q, want %q", row.Error, errNamespaceLimited)
	}
	if rec := hs.do(noneWriter, http.MethodPost, "/", map[string]any{"dashboard": doc("mine")}); rec.Code != http.StatusForbidden {
		t.Errorf("create: %d %s, want 403", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Error != errNamespaceLimited {
		t.Errorf("create row = %q, want %q", row.Error, errNamespaceLimited)
	}

	other := hs.putAs(admin, "elsewhere", "c2", "shared")
	every := hs.putAs(admin, "every", "*", "shared")
	everyRead := auth.PermissionMatrix{"*": {"resource.*.read"}}
	none := auth.TokenPayload{UserID: "u-every-none", Perms: everyRead, Namespaces: map[string][]string{"c1": {}}}
	web := auth.TokenPayload{UserID: "u-every-web", Perms: everyRead, Namespaces: map[string][]string{"c1": {"web"}}}
	want := []string{other, every}
	slices.Sort(want)
	if got := hs.listed(none); !slices.Equal(got, want) {
		t.Errorf("every cluster's read, c1 limited to no namespace: the list = %v, want %v", got, want)
	}
	want = append(want, id)
	slices.Sort(want)
	if got := hs.listed(web); !slices.Equal(got, want) {
		t.Errorf("every cluster's read, c1 limited to a namespace: the list = %v, want %v", got, want)
	}
	if rec := hs.do(none, http.MethodGet, "/"+id, nil); rec.Code != http.StatusForbidden {
		t.Errorf("every cluster's read, c1 limited to no namespace, a dashboard of c1: %d, want 403", rec.Code)
	}
	if rec := hs.do(web, http.MethodGet, "/"+id, nil); rec.Code != http.StatusOK {
		t.Errorf("every cluster's read, c1 limited to a namespace, a dashboard of c1: %d, want 200", rec.Code)
	}
}
