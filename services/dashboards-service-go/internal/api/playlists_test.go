package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

func (hs *harness) playlist(p auth.TokenPayload, body map[string]any) playlistEnvelope {
	hs.t.Helper()
	rec := hs.do(p, http.MethodPost, "/playlists", body)
	if rec.Code != http.StatusCreated {
		hs.t.Fatalf("create playlist = %d %s", rec.Code, rec.Body.String())
	}
	var e playlistEnvelope
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
		hs.t.Fatal(err)
	}
	hs.rows.take()
	return e
}

func TestPlaylistWritesLeaveTheirRowsAndFollowThePermissions(t *testing.T) {
	hs := newHarness(t)
	a := hs.create(writer, doc("a"), "shared").Dashboard.Metadata.ID
	b := hs.create(writer, doc("b"), "shared").Dashboard.Metadata.ID
	rec := hs.do(writer, http.MethodPost, "/playlists", map[string]any{"name": "wall", "cluster": "c1", "visibility": "shared",
		"interval_seconds": 45, "dashboards": []string{a, b}})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	var pl playlistEnvelope
	_ = json.Unmarshal(rec.Body.Bytes(), &pl)
	if len(pl.Items) != 2 || pl.Items[0].DashboardID != a || pl.IntervalSeconds != 45 {
		t.Fatalf("created = %+v", pl)
	}
	row := one(t, hs.rows.take())
	if row.Action != ActionPlaylistCreate || row.TargetType != "playlist" || row.TargetID != pl.ID || row.Result != audit.ResultSuccess || row.Cluster != "c1" {
		t.Fatalf("create row = %+v", row)
	}
	if strings.Contains(string(row.After), "Web a") {
		t.Fatalf("the row holds a title: %s", row.After)
	}
	// a reader reads and changes nothing, and the refusal leaves its row
	if rec := hs.do(reader, http.MethodGet, "/playlists/"+pl.ID, nil); rec.Code != http.StatusOK {
		t.Fatalf("reader get = %d", rec.Code)
	}
	if rec := hs.do(reader, http.MethodPost, "/playlists", map[string]any{"name": "x", "cluster": "c1", "dashboards": []string{}}); rec.Code != http.StatusForbidden {
		t.Fatalf("reader create = %d", rec.Code)
	}
	if row := one(t, hs.rows.take()); row.Result != audit.ResultFailure || row.Error != errPermission {
		t.Fatalf("refused create row = %+v", row)
	}
	if rec := hs.do(reader, http.MethodPut, "/playlists/"+pl.ID, map[string]any{"name": "wall", "cluster": "c1", "visibility": "shared", "dashboards": []string{a}, "version": 1}); rec.Code != http.StatusForbidden {
		t.Fatalf("reader update = %d", rec.Code)
	}
	if rec := hs.do(reader, http.MethodDelete, "/playlists/"+pl.ID, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("reader delete = %d", rec.Code)
	}
	if got := actions(hs.rows.take()); len(got) != 2 || got[0] != ActionPlaylistUpdate+":failure" || got[1] != ActionPlaylistDelete+":failure" {
		t.Fatalf("refused rows = %v", got)
	}
	if rec := hs.do(nobody, http.MethodGet, "/playlists", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("nobody list = %d", rec.Code)
	}
	// a cluster the writer does not hold is refused
	if rec := hs.do(writer, http.MethodPost, "/playlists", map[string]any{"name": "other", "cluster": "c2", "dashboards": []string{}}); rec.Code != http.StatusForbidden {
		t.Fatalf("create on c2 = %d", rec.Code)
	}
	if rec := hs.do(elsewhere, http.MethodGet, "/playlists/"+pl.ID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("a reader of another cluster = %d", rec.Code)
	}
	hs.rows.take()
	// a grant limited to namespaces changes none
	if rec := hs.do(limited, http.MethodPost, "/playlists", map[string]any{"name": "ns", "cluster": "c1", "dashboards": []string{}}); rec.Code != http.StatusForbidden {
		t.Fatalf("limited create = %d", rec.Code)
	}
	if row := one(t, hs.rows.take()); row.Error != errNamespaceLimited {
		t.Fatalf("limited row = %+v", row)
	}
	// another writer changes the dashboards of a shared playlist, not its name; a stale save conflicts
	if rec := hs.do(otherWriter, http.MethodPut, "/playlists/"+pl.ID, map[string]any{"name": "wall", "cluster": "c1", "visibility": "shared", "dashboards": []string{b}, "version": 1}); rec.Code != http.StatusOK {
		t.Fatalf("other's change = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Action != ActionPlaylistUpdate || row.ActorUserID != otherWriter.UserID || len(row.Before) == 0 {
		t.Fatalf("update row = %+v", row)
	}
	if rec := hs.do(otherWriter, http.MethodPut, "/playlists/"+pl.ID, map[string]any{"name": "renamed", "cluster": "c1", "visibility": "shared", "dashboards": []string{b}, "version": 2}); rec.Code != http.StatusForbidden {
		t.Fatalf("other's rename = %d", rec.Code)
	}
	if rec := hs.do(writer, http.MethodPut, "/playlists/"+pl.ID, map[string]any{"name": "wall", "cluster": "c1", "visibility": "shared", "dashboards": []string{a}, "version": 1}); rec.Code != http.StatusConflict {
		t.Fatalf("stale put = %d", rec.Code)
	}
	if got := hs.rows.take(); len(got) != 2 || got[1].Error != errVersionConflict {
		t.Fatalf("rows = %v", actions(got))
	}
	if rec := hs.do(writer, http.MethodDelete, "/playlists/"+pl.ID, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d", rec.Code)
	}
	if row := one(t, hs.rows.take()); row.Action != ActionPlaylistDelete || row.Result != audit.ResultSuccess {
		t.Fatalf("delete row = %+v", row)
	}
	if rec := hs.do(writer, http.MethodGet, "/playlists/"+pl.ID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("get after delete = %d", rec.Code)
	}
}

func TestAPlaylistChecksItsBodyAndItsDashboards(t *testing.T) {
	hs := newHarness(t)
	private := hs.create(otherWriter, doc("theirs"), "private").Dashboard.Metadata.ID
	elsewhereDoc := doc("far")
	elsewhereDoc.Metadata.Scope.Cluster = "c2"
	far := hs.create(elsewhere, elsewhereDoc, "shared").Dashboard.Metadata.ID
	mine := hs.create(writer, doc("mine"), "private").Dashboard.Metadata.ID
	missing := "00000000-0000-4000-8000-0000000000ff"
	bad := func(name string, body map[string]any, path string) {
		t.Helper()
		body["cluster"] = "c1"
		rec := hs.do(writer, http.MethodPost, "/playlists", body)
		if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"`+path+`"`) {
			t.Errorf("%s = %d %s, want a problem at %s", name, rec.Code, rec.Body.String(), path)
		}
		if row := one(t, hs.rows.take()); row.Error != errInvalid {
			t.Errorf("%s row = %+v", name, row)
		}
	}
	bad("no name", map[string]any{"dashboards": []string{}}, "name")
	bad("interval under 30 s", map[string]any{"name": "x", "interval_seconds": 29, "dashboards": []string{}}, "interval_seconds")
	bad("interval past a day", map[string]any{"name": "x", "interval_seconds": 86401, "dashboards": []string{}}, "interval_seconds")
	bad("not an id", map[string]any{"name": "x", "dashboards": []string{"nope"}}, "dashboards[0]")
	bad("another's private dashboard", map[string]any{"name": "x", "dashboards": []string{mine, private}}, "dashboards[1]")
	bad("a dashboard of a cluster not read", map[string]any{"name": "x", "dashboards": []string{far}}, "dashboards[0]")
	bad("a dashboard that is not there", map[string]any{"name": "x", "dashboards": []string{missing}}, "dashboards[0]")
	many := make([]string, store.MaxPlaylistItems+1)
	for i := range many {
		many[i] = mine
	}
	bad("too many", map[string]any{"name": "x", "dashboards": many}, "dashboards")
	// the default interval is 60 s, and a name is the owner's alone
	pl := hs.playlist(writer, map[string]any{"name": "ok", "cluster": "c1", "dashboards": []string{mine}})
	if pl.IntervalSeconds != 60 || pl.Visibility != store.Private {
		t.Fatalf("defaults = %+v", pl)
	}
	if rec := hs.do(writer, http.MethodPost, "/playlists", map[string]any{"name": "ok", "cluster": "c1", "dashboards": []string{}}); rec.Code != http.StatusConflict {
		t.Fatalf("name taken = %d", rec.Code)
	}
	hs.rows.take()
	// a private playlist is its owner's alone
	if rec := hs.do(otherWriter, http.MethodGet, "/playlists/"+pl.ID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("other's get = %d", rec.Code)
	}
	if rec := hs.do(otherWriter, http.MethodDelete, "/playlists/"+pl.ID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("other's delete = %d", rec.Code)
	}
	hs.rows.take()
	var list struct{ Items []playlistSummary }
	_ = json.Unmarshal(hs.do(otherWriter, http.MethodGet, "/playlists", nil).Body.Bytes(), &list)
	if len(list.Items) != 0 {
		t.Fatalf("other's list = %+v", list.Items)
	}
}

// A reader of a shared playlist sees only the dashboards they may read, the others counted and never named, and a
// dashboard deleted since is counted as gone.
func TestAPlaylistShowsAReaderOnlyTheDashboardsTheyMayRead(t *testing.T) {
	hs := newHarness(t)
	open := hs.create(writer, doc("open"), "shared").Dashboard.Metadata.ID
	secret := hs.create(writer, doc("secret"), "private").Dashboard.Metadata.ID
	soon := hs.create(writer, doc("soon"), "shared").Dashboard.Metadata.ID
	pl := hs.playlist(writer, map[string]any{"name": "mix", "cluster": "c1", "visibility": "shared", "dashboards": []string{open, secret, soon}})
	if rec := hs.do(writer, http.MethodDelete, "/"+soon, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete dashboard = %d", rec.Code)
	}
	hs.rows.take()
	var got playlistEnvelope
	rec := hs.do(reader, http.MethodGet, "/playlists/"+pl.ID, nil)
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	if len(got.Items) != 1 || got.Items[0].DashboardID != open || got.Hidden != 1 || got.Gone != 1 {
		t.Fatalf("reader's view = %s", rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "secret") {
		t.Fatalf("the answer names a dashboard the reader may not read: %s", rec.Body.String())
	}
	// the list counts the dashboards and reads each playlist once
	rec = hs.do(reader, http.MethodGet, "/playlists?q=MI", nil)
	var list struct{ Items []playlistSummary }
	_ = json.Unmarshal(rec.Body.Bytes(), &list)
	if len(list.Items) != 1 || list.Items[0].Items != 3 {
		t.Fatalf("list = %s", rec.Body.String())
	}
}

// With no playlist store the routes answer 404 and leave no row.
func TestPlaylistRoutesAre404WithoutAStore(t *testing.T) {
	rw := &rows{}
	a := &API{Store: newMemStore(), Audit: rw, NewID: func() string { return "x" }}
	r := chi.NewRouter()
	a.Routes(r, func(next http.Handler) http.Handler { return next })
	for _, c := range []struct{ method, path string }{{http.MethodGet, "/playlists"}, {http.MethodGet, "/playlists/00000000-0000-4000-8000-000000000001"},
		{http.MethodPost, "/playlists"}, {http.MethodPut, "/playlists/00000000-0000-4000-8000-000000000001"}, {http.MethodDelete, "/playlists/00000000-0000-4000-8000-000000000001"}} {
		req := httptest.NewRequest(c.method, c.path, strings.NewReader("{}"))
		req = req.WithContext(context.WithValue(req.Context(), auth.TokenPayloadContextKey(), writer))
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Errorf("%s %s = %d", c.method, c.path, rec.Code)
		}
	}
	if got := rw.take(); len(got) != 0 {
		t.Fatalf("rows = %v", actions(got))
	}
}

// A save by someone who cannot read a dashboard of the playlist neither shows it nor drops it: it stays where it was.
func TestASaveByAnotherWriterKeepsTheDashboardsTheyCannotRead(t *testing.T) {
	hs := newHarness(t)
	both := auth.TokenPayload{UserID: "u-both", Email: "both@example.com", Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "resource.dashboard.write"}, "c2": {"resource.*.read"}}}
	d1 := hs.create(writer, doc("near"), "shared").Dashboard.Metadata.ID
	farDoc := doc("far")
	farDoc.Metadata.Scope.Cluster = "c2"
	d2 := hs.create(elsewhere, farDoc, "shared").Dashboard.Metadata.ID
	d3 := hs.create(writer, doc("third"), "shared").Dashboard.Metadata.ID
	pl := hs.playlist(both, map[string]any{"name": "mix", "cluster": "c1", "visibility": "shared", "dashboards": []string{d1, d2, d3}})
	// the other writer sees two of the three and changes the interval and the order of the two
	var seen playlistEnvelope
	_ = json.Unmarshal(hs.do(otherWriter, http.MethodGet, "/playlists/"+pl.ID, nil).Body.Bytes(), &seen)
	if len(seen.Items) != 2 || seen.Hidden != 1 {
		t.Fatalf("other's view = %+v", seen)
	}
	rec := hs.do(otherWriter, http.MethodPut, "/playlists/"+pl.ID, map[string]any{"name": "mix", "cluster": "c1", "visibility": "shared",
		"interval_seconds": 120, "dashboards": []string{d3, d1}, "version": 1})
	if rec.Code != http.StatusOK {
		t.Fatalf("other's save = %d %s", rec.Code, rec.Body.String())
	}
	row := one(t, hs.rows.take())
	if kept, _ := field(t, row.After, "unreadable_kept").(float64); kept != 1 {
		t.Fatalf("the row says %v kept: %s", kept, row.After)
	}
	var after playlistEnvelope
	_ = json.Unmarshal(hs.do(both, http.MethodGet, "/playlists/"+pl.ID, nil).Body.Bytes(), &after)
	got := []string{}
	for _, it := range after.Items {
		got = append(got, it.DashboardID)
	}
	if strings.Join(got, ",") != strings.Join([]string{d3, d2, d1}, ",") || after.IntervalSeconds != 120 {
		t.Fatalf("the owner's view after = %v (%d s), want the hidden one kept in its place", got, after.IntervalSeconds)
	}
	// the one who can read it removes it by sending the list without it
	rec = hs.do(both, http.MethodPut, "/playlists/"+pl.ID, map[string]any{"name": "mix", "cluster": "c1", "visibility": "shared",
		"interval_seconds": 120, "dashboards": []string{d3, d1}, "version": 2})
	if rec.Code != http.StatusOK {
		t.Fatalf("reader's save = %d %s", rec.Code, rec.Body.String())
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &after)
	if len(after.Items) != 2 {
		t.Fatalf("after the removal = %+v", after.Items)
	}
}
