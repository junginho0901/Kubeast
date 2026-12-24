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
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A restore, and a save after the owner moved the dashboard to a cluster the writer may not write, are checked on the
// row they change too (staleGets answers the reads made before the owner's change).
func TestARestoreAndAMoveAreCheckedOnTheRowTheyChange(t *testing.T) {
	hs := newHarness(t)
	ctx := context.Background()
	restored := hs.create(writer, doc("web"), "shared")
	moved := hs.create(writer, doc("api"), "shared")
	stale := map[string]store.Dashboard{}
	for _, e := range []envelope{restored, moved} {
		d, err := hs.store.Get(ctx, e.Dashboard.Metadata.ID)
		if err != nil {
			t.Fatal(err)
		}
		stale[e.Dashboard.Metadata.ID] = d
	}
	owner := &API{Store: hs.store, Audit: hs.rows, Keep: store.Retention{Keep: 50}}
	ownerRoutes := chi.NewRouter()
	owner.Routes(ownerRoutes, func(next http.Handler) http.Handler { return next })
	toC2 := moved.Dashboard
	toC2.Metadata.Scope.Cluster = "c2"
	both := auth.TokenPayload{UserID: writer.UserID, Perms: auth.PermissionMatrix{"c1": writer.Perms["c1"], "c2": writer.Perms["c1"]}}
	for _, c := range []struct {
		p    auth.TokenPayload
		id   string
		body string
	}{
		{writer, restored.Dashboard.Metadata.ID, `{"dashboard":` + jsonOf(t, restored.Dashboard) + `,"visibility":"private"}`},
		{both, moved.Dashboard.Metadata.ID, `{"dashboard":` + jsonOf(t, toC2) + `}`},
	} {
		req := httptest.NewRequest(http.MethodPut, "/"+c.id, strings.NewReader(c.body))
		req = req.WithContext(context.WithValue(req.Context(), auth.TokenPayloadContextKey(), c.p))
		rec := httptest.NewRecorder()
		ownerRoutes.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("the owner's change = %d %s", rec.Code, rec.Body.String())
		}
	}
	hs.rows.take()

	a := &API{Store: &staleGets{memStore: hs.store, stale: stale}, Audit: hs.rows, Keep: store.Retention{Keep: 50}}
	r := chi.NewRouter()
	a.Routes(r, func(next http.Handler) http.Handler { return next })
	send := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req = req.WithContext(context.WithValue(req.Context(), auth.TokenPayloadContextKey(), otherWriter))
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}
	id := restored.Dashboard.Metadata.ID
	if rec := send(http.MethodPost, "/"+id+"/versions/1/restore", ""); rec.Code != http.StatusNotFound {
		t.Errorf("another person's restore of a dashboard its owner made private = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Error != errNotFound {
		t.Errorf("its row = %+v", row)
	}
	if now := hs.store.rows[id]; now.Visibility != store.Private || now.Doc.Metadata.Version != 2 {
		t.Errorf("after it: %s, version %d", now.Visibility, now.Doc.Metadata.Version)
	}

	id = moved.Dashboard.Metadata.ID
	back := moved.Dashboard
	back.Metadata.Version = 2
	if rec := send(http.MethodPut, "/"+id, `{"dashboard":`+jsonOf(t, back)+`}`); rec.Code != http.StatusNotFound {
		t.Errorf("another person's save of a dashboard its owner moved to c2 = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Error != errNotFound || field(t, row.After, "cluster") != "c2" {
		t.Errorf("its row = %+v after %s", row, row.After)
	}
	if now := hs.store.rows[id]; now.Doc.Metadata.Scope.Cluster != "c2" || now.Doc.Metadata.Version != 2 {
		t.Errorf("after it: cluster %s, version %d", now.Doc.Metadata.Scope.Cluster, now.Doc.Metadata.Version)
	}
}

func jsonOf(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
