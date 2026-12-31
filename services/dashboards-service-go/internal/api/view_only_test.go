package api

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A dashboard whose edit_access is "owner" is view only for others: its owner and its cluster's holders of
// resource.dashboard.manage change it, whoever else writes dashboards does not.

func person(id string, namespaces map[string][]string, perms auth.PermissionMatrix) auth.TokenPayload {
	return auth.TokenPayload{UserID: id, Email: id + "@example.com", Perms: perms, Namespaces: namespaces}
}

const (
	kRead   = "resource.*.read"
	kWrite  = "resource.dashboard.write"
	kManage = "resource.dashboard.manage"
)

// viewOnlyPeople: what each does to another's dashboard of c1, shared, by its edit_access ("" is as a success).
var viewOnlyPeople = []struct {
	name           string
	who            auth.TokenPayload
	inherit, owner string // "" succeeds, else the refusal's audit code
}{
	{"owner", writer, "", ""},
	{"writer", otherWriter, "", errViewOnly},
	{"reader", reader, errPermission, errPermission},
	{"installation admin", admin, "", ""},
	{"cluster admin", person("u-cadmin", nil, auth.PermissionMatrix{"c1": {"*"}}), "", ""},
	{"admin of another cluster", person("u-c2admin", nil, auth.PermissionMatrix{"c2": {"*"}, "c1": {kRead, kWrite}}), "", errViewOnly},
	{"role with resource.dashboard.*", person("u-wild", nil, auth.PermissionMatrix{"c1": {kRead, "resource.dashboard.*"}}), "", ""},
	{"manage without write", person("u-manage", nil, auth.PermissionMatrix{"c1": {kRead, kManage}}), errPermission, errPermission},
	{"admin limited to namespaces", person("u-nsadmin", map[string][]string{"c1": {"web"}}, auth.PermissionMatrix{"c1": {"*"}}), errNamespaceLimited, errNamespaceLimited},
	{"owner without write", person(writer.UserID, nil, auth.PermissionMatrix{"c1": {kRead}}), errPermission, errPermission},
	// Read with the dashboard-write addon, as auth-service puts it in the matrix: a writer, never an administrator
	{"reader with the addon", person("u-added", nil, auth.PermissionMatrix{"c1": {kRead, kWrite, "ai.tool.dashboards_patch"}}), "", errViewOnly},
	{"reader with the addon on another cluster", person("u-added2", nil, auth.PermissionMatrix{"c1": {kRead}, "c2": {kRead, kWrite}}), errPermission, errPermission},
}

func (hs *harness) setAccess(p auth.TokenPayload, e envelope, access string) envelope {
	hs.t.Helper()
	d := e.Dashboard
	rec := hs.do(p, http.MethodPut, "/"+d.Metadata.ID, map[string]any{"dashboard": d, "edit_access": access})
	if rec.Code != http.StatusOK {
		hs.t.Fatalf("set edit_access %s = %d %s", access, rec.Code, rec.Body.String())
	}
	var out envelope
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		hs.t.Fatal(err)
	}
	hs.rows.take()
	return out
}

// writeRoute is one route that changes a stored dashboard: ready makes what it needs (as the owner) and answers the
// request.
type writeRoute struct {
	route string
	ready func(hs *harness, e envelope) (method, path string, body any)
	ok    int
}

