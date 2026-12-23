package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// The stores API through its handlers on the real migrations: what each answer, audit row and Secret a request leaves is
// held here, so a guard taken out of a handler fails a line of this test (permission of the list and of the create, the
// kind a create needs, the audit row of a success and of a missing store, the Secret a delete takes with it, the Secret
// name the old PATCH writes a header to).
func TestPostgresClusterStoresAPIEndToEnd(t *testing.T) {
	pool := signInDatabase(t)
	ctx := context.Background()
	registry := cluster.NewPostgresRegistry(pool, nil)
	secrets := cluster.NewFilesystemSecretStore(t.TempDir())
	meta, err := registry.AddExternal(ctx, "stores-api", "apiVersion: v1\nkind: Config\n", "", "", "tester", secrets)
	if err != nil {
		t.Fatal(err)
	}
	id := string(meta.ID)
	rec := &recordedAudit{}
	h := handler.NewClustersHandler(registry, secrets, rec, config.Config{})

	asList := auth.PermissionMatrix{"*": {auth.PermClustersList}}
	asUpdate := auth.PermissionMatrix{"*": {auth.PermClustersList, auth.PermClustersUpdate}}
	nobody := auth.PermissionMatrix{}
	call := func(fn http.HandlerFunc, method, path string, params map[string]string, perms auth.PermissionMatrix, body any) *httptest.ResponseRecorder {
		t.Helper()
		var rd *strings.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rd = strings.NewReader(string(b))
		} else {
			rd = strings.NewReader("")
		}
		route := chi.NewRouteContext()
		for k, v := range params {
			route.URLParams.Add(k, v)
		}
		req := httptest.NewRequest(method, path, rd)
		req.Header.Set("Content-Type", "application/json")
		req = req.WithContext(auth.WithPayload(context.WithValue(req.Context(), chi.RouteCtxKey, route),
			auth.TokenPayload{UserID: "u1", Email: "admin@example.com", Perms: perms}))
		w := httptest.NewRecorder()
		fn(w, req)
		return w
	}
	storesPath := "/api/v1/clusters/" + id + "/stores"
	idParam := map[string]string{"id": id}
	created := func(name, signal, kind string, extra map[string]any) *httptest.ResponseRecorder {
		body := map[string]any{"signal": signal, "name": name, "url": "https://" + name + ".example"}
		if kind != "" {
			body["kind"] = kind
		}
		for k, v := range extra {
			body[k] = v
		}
		return call(h.CreateClusterStore, http.MethodPost, storesPath, idParam, asUpdate, body)
	}

	// The list takes admin.clusters.list.
	if w := call(h.ListClusterStores, http.MethodGet, storesPath, idParam, nobody, nil); w.Code != http.StatusForbidden {
		t.Errorf("list without admin.clusters.list: %d, want 403", w.Code)
	}
	if w := call(h.ListClusterStores, http.MethodGet, storesPath, idParam, asList, nil); w.Code != http.StatusOK {
		t.Errorf("list with admin.clusters.list: %d %s, want 200", w.Code, w.Body.String())
	}

	// The create takes admin.clusters.update: list alone is refused and leaves no store and no success row.
	if w := call(h.CreateClusterStore, http.MethodPost, storesPath, idParam, asList, map[string]any{"signal": "logs", "name": "x", "kind": "loki", "url": "https://x.example"}); w.Code != http.StatusForbidden {
		t.Errorf("create with only admin.clusters.list: %d, want 403", w.Code)
	}
	if stores, _ := registry.ListStores(ctx, meta.ID); len(stores) != 0 {
		t.Errorf("a refused create left stores %+v", stores)
	}
	if rows := rec.successes("admin.cluster.store.add"); len(rows) != 0 {
		t.Errorf("a refused create wrote success rows %+v", rows)
	}

	// A create names the kind of its store, which the old columns left to the install's backend.
	if w := created("nokind", "logs", "", nil); w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "kind") {
		t.Errorf("create without a kind: %d %s, want 400 naming kind", w.Code, w.Body.String())
	}
	if len(rec.failures("admin.cluster.store.add")) != 1 {
		t.Errorf("failure rows of the refused create = %+v, want one", rec.failures("admin.cluster.store.add"))
	}

	// A create with a header: 201, one success row, and the Secret under the store's own name.
	own := cluster.LogSearchSecretName(meta.ID)
	if w := created("first", "logs", "loki", map[string]any{"auth": map[string]any{"type": "bearer", "token": "tok-first"}}); w.Code != http.StatusCreated {
		t.Fatalf("create first: %d %s", w.Code, w.Body.String())
	}
	if rows := rec.successes("admin.cluster.store.add"); len(rows) != 1 || rows[0].TargetID != id {
		t.Errorf("success rows of the create = %+v, want one for the cluster", rows)
	}
	firstSecret := cluster.StoreSecretName(cluster.SignalLogs, meta.ID, "first")
	if v, err := secrets.ReadValue(ctx, firstSecret, cluster.StoreAuthKey); err != nil || !strings.Contains(v, "tok-first") {
		t.Errorf("the Secret of first = %q, %v", v, err)
	}

	// The old PATCH after the cluster's own old Secret name went to a store that is no default any more: its header goes
	// to a name no store holds, and the store's Secret keeps its value.
	if _, err := registry.AddStore(ctx, cluster.Store{ClusterID: meta.ID, Signal: cluster.SignalLogs, Name: "legacy", Kind: cluster.LogStoreKindLoki, URL: "https://legacy.example", AuthSecretName: own, IsDefault: true}, cluster.SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if err := secrets.WriteValue(ctx, own, cluster.StoreAuthKey, "Bearer tok-legacy"); err != nil {
		t.Fatal(err)
	}
	if w := created("third", "logs", "loki", map[string]any{"is_default": true}); w.Code != http.StatusCreated {
		t.Fatalf("create third: %d %s", w.Code, w.Body.String())
	}
	if w := call(h.DeleteClusterStore, http.MethodDelete, storesPath+"/logs/third", map[string]string{"id": id, "signal": "logs", "name": "third"}, asUpdate, nil); w.Code != http.StatusNoContent {
		t.Fatalf("delete third: %d %s", w.Code, w.Body.String())
	}
	if d, _ := registry.ListStores(ctx, meta.ID); len(d) != 2 {
		t.Fatalf("stores before the old PATCH = %+v", d)
	}
	if w := call(h.UpdateCluster, http.MethodPatch, "/api/v1/clusters/"+id, idParam, asUpdate, map[string]any{
		"log_search_url": "https://patched.example", "log_search_auth": map[string]any{"type": "bearer", "token": "tok-patched"},
	}); w.Code != http.StatusOK {
		t.Fatalf("old PATCH: %d %s", w.Code, w.Body.String())
	}
	if v, err := secrets.ReadValue(ctx, own, cluster.StoreAuthKey); err != nil || !strings.Contains(v, "tok-legacy") {
		t.Errorf("the old PATCH overwrote another store's Secret %s: %q, %v", own, v, err)
	}
	name, _ := registry.LogSearchAuthSecretName(ctx, meta.ID)
	if name == "" || name == own {
		t.Errorf("the old PATCH's Secret name = %q, want one no store holds (not %q)", name, own)
	}
	if v, err := secrets.ReadValue(ctx, name, cluster.StoreAuthKey); err != nil || !strings.Contains(v, "tok-patched") {
		t.Errorf("the old PATCH's header in %s: %q, %v", name, v, err)
	}

	// A store that is gone: PATCH writes a failure row, 404.
	if w := call(h.UpdateClusterStore, http.MethodPatch, storesPath+"/logs/ghost", map[string]string{"id": id, "signal": "logs", "name": "ghost"}, asUpdate, map[string]any{"display_name": "x"}); w.Code != http.StatusNotFound {
		t.Errorf("PATCH of a store that is not there: %d, want 404", w.Code)
	}
	if rows := rec.failures("admin.cluster.store.update"); len(rows) != 1 {
		t.Errorf("failure rows of the PATCH of a missing store = %+v, want one", rows)
	}

	// The delete takes the Secret with the row, and writes its success row.
	if w := call(h.DeleteClusterStore, http.MethodDelete, storesPath+"/logs/first", map[string]string{"id": id, "signal": "logs", "name": "first"}, asUpdate, nil); w.Code != http.StatusNoContent {
		t.Fatalf("delete first: %d %s", w.Code, w.Body.String())
	}
	if _, err := secrets.ReadValue(ctx, firstSecret, cluster.StoreAuthKey); err == nil {
		t.Error("the Secret of a deleted store is still there")
	}
	if rows := rec.successes("admin.cluster.store.delete"); len(rows) != 2 {
		t.Errorf("success rows of the deletes = %d, want 2 (third and first)", len(rows))
	}
}
