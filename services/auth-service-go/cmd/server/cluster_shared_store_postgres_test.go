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

// A store row saved at an address another cluster reads is held to the shared-store rule by the create handler: this
// test fails when the call to the rule is taken out of it.
func TestPostgresCreateStoreIsHeldToTheSharedStoreRule(t *testing.T) {
	pool := signInDatabase(t)
	ctx := context.Background()
	registry := cluster.NewPostgresRegistry(pool, nil)
	secrets := cluster.NewFilesystemSecretStore(t.TempDir())
	first, err := registry.AddExternal(ctx, "shared-first", "apiVersion: v1\nkind: Config\n", "", "", "tester", secrets)
	if err != nil {
		t.Fatal(err)
	}
	second, err := registry.AddExternal(ctx, "shared-second", "apiVersion: v1\nkind: Config\n", "", "", "tester", secrets)
	if err != nil {
		t.Fatal(err)
	}
	h := handler.NewClustersHandler(registry, secrets, &recordedAudit{}, config.Config{})
	asUpdate := auth.PermissionMatrix{"*": {auth.PermClustersList, auth.PermClustersUpdate}}
	create := func(id cluster.ID, body map[string]any) *httptest.ResponseRecorder {
		t.Helper()
		b, _ := json.Marshal(body)
		route := chi.NewRouteContext()
		route.URLParams.Add("id", string(id))
		req := httptest.NewRequest(http.MethodPost, "/api/v1/clusters/"+string(id)+"/stores", strings.NewReader(string(b)))
		req.Header.Set("Content-Type", "application/json")
		req = req.WithContext(auth.WithPayload(context.WithValue(req.Context(), chi.RouteCtxKey, route),
			auth.TokenPayload{UserID: "u1", Email: "admin@example.com", Perms: asUpdate}))
		w := httptest.NewRecorder()
		h.CreateClusterStore(w, req)
		return w
	}

	const addr = "https://shared-store.example"
	if w := create(first.ID, map[string]any{"signal": "metrics", "kind": "prometheus", "name": "m", "url": addr}); w.Code != http.StatusCreated {
		t.Fatalf("the first cluster alone in the store: %d %s", w.Code, w.Body.String())
	}
	// the second cluster at the same address, with a value: the first would be refused at once
	if w := create(second.ID, map[string]any{"signal": "metrics", "kind": "prometheus", "name": "m", "url": addr + "/", "cluster_value": "second"}); w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), string(first.ID)) {
		t.Errorf("a second cluster at a store another reads with no value: %d %s, want 400 naming the first", w.Code, w.Body.String())
	}
	// and without a value
	if w := create(second.ID, map[string]any{"signal": "metrics", "kind": "prometheus", "name": "m", "url": addr}); w.Code != http.StatusBadRequest {
		t.Errorf("a second cluster with no value: %d %s, want 400", w.Code, w.Body.String())
	}
	if stores, _ := registry.ListStores(ctx, second.ID); len(stores) != 0 {
		t.Errorf("a refused create left stores %+v", stores)
	}
}