var viewOnlyRoutes = []writeRoute{
	{"PUT /{id}", func(hs *harness, e envelope) (string, string, any) {
		d := e.Dashboard
		d.Metadata.Title = "Changed"
		return http.MethodPut, "/" + d.Metadata.ID, map[string]any{"dashboard": d}
	}, 200},
	{"PATCH /{id}", func(hs *harness, e envelope) (string, string, any) {
		return http.MethodPatch, "/" + e.Dashboard.Metadata.ID, map[string]any{"version": e.Dashboard.Metadata.Version,
			"operations": []map[string]any{{"op": "replace", "path": "/metadata/title", "value": "Patched"}}}
	}, 200},
	{"DELETE /{id}", func(hs *harness, e envelope) (string, string, any) {
		return http.MethodDelete, "/" + e.Dashboard.Metadata.ID, nil
	}, 204},
	{"POST /{id}/versions/{version}/restore", func(hs *harness, e envelope) (string, string, any) {
		return http.MethodPost, "/" + e.Dashboard.Metadata.ID + "/versions/1/restore", nil
	}, 200},
	{"POST /{id}/undelete", func(hs *harness, e envelope) (string, string, any) {
		id := e.Dashboard.Metadata.ID
		if rec := hs.do(writer, http.MethodDelete, "/"+id, nil); rec.Code != 204 {
			hs.t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
		}
		return http.MethodPost, "/" + id + "/undelete", nil
	}, 200},
	{"POST /{id}/annotations", func(hs *harness, e envelope) (string, string, any) {
		return http.MethodPost, "/" + e.Dashboard.Metadata.ID + "/annotations", map[string]any{"time": time.Now().UTC(), "text": "deploy"}
	}, 201},
	{"PUT /{id}/annotations/{annotation}", func(hs *harness, e envelope) (string, string, any) {
		id := e.Dashboard.Metadata.ID
		rec := hs.do(writer, http.MethodPost, "/"+id+"/annotations", map[string]any{"time": time.Now().UTC(), "text": "deploy"})
		var n struct{ ID string }
		if rec.Code != 201 || json.Unmarshal(rec.Body.Bytes(), &n) != nil {
			hs.t.Fatalf("annotate = %d %s", rec.Code, rec.Body.String())
		}
		return http.MethodPut, "/" + id + "/annotations/" + n.ID, map[string]any{"time": time.Now().UTC(), "text": "changed"}
	}, 200},
	{"DELETE /{id}/annotations/{annotation}", func(hs *harness, e envelope) (string, string, any) {
		id := e.Dashboard.Metadata.ID
		rec := hs.do(writer, http.MethodPost, "/"+id+"/annotations", map[string]any{"time": time.Now().UTC(), "text": "deploy"})
		var n struct{ ID string }
		if rec.Code != 201 || json.Unmarshal(rec.Body.Bytes(), &n) != nil {
			hs.t.Fatalf("annotate = %d %s", rec.Code, rec.Body.String())
		}
		return http.MethodDelete, "/" + id + "/annotations/" + n.ID, nil
	}, 204},
}

func TestViewOnlyEveryWriteRouteOfADashboard(t *testing.T) {
	for _, route := range viewOnlyRoutes {
		for _, who := range viewOnlyPeople {
			for _, access := range []string{store.EditInherit, store.EditOwner} {
				t.Run(route.route+"/"+who.name+"/"+access, func(t *testing.T) {
					hs := newHarness(t)
					e := hs.create(writer, doc("web"), "shared")
					e = hs.setAccess(writer, e, access)
					method, path, body := route.ready(hs, e)
					hs.rows.take()
					rec := hs.do(who.who, method, path, body)
					want := who.inherit
					if access == store.EditOwner {
						want = who.owner
					}
					if want == "" {
						if rec.Code != route.ok {
							t.Fatalf("= %d %s, want %d", rec.Code, rec.Body.String(), route.ok)
						}
						return
					}
					if rec.Code != http.StatusForbidden {
						t.Fatalf("= %d %s, want 403", rec.Code, rec.Body.String())
					}
					var got struct{ Code string }
					_ = json.Unmarshal(rec.Body.Bytes(), &got)
					if (got.Code == errViewOnly) != (want == errViewOnly) {
						t.Errorf("the answer's code = %q, want the view-only one only for %q", got.Code, want)
					}
					row := one(t, hs.rows.take())
					if row.Error != want || row.Result != "failure" {
						t.Errorf("the row = %s %s, want a failure %s", row.Result, row.Error, want)
					}
				})
			}
		}
	}
}

