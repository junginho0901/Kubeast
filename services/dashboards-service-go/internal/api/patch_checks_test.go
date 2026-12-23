package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A JSON Patch is an update through writeOne, problemsOf and save, so it takes every check a save takes: only the
// owner renames a dashboard or moves it to another folder, a text holding U+0000 and a link of another scheme than
// http or https are refused with the path, and the checks run again on the row the save holds.

func replaceOp(path string, value any) []map[string]any {
	return []map[string]any{{"op": "replace", "path": path, "value": value}}
}

func TestOnlyTheOwnerRenamesOrMovesADashboardThroughAPatch(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	for _, c := range []struct{ path, value string }{{"/metadata/name", "web-2"}, {"/metadata/folder", "team-b"}} {
		rec, _ := hs.patchDoc(otherWriter, id, map[string]any{"version": 1, "operations": replaceOp(c.path, c.value)})
		if rec.Code != http.StatusForbidden || !strings.Contains(detail(t, rec), "owner") {
			t.Fatalf("another person's patch of %s = %d %s", c.path, rec.Code, rec.Body.String())
		}
		row := one(t, hs.rows.take())
		if row.Action != ActionUpdate || row.Result != audit.ResultFailure || row.Error != errPermission || field(t, row.After, "permission") != "owner" {
			t.Fatalf("its row = %+v after %s", row, row.After)
		}
	}
	if got := hs.store.rows[id].Doc.Metadata; got.Name != "web" || got.Folder != "team-a" || got.Version != 1 {
		t.Fatalf("the dashboard is %+v", got)
	}
	if rec, _ := hs.patchDoc(otherWriter, id, map[string]any{"version": 1, "operations": replaceOp("/metadata/title", "Web by another")}); rec.Code != http.StatusOK {
		t.Fatalf("another person's patch of the title = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	if rec, _ := hs.patchDoc(writer, id, map[string]any{"version": 2, "operations": replaceOp("/metadata/name", "web-2")}); rec.Code != http.StatusOK {
		t.Fatalf("the owner's rename = %d %s", rec.Code, rec.Body.String())
	}
}

func TestAPatchWritingU0000OrALinkOfAnotherSchemeIsRefused(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	for _, c := range []struct {
		ops  []map[string]any
		path string
	}{
		{replaceOp("/metadata/title", "Web"+string(rune(0))), "metadata.title"},
		{replaceOp("/spec/panels/req-rate/title", "Requests"+string(rune(0))), "spec.panels.req-rate.title"},
		{[]map[string]any{{"op": "add", "path": "/spec/links", "value": []any{map[string]any{"title": "Run", "url": "javascript:alert(1)"}}}}, "spec.links[0].url"},
	} {
		rec, _ := hs.patchDoc(writer, id, map[string]any{"version": 1, "operations": c.ops})
		if got := problemPaths(t, rec.Body.Bytes()); rec.Code != http.StatusBadRequest || len(got) != 1 || got[0] != c.path {
			t.Fatalf("a patch writing %s = %d %s", c.path, rec.Code, rec.Body.String())
		}
		if row := one(t, hs.rows.take()); row.Action != ActionUpdate || row.Error != errInvalid {
			t.Fatalf("its row = %+v", row)
		}
	}
	if rec, _ := hs.patchDoc(writer, id, map[string]any{"version": 1, "operations": []map[string]any{{"op": "add", "path": "/spec/links",
		"value": []any{map[string]any{"title": "Runbook", "url": "https://runbooks.example.com/web"}, map[string]any{"title": "Pods", "url": "/pods?ns=web"}}}}}); rec.Code != http.StatusOK {
		t.Fatalf("a patch adding https and path links = %d %s", rec.Code, rec.Body.String())
	}
	if v := hs.store.rows[id].Doc.Metadata.Version; v != 2 {
		t.Fatalf("version %d after one patch taken", v)
	}
}

// The owner made the dashboard private after another person read it (staleGets answers that read): that person's
// patch at the version they read is checked again on the row the save holds and refused as a dashboard not there.
func TestAPatchIsCheckedOnTheRowItChanges(t *testing.T) {
	hs := newHarness(t)
	created := hs.create(writer, doc("web"), "shared")
	id := created.Dashboard.Metadata.ID
	read, err := hs.store.Get(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	if rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": created.Dashboard, "visibility": "private"}); rec.Code != http.StatusOK {
		t.Fatalf("the owner's change = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()

	a := &API{Store: &staleGets{memStore: hs.store, stale: map[string]store.Dashboard{id: read}}, Audit: hs.rows, Keep: store.Retention{Keep: 50}}
	r := chi.NewRouter()
	a.Routes(r, func(next http.Handler) http.Handler { return next })
	req := httptest.NewRequest(http.MethodPatch, "/"+id, strings.NewReader(`{"version":1,"operations":[{"op":"replace","path":"/metadata/title","value":"Seen"}]}`))
	req = req.WithContext(context.WithValue(req.Context(), auth.TokenPayloadContextKey(), otherWriter))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("another person's patch of a dashboard its owner made private = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Action != ActionUpdate || row.Error != errNotFound {
		t.Fatalf("its row = %+v", row)
	}
	if now := hs.store.rows[id]; now.Visibility != store.Private || now.Doc.Metadata.Version != 2 || now.Doc.Metadata.Title != created.Dashboard.Metadata.Title {
		t.Fatalf("after it: %s, version %d, title %q", now.Visibility, now.Doc.Metadata.Version, now.Doc.Metadata.Title)
	}
}