// The same rule holds for the columns of a cluster saved by PATCH: this test fails when the call is taken out of
// UpdateCluster.
func TestPostgresPatchClusterIsHeldToTheSharedStoreRule(t *testing.T) {
	pool := signInDatabase(t)
	ctx := context.Background()
	registry := cluster.NewPostgresRegistry(pool, nil)
	secrets := cluster.NewFilesystemSecretStore(t.TempDir())
	first, err := registry.AddExternal(ctx, "patch-first", "apiVersion: v1\nkind: Config\n", "", "", "tester", secrets)
	if err != nil {
		t.Fatal(err)
	}
	second, err := registry.AddExternal(ctx, "patch-second", "apiVersion: v1\nkind: Config\n", "", "", "tester", secrets)
	if err != nil {
		t.Fatal(err)
	}
	h := handler.NewClustersHandler(registry, secrets, &recordedAudit{}, config.Config{})
	asUpdate := auth.PermissionMatrix{"*": {auth.PermClustersList, auth.PermClustersUpdate}}
	patch := func(id cluster.ID, body map[string]any) *httptest.ResponseRecorder {
		t.Helper()
		b, _ := json.Marshal(body)
		route := chi.NewRouteContext()
		route.URLParams.Add("id", string(id))
		req := httptest.NewRequest(http.MethodPatch, "/api/v1/clusters/"+string(id), strings.NewReader(string(b)))
		req.Header.Set("Content-Type", "application/json")
		req = req.WithContext(auth.WithPayload(context.WithValue(req.Context(), chi.RouteCtxKey, route),
			auth.TokenPayload{UserID: "u1", Email: "admin@example.com", Perms: asUpdate}))
		w := httptest.NewRecorder()
		h.UpdateCluster(w, req)
		return w
	}

	const addr = "https://patch-shared.example"
	if w := patch(first.ID, map[string]any{"prometheus_url": addr}); w.Code != http.StatusOK {
		t.Fatalf("the first cluster alone in the store: %d %s", w.Code, w.Body.String())
	}
	// a second cluster at that address, with its value: the first would be refused at once
	if w := patch(second.ID, map[string]any{"prometheus_url": addr, "prometheus_cluster_label": "second"}); w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), string(first.ID)) {
		t.Errorf("a second cluster at a store another reads with no value: %d %s, want 400 naming the first", w.Code, w.Body.String())
	}
	// and with no value
	if w := patch(second.ID, map[string]any{"prometheus_url": addr}); w.Code != http.StatusBadRequest {
		t.Errorf("a second cluster with no value: %d %s, want 400", w.Code, w.Body.String())
	}
	// once the first has its value, the second may come with its own
	if w := patch(first.ID, map[string]any{"prometheus_cluster_label": "first"}); w.Code != http.StatusOK {
		t.Fatalf("the first names itself: %d %s", w.Code, w.Body.String())
	}
	if w := patch(second.ID, map[string]any{"prometheus_url": addr, "prometheus_cluster_label": "second"}); w.Code != http.StatusOK {
		t.Errorf("the second with its value beside a first that has one: %d %s", w.Code, w.Body.String())
	}
}

// A store row changed after it was saved is held to the rule too: this test fails when the call is taken out of
// UpdateClusterStore.
func TestPostgresUpdateStoreIsHeldToTheSharedStoreRule(t *testing.T) {
	pool := signInDatabase(t)
	ctx := context.Background()
	registry := cluster.NewPostgresRegistry(pool, nil)
	secrets := cluster.NewFilesystemSecretStore(t.TempDir())
	var ids []cluster.ID
	for _, name := range []string{"update-first", "update-second"} {
		meta, err := registry.AddExternal(ctx, name, "apiVersion: v1\nkind: Config\n", "", "", "tester", secrets)
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, meta.ID)
	}
	h := handler.NewClustersHandler(registry, secrets, &recordedAudit{}, config.Config{})
	asUpdate := auth.PermissionMatrix{"*": {auth.PermClustersList, auth.PermClustersUpdate}}
	call := func(fn http.HandlerFunc, method string, id cluster.ID, params map[string]string, body map[string]any) *httptest.ResponseRecorder {
		t.Helper()
		b, _ := json.Marshal(body)
		route := chi.NewRouteContext()
		route.URLParams.Add("id", string(id))
		for k, v := range params {
			route.URLParams.Add(k, v)
		}
		req := httptest.NewRequest(method, "/api/v1/clusters/"+string(id)+"/stores", strings.NewReader(string(b)))
		req.Header.Set("Content-Type", "application/json")
		req = req.WithContext(auth.WithPayload(context.WithValue(req.Context(), chi.RouteCtxKey, route),
			auth.TokenPayload{UserID: "u1", Email: "admin@example.com", Perms: asUpdate}))
		w := httptest.NewRecorder()
		fn(w, req)
		return w
	}

	const addr = "https://update-shared.example"
	for i, id := range ids {
		body := map[string]any{"signal": "metrics", "kind": "prometheus", "name": "m", "url": addr, "cluster_value": "v" + string(rune('1'+i))}
		if w := call(h.CreateClusterStore, http.MethodPost, id, nil, body); w.Code != http.StatusCreated {
			t.Fatalf("create for %s: %d %s", id, w.Code, w.Body.String())
		}
	}
	params := map[string]string{"signal": "metrics", "name": "m"}
	// the second takes its value out of a store the first reads: it would read both
	if w := call(h.UpdateClusterStore, http.MethodPatch, ids[1], params, map[string]any{"cluster_value": ""}); w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), string(ids[0])) {
		t.Errorf("taking the value out of a shared store: %d %s, want 400 naming the first", w.Code, w.Body.String())
	}
	if w := call(h.UpdateClusterStore, http.MethodPatch, ids[1], params, map[string]any{"cluster_value": "other"}); w.Code != http.StatusOK {
		t.Errorf("changing the value to another: %d %s", w.Code, w.Body.String())
	}
}