// Every route that writes is here or said to change no stored dashboard: a new one fails this until it is placed.
func TestViewOnlyNoWriteRouteIsUnplaced(t *testing.T) {
	placed := []string{
		"POST /", "POST /import", "POST /import/grafana-com", "POST /import/preview", "POST /validate", // a new dashboard of the caller's, or nothing stored
		"POST /ai-feedback", "PUT /{id}/star", "DELETE /{id}/star", // the caller's own marks
		"POST /library-panels", "PUT /library-panels/{id}", "DELETE /library-panels/{id}",
		"POST /library-variables", "PUT /library-variables/{id}", "DELETE /library-variables/{id}",
		"POST /saved-views", "PATCH /saved-views/{view}", "DELETE /saved-views/{view}",
		"POST /playlists", "PUT /playlists/{id}", "DELETE /playlists/{id}",
		"POST /provisioning/reload",
		"PUT /{id}/grants/{kind}/{principal}", "DELETE /{id}/grants/{kind}/{principal}", // who gives is a rule of its own (grants_test.go)
		"POST /{id}/admin-access", "DELETE /{id}/admin-access", "PUT /{id}/owner", // no content of a document is the caller's to change (admin_test.go)
		"PUT /library-panels/{id}/owner", "PUT /library-variables/{id}/owner", // who gives is a rule of its own (library_owner_test.go)
		"POST /folders", "DELETE /folders/{id}", "PUT /folders/{id}/grants/{kind}/{principal}", "DELETE /folders/{id}/grants/{kind}/{principal}", // folders_test.go
	}
	for _, r := range viewOnlyRoutes {
		placed = append(placed, r.route)
	}
	hs := harnessWith(t, &fakeGrafanaCom{}) // the route of the import by number is there while it is on
	router := chi.NewRouter()
	hs.api.Routes(router, func(next http.Handler) http.Handler { return next })
	var unplaced []string
	err := chi.Walk(router, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if method == http.MethodGet {
			return nil
		}
		if r := method + " " + route; !slices.Contains(placed, r) && !slices.Contains(placed, strings.TrimSuffix(r, "/")) {
			unplaced = append(unplaced, r)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(unplaced)
	if len(unplaced) > 0 {
		t.Fatalf("write routes with no answer for a view-only dashboard: %v", unplaced)
	}
}

func TestViewOnlyWhoSetsItAndWhatKeepsIt(t *testing.T) {
	hs := newHarness(t)
	e := hs.create(writer, doc("web"), "shared")
	id := e.Dashboard.Metadata.ID
	if e.EditAccess != "inherit" || !e.CanEdit {
		t.Fatalf("a new dashboard = %q can_edit %v", e.EditAccess, e.CanEdit)
	}
	d := e.Dashboard
	rec := hs.do(otherWriter, http.MethodPut, "/"+id, map[string]any{"dashboard": d, "edit_access": "owner"})
	if row := one(t, hs.rows.take()); rec.Code != 403 || row.Error != errPermission {
		t.Fatalf("another closes it = %d %s", rec.Code, row.Error)
	}
	if rec = hs.do(otherWriter, http.MethodPut, "/"+id, map[string]any{"dashboard": d, "edit_access": "inherit"}); rec.Code != 200 {
		t.Fatalf("the same value is no change: %d %s", rec.Code, rec.Body.String())
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	hs.rows.take()
	for _, bad := range []string{"", "view", "Owner"} {
		if rec = hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": e.Dashboard, "edit_access": bad}); rec.Code != 400 {
			t.Errorf("edit_access %q = %d, want 400", bad, rec.Code)
		}
	}
	hs.rows.take()
	// an administrator closes and opens another's
	cadmin := viewOnlyPeople[4].who
	e = hs.setAccess(cadmin, e, "owner")
	if e.EditAccess != "owner" || !e.CanEdit {
		t.Fatalf("closed by an administrator = %q %v", e.EditAccess, e.CanEdit)
	}
	// a save that does not say keeps it, as do a restore and an undelete
	rec = hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": e.Dashboard})
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	if rec.Code != 200 || e.EditAccess != "owner" {
		t.Fatalf("a save without edit_access = %d %q", rec.Code, e.EditAccess)
	}
	hs.rows.take()
	rec = hs.do(writer, http.MethodPost, "/"+id+"/versions/1/restore", nil)
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	if rec.Code != 200 || e.EditAccess != "owner" {
		t.Fatalf("a restore = %d %q", rec.Code, e.EditAccess)
	}
	row := one(t, hs.rows.take())
	if field(t, row.Before, "edit_access") != "owner" || field(t, row.After, "edit_access") != "owner" {
		t.Errorf("the row's edit_access: before %s after %s", row.Before, row.After)
	}
	hs.do(writer, http.MethodDelete, "/"+id, nil)
	rec = hs.do(writer, http.MethodPost, "/"+id+"/undelete", nil)
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	if rec.Code != 200 || e.EditAccess != "owner" {
		t.Fatalf("an undelete = %d %q", rec.Code, e.EditAccess)
	}
	// created view only
	rec = hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": doc("closed"), "visibility": "shared", "edit_access": "owner"})
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	if rec.Code != 201 || e.EditAccess != "owner" {
		t.Fatalf("created view only = %d %q", rec.Code, e.EditAccess)
	}
}

func TestViewOnlyALockedOne(t *testing.T) {
	hs := newHarness(t)
	locked := doc("web")
	locked.Spec.Ext = map[string]json.RawMessage{}
	locked.Spec.Ext["editable"] = json.RawMessage("false")
	e := hs.create(writer, locked, "shared")
	id := e.Dashboard.Metadata.ID
	unlocked := e.Dashboard
	unlocked.Spec.Ext = nil
	rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": unlocked, "edit_access": "owner"})
	if rec.Code != 409 {
		t.Fatalf("an unlock that also closes = %d %s, want 409", rec.Code, rec.Body.String())
	}
	if rec = hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": unlocked}); rec.Code != 200 {
		t.Fatalf("unlock = %d %s", rec.Code, rec.Body.String())
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	e = hs.setAccess(writer, e, "owner")
	relocked := e.Dashboard
	relocked.Spec.Ext = map[string]json.RawMessage{"editable": json.RawMessage("false")}
	rec = hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": relocked})
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	hs.rows.take()
	open := e.Dashboard
	open.Spec.Ext = nil
	rec = hs.do(otherWriter, http.MethodPut, "/"+id, map[string]any{"dashboard": open})
	if row := one(t, hs.rows.take()); rec.Code != 403 || row.Error != errViewOnly {
		t.Fatalf("another unlocks a view-only one = %d %s", rec.Code, row.Error)
	}
}

// can_edit is what a PUT answers, for each person and dashboard; the list, the recent and the get say the same.
func TestViewOnlyCanEditIsWhatASaveDoes(t *testing.T) {
	for _, who := range viewOnlyPeople {
		for _, access := range []string{store.EditInherit, store.EditOwner} {
			hs := newHarness(t)
			e := hs.setAccess(writer, hs.create(writer, doc("web"), "shared"), access)
			id := e.Dashboard.Metadata.ID
			var got envelope
			rec := hs.do(who.who, http.MethodGet, "/"+id, nil)
			if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &got) != nil {
				t.Fatalf("%s reads = %d %s", who.name, rec.Code, rec.Body.String())
			}
			var list struct {
				Items []summary `json:"items"`
			}
			rec = hs.do(who.who, http.MethodGet, "/", nil)
			if json.Unmarshal(rec.Body.Bytes(), &list) != nil || len(list.Items) != 1 {
				t.Fatalf("%s lists = %s", who.name, rec.Body.String())
			}
			put := hs.do(who.who, http.MethodPut, "/"+id, map[string]any{"dashboard": e.Dashboard}).Code == 200
			if got.CanEdit != put || list.Items[0].CanEdit != put || got.EditAccess != access || list.Items[0].EditAccess != access {
				t.Errorf("%s %s: get %v list %v, a save %v", who.name, access, got.CanEdit, list.Items[0].CanEdit, put)
			}
		}
	}
}

// What was read before a write may be older than the row it changes: the row decides.
func TestViewOnlyTurnedOnBetweenTheReadAndTheWrite(t *testing.T) {
	for _, route := range viewOnlyRoutes {
		if route.route == "POST /{id}/undelete" { // it reads the held row alone
			continue
		}
		t.Run(route.route, func(t *testing.T) {
			hs := newHarness(t)
			e := hs.create(writer, doc("web"), "shared")
			id := e.Dashboard.Metadata.ID
			method, path, body := route.ready(hs, e)
			read, err := hs.store.Get(context.Background(), id)
			if err != nil {
				t.Fatal(err)
			}
			// the owner closes it, leaving the version as it was read so that only the rule refuses
			hs.store.mu.Lock()
			hs.store.rows[id].EditAccess = store.EditOwner
			hs.store.mu.Unlock()
			a := &API{Store: &staleGets{memStore: hs.store, stale: map[string]store.Dashboard{id: read}}, Annotations: hs.ann,
				Audit: hs.rows, Keep: store.Retention{Keep: 50}, NewID: hs.api.NewID}
			router := chi.NewRouter()
			a.Routes(router, func(next http.Handler) http.Handler { return next })
			hs.h = router
			hs.rows.take()
			rec := hs.do(otherWriter, method, path, body)
			if row := one(t, hs.rows.take()); rec.Code != 403 || row.Error != errViewOnly {
				t.Fatalf("= %d %s (%s), want 403 %s", rec.Code, row.Error, rec.Body.String(), errViewOnly)
			}
		})
	}
}

// Writes of another racing the owner's closing: none of theirs lands after it.
func TestViewOnlyConcurrentSaves(t *testing.T) {
	for round := 0; round < 20; round++ {
		hs := newHarness(t)
		e := hs.create(writer, doc("web"), "shared")
		id := e.Dashboard.Metadata.ID
		var wg sync.WaitGroup
		for i := 0; i < 4; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for v := 1; v < 6; v++ {
					hs.do(otherWriter, http.MethodPatch, "/"+id, map[string]any{"version": v,
						"operations": []map[string]any{{"op": "replace", "path": "/metadata/title", "value": "theirs"}}})
				}
			}()
		}
		var closedAt int
		for closedAt == 0 {
			d, err := hs.store.Get(context.Background(), id)
			if err != nil {
				t.Fatal(err)
			}
			doc := d.Doc
			doc.Metadata.Title = "closed"
			if rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": doc, "edit_access": "owner"}); rec.Code == 200 {
				var out envelope
				_ = json.Unmarshal(rec.Body.Bytes(), &out)
				closedAt = out.Dashboard.Metadata.Version
			}
		}
		wg.Wait()
		d, err := hs.store.Get(context.Background(), id)
		if err != nil || d.Doc.Metadata.Version != closedAt || d.Doc.Metadata.Title != "closed" {
			t.Fatalf("round %d: closed at version %d, now %d %q", round, closedAt, d.Doc.Metadata.Version, d.Doc.Metadata.Title)
		}
	}
}

