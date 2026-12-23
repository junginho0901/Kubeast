package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// serveAs sends one request as p to a's routes.
func serveAs(a *API, p auth.TokenPayload, method, path string, body any) *httptest.ResponseRecorder {
	r := chi.NewRouter()
	a.Routes(r, func(next http.Handler) http.Handler { return next })
	var buf bytes.Buffer
	if body != nil {
		_ = json.NewEncoder(&buf).Encode(body)
	}
	req := httptest.NewRequest(method, path, &buf)
	req = req.WithContext(context.WithValue(req.Context(), auth.TokenPayloadContextKey(), p))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	return rec
}

// A save at a version that is no longer the dashboard's is a 409 the editor answers with "read it again"
// (writes.ts: conflict). A shared dashboard's other writer opens the editor, the owner renames the dashboard, and the
// other writer's save of the title they changed is that 409, not a refusal of a rename of theirs (403): the version is
// compared before the owner-only fields.
func TestAnotherWritersStaleSaveAfterTheOwnersRenameIsAConflict(t *testing.T) {
	hs := newHarness(t)
	created := hs.create(writer, doc("web"), "shared")
	id := created.Dashboard.Metadata.ID
	opened := created.Dashboard // the other writer's editor, at version 1
	renamed := created.Dashboard
	renamed.Metadata.Name = "web-red"
	if rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": renamed}); rec.Code != http.StatusOK {
		t.Fatalf("the owner's rename = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	opened.Metadata.Title = "Web, their title"
	rec := hs.do(otherWriter, http.MethodPut, "/"+id, map[string]any{"dashboard": opened})
	row := one(t, hs.rows.take())
	if rec.Code != http.StatusConflict || row.Error != errVersionConflict {
		t.Errorf("the other writer's save at version 1 after the owner's rename = %d %s (row error %q), want 409 read it again",
			rec.Code, rec.Body.String(), row.Error)
	}
}

// The same on the row the save holds: the save read the dashboard before the owner's rename (version 1, its old
// name), and the rename lands before the save's transaction locks the row. The check on the held row compares the
// version before the owner-only fields too, so the save is the same 409.
func TestAStaleSaveIsAConflictOnTheHeldRowToo(t *testing.T) {
	hs := newHarness(t)
	created := hs.create(writer, doc("web"), "shared")
	id := created.Dashboard.Metadata.ID
	read, _ := hs.store.Get(t.Context(), id) // what the other writer's save reads first
	renamed := created.Dashboard
	renamed.Metadata.Name = "web-red"
	if rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": renamed}); rec.Code != http.StatusOK {
		t.Fatalf("the owner's rename = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	a := &API{Store: &staleGets{memStore: hs.store, stale: map[string]store.Dashboard{id: read}}, Audit: hs.rows, Keep: store.Retention{Keep: 50}}
	opened := created.Dashboard
	opened.Metadata.Title = "Web, their title"
	rec := serveAs(a, otherWriter, http.MethodPut, "/"+id, map[string]any{"dashboard": opened})
	row := one(t, hs.rows.take())
	if rec.Code != http.StatusConflict || row.Error != errVersionConflict {
		t.Errorf("a save that read version 1, held at version 2 after the owner's rename = %d %s (row error %q), want 409",
			rec.Code, rec.Body.String(), row.Error)
	}
}