// Team dashboards: an administrator of the cluster in none of its teams sees the view-only ones alone.
func TestViewOnlyTeamDashboardsAndTheAdministrator(t *testing.T) {
	cadmin := person("u-cadmin", nil, auth.PermissionMatrix{"c1": {"*"}})
	th := newTeamHarness(t)
	e := th.shareWithInfra()
	id := e.Dashboard.Metadata.ID
	reads := []string{"/" + id, "/" + id + "/scope", "/" + id + "/versions", "/" + id + "/versions/1", "/" + id + "/export"}
	listed := func(p auth.TokenPayload, path string) int {
		rec := th.do(p, http.MethodGet, path, nil)
		var got struct {
			Items []json.RawMessage `json:"items"`
		}
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &got) != nil {
			t.Fatalf("GET %s = %d %s", path, rec.Code, rec.Body.String())
		}
		return len(got.Items)
	}
	sees := func(want bool) {
		t.Helper()
		for _, path := range reads {
			if got := th.do(cadmin, http.MethodGet, path, nil).Code; (got == 200) != want || !want && got != 404 {
				t.Errorf("GET %s as the administrator = %d, sees=%v", path, got, want)
			}
		}
		n := 0
		if want {
			n = 1
		}
		for _, path := range []string{"/", "/?stars_first=1"} {
			if got := listed(cadmin, path); got != n {
				t.Errorf("list %s: %d items, want %d", path, got, n)
			}
		}
	}
	sees(false)
	for _, route := range viewOnlyRoutes[:3] {
		method, path, body := route.ready(th.harness, e)
		if got := th.do(cadmin, method, path, body).Code; got != 404 {
			t.Errorf("%s on an inherit team dashboard = %d, want 404", route.route, got)
		}
	}
	e = th.setAccess(infraOne, e, "owner")
	sees(true)
	// a person of another team, and a member of its team who only writes
	if got := th.do(dataOne, http.MethodGet, "/"+id, nil).Code; got != 404 {
		t.Errorf("another team reads it: %d", got)
	}
	member := person(infraTwo.UserID, nil, auth.PermissionMatrix{"c1": {kRead, kWrite}})
	th.rows.take()
	rec := th.do(member, http.MethodPut, "/"+id, map[string]any{"dashboard": e.Dashboard})
	if row := one(t, th.rows.take()); rec.Code != 403 || row.Error != errViewOnly {
		t.Fatalf("a member of its team saves = %d %s", rec.Code, row.Error)
	}
	// its deleted one: in the owner's and the administrator's trash, never the team's
	if got := th.do(cadmin, http.MethodDelete, "/"+id, nil).Code; got != 204 {
		t.Fatalf("the administrator deletes = %d", got)
	}
	for who, want := range map[*auth.TokenPayload]int{&infraOne: 1, &cadmin: 1, &member: 0, &dataOne: 0} {
		if got := listed(*who, "/trash"); got != want {
			t.Errorf("trash of %s: %d, want %d", who.UserID, got, want)
		}
	}
	rec = th.do(member, http.MethodPost, "/"+id+"/undelete", nil)
	if rec.Code != 403 {
		t.Fatalf("a member brings it back = %d %s", rec.Code, rec.Body.String())
	}
	if rec = th.do(cadmin, http.MethodPost, "/"+id+"/undelete", nil); rec.Code != 200 {
		t.Fatalf("the administrator brings it back = %d %s", rec.Code, rec.Body.String())
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	// opened by the administrator, it is no longer theirs to see
	e = th.setAccess(cadmin, e, "inherit")
	if e.CanEdit {
		t.Error("can_edit after the administrator opened another team's dashboard")
	}
	sees(false)
	// a team dashboard not view only that is deleted is in its members' trash too: who may edit it brings it back
	if got := th.do(infraOne, http.MethodDelete, "/"+id, nil).Code; got != 204 {
		t.Fatalf("delete = %d", got)
	}
	for who, want := range map[*auth.TokenPayload]int{&infraOne: 1, &cadmin: 0, &member: 1} {
		if got := listed(*who, "/trash"); got != want {
			t.Errorf("trash of an inherit one of %s: %d, want %d", who.UserID, got, want)
		}
	}
}

// A private dashboard of another stays not there for an administrator, view only or not.
func TestViewOnlyOpensNoPrivateOne(t *testing.T) {
	hs := newHarness(t)
	rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": doc("web"), "edit_access": "owner"})
	var e envelope
	if rec.Code != 201 || json.Unmarshal(rec.Body.Bytes(), &e) != nil {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	for _, p := range []auth.TokenPayload{admin, otherWriter} {
		if got := hs.do(p, http.MethodGet, "/"+e.Dashboard.Metadata.ID, nil).Code; got != 404 {
			t.Errorf("%s reads a private one: %d", p.UserID, got)
		}
	}
}

func TestViewOnlyUnreadFactsAreNobodys(t *testing.T) {
	a := &API{}
	folder := ""
	whole := rowFacts{Owner: writer.UserID, Visibility: store.Shared, EditAccess: store.EditInherit, Cluster: "c1", Teams: []store.TeamRef{}, Folder: &folder}
	if got := a.levelOf(t.Context(), writer, whole); got != levelEdit {
		t.Fatalf("whole = %v", got)
	}
	for name, f := range map[string]func(*rowFacts){
		"teams": func(f *rowFacts) { f.Teams = nil }, "edit_access": func(f *rowFacts) { f.EditAccess = "" }, "folder": func(f *rowFacts) { f.Folder = nil },
	} {
		g := whole
		f(&g)
		if got := a.levelOf(t.Context(), writer, g); got != levelNone {
			t.Errorf("%s unread = %v, want none", name, got)
		}
	}
	it := store.PlaylistItem{Owner: writer.UserID, Visibility: store.Shared, EditAccess: store.EditInherit, Cluster: "c1"}
	if got := a.levelOf(t.Context(), writer, itemFacts(it)); got != levelNone {
		t.Errorf("an item whose folder was not read = %v, want none", got)
	}
	g := whole
	g.EditAccess = "folder"
	if got := a.levelOf(t.Context(), otherWriter, g); got != levelView {
		t.Errorf("an edit_access not known = %v, want view", got)
	}
}

// Every other way to a team dashboard: an administrator of its cluster in none of its teams has none while it is inherit.
func TestViewOnlyAnInheritTeamDashboardStaysClosedToTheAdministrator(t *testing.T) {
	cadmin := person("u-cadmin", nil, auth.PermissionMatrix{"c1": {"*"}})
	th := newTeamHarness(t)
	th.api.AIFeedback = newMemAIFeedback()
	lib := th.createLibrary(infraOne, "cpu", "shared", model.Panel{Kind: "timeseries", Queries: []model.Query{{RefID: "A", Expr: "up"}}})
	d := linkedDoc("web", lib.ID, "p1")
	d.Source = &model.Source{Kind: model.SourceGrafanaV1, UID: "uid-team"}
	rec := th.do(infraOne, http.MethodPost, "/", map[string]any{"dashboard": d, "visibility": "team", "teams": []int{2}})
	var e envelope
	if rec.Code != 201 || json.Unmarshal(rec.Body.Bytes(), &e) != nil {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	id := e.Dashboard.Metadata.ID
	// while it is view only the administrator opens it (a recent one) and puts it in a playlist of theirs
	e = th.setAccess(infraOne, e, "owner")
	if rec = th.do(cadmin, http.MethodGet, "/"+id+"?opened=1", nil); rec.Code != 200 {
		t.Fatalf("open = %d", rec.Code)
	}
	rec = th.do(cadmin, http.MethodPost, "/playlists", map[string]any{"name": "wall", "cluster": "c1", "visibility": "shared", "interval_seconds": 45, "dashboards": []string{id}})
	var list struct{ ID string }
	if rec.Code != 201 || json.Unmarshal(rec.Body.Bytes(), &list) != nil {
		t.Fatalf("playlist = %d %s", rec.Code, rec.Body.String())
	}
	reads := []string{"/recent", "/playlists/" + list.ID, "/library-panels/" + lib.ID + "/uses", "/?uid=uid-team", "/panels?cluster=c1&expr=secret_metric_in_a_query_total"}
	for _, path := range reads {
		if rec = th.do(cadmin, http.MethodGet, path, nil); rec.Code != 200 || !strings.Contains(rec.Body.String(), id) {
			t.Errorf("GET %s while view only = %d %s, want the dashboard in it", path, rec.Code, rec.Body.String())
		}
	}
	e = th.setAccess(infraOne, e, "inherit")
	for _, path := range reads {
		if rec = th.do(cadmin, http.MethodGet, path, nil); rec.Code != 200 || strings.Contains(rec.Body.String(), id) {
			t.Errorf("GET %s while inherit = %d %s, want it out", path, rec.Code, rec.Body.String())
		}
	}
	for _, c := range []struct {
		method, path string
		body         any
	}{
		{http.MethodGet, "/" + id + "/annotations", nil},
		{http.MethodPost, "/" + id + "/annotations", map[string]any{"time": time.Now().UTC(), "text": "deploy"}},
		{http.MethodPost, "/" + id + "/versions/1/restore", nil},
		{http.MethodPost, "/ai-feedback", feedbackBody(map[string]any{"dashboard_id": id})},
	} {
		if got := th.do(cadmin, c.method, c.path, c.body).Code; got != 404 {
			t.Errorf("%s %s = %d, want 404", c.method, c.path, got)
		}
	}
	if got := th.do(infraOne, http.MethodDelete, "/"+id, nil).Code; got != 204 {
		t.Fatalf("delete = %d", got)
	}
	if got := th.do(cadmin, http.MethodPost, "/"+id+"/undelete", nil).Code; got != 404 {
		t.Errorf("undelete = %d, want 404", got)
	}
}

// can_edit of a team dashboard and of one of every cluster is what a save does too.
func TestViewOnlyCanEditOfATeamOneAndOfEveryCluster(t *testing.T) {
	cadmin := person("u-cadmin", nil, auth.PermissionMatrix{"c1": {"*"}})
	member := person(infraTwo.UserID, nil, auth.PermissionMatrix{"c1": {kRead, kWrite}})
	nsadmin := person("u-nsadmin", map[string][]string{"c1": {"web"}}, auth.PermissionMatrix{"c1": {"*"}})
	everyReader := person("u-every", nil, auth.PermissionMatrix{"*": {kRead}, "c1": {"*"}})
	check := func(th *teamHarness, who auth.TokenPayload, e envelope) {
		t.Helper()
		id := e.Dashboard.Metadata.ID
		rec := th.do(who, http.MethodGet, "/"+id, nil)
		if rec.Code == 404 {
			return
		}
		var got envelope
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &got) != nil {
			t.Fatalf("%s reads = %d %s", who.UserID, rec.Code, rec.Body.String())
		}
		put := th.do(who, http.MethodPut, "/"+id, map[string]any{"dashboard": got.Dashboard})
		if got.CanEdit != (put.Code == 200) {
			t.Errorf("%s %s: can_edit %v, a save %d %s", who.UserID, got.EditAccess, got.CanEdit, put.Code, put.Body.String())
		}
	}
	for _, access := range []string{store.EditInherit, store.EditOwner} {
		for _, who := range []auth.TokenPayload{infraOne, member, cadmin, nsadmin, admin} {
			th := newTeamHarness(t)
			check(th, who, th.setAccess(infraOne, th.shareWithInfra(), access))
		}
		for _, who := range []auth.TokenPayload{admin, everyReader, writer} {
			th := newTeamHarness(t)
			every := doc("every")
			every.Metadata.Scope.Cluster = "*"
			check(th, who, th.setAccess(admin, th.create(admin, every, "shared"), access))
		}
	}
}

// The addon's writer makes dashboards of the cluster it is on, and keeps one of their own view only.
func TestViewOnlyAReaderWithTheAddonMakesTheirOwn(t *testing.T) {
	hs := newHarness(t)
	added := person("u-added", nil, auth.PermissionMatrix{"c1": {kRead, kWrite}})
	e := hs.create(added, doc("web"), "shared")
	hs.setAccess(added, e, store.EditOwner)
}
