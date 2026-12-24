package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
)

// These run against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): a throwaway database,
// migrated with the real migrations.
func labelNamesHandler(t *testing.T) (*ClustersHandler, *memAuditStore, *atomic.Int32, cluster.ID) {
	t.Helper()
	raw := os.Getenv("DBMIGRATE_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("DBMIGRATE_TEST_DATABASE_URL not set: needs a PostgreSQL server")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	name := fmt.Sprintf("auth_label_names_test_%d", time.Now().UnixNano())
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatalf("create database: %v", err)
	}
	u, _ := url.Parse(raw)
	u.Path = "/" + name
	pool, err := pgxpool.New(ctx, u.String())
	if err != nil {
		t.Fatalf("pool: %v", err)
	}
	t.Cleanup(func() {
		pool.Close()
		_, _ = admin.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)")
		admin.Close(ctx)
	})
	if _, err := dbmigrate.Up(ctx, pool); err != nil {
		t.Fatalf("migrations: %v", err)
	}
	secrets := cluster.NewFilesystemSecretStore(t.TempDir())
	reg := cluster.NewPostgresRegistry(pool, secrets)
	meta, err := reg.AddExternal(ctx, "Prod", "apiVersion: v1\nkind: Config\n", "", "", "tester", secrets)
	if err != nil {
		t.Fatalf("AddExternal: %v", err)
	}
	var invalidated atomic.Int32
	k8s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/invalidate") {
			invalidated.Add(1)
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(k8s.Close)
	store := &memAuditStore{}
	return NewClustersHandler(reg, secrets, store, config.Config{K8sServiceURL: k8s.URL}), store, &invalidated, meta.ID
}

func patchClusterAs(h *ClustersHandler, id cluster.ID, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPatch, "/api/v1/clusters/"+string(id), strings.NewReader(body))
	r = r.WithContext(auth.WithPayload(r.Context(), auth.TokenPayload{
		UserID: "a1", Email: "admin@example.com", Perms: auth.PermissionMatrix{"*": {auth.PermClustersUpdate, auth.PermClustersList}},
	}))
	rc := chi.NewRouteContext()
	rc.URLParams.Add("id", string(id))
	r = r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rc))
	w := httptest.NewRecorder()
	h.UpdateCluster(w, r)
	return w
}

// Names saved: 200, the answer and the success row hold them (names only), and k8s-service is told to drop its bundle.
func TestUpdateCluster_LabelNamesSaved(t *testing.T) {
	h, store, invalidated, id := labelNamesHandler(t)
	w := patchClusterAs(h, id, `{"label_names":{"logs":{"kind":"loki","namespace":"namespace","pod":"pod","container":"container"},"metrics":{"cluster":"k8s_cluster_name"}}}`)
	if w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	var got struct {
		LabelNames map[string]map[string]any `json:"label_names"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || got.LabelNames["logs"]["namespace"] != "namespace" || got.LabelNames["metrics"]["cluster"] != "k8s_cluster_name" {
		t.Fatalf("answer: %s", w.Body.String())
	}
	if len(store.written) != 1 || store.written[0].Action != "admin.cluster.update" || store.written[0].Result != audit.ResultSuccess ||
		!strings.Contains(string(store.written[0].After), `"label_names"`) || !strings.Contains(string(store.written[0].After), `"k8s_cluster_name"`) {
		t.Fatalf("rows %+v", store.written)
	}
	if invalidated.Load() != 1 {
		t.Errorf("k8s-service was told %d times", invalidated.Load())
	}
	// a signal given again replaces that signal alone; null clears it
	w = patchClusterAs(h, id, `{"label_names":{"logs":null}}`)
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), `"logs"`) || !strings.Contains(w.Body.String(), `"metrics"`) {
		t.Fatalf("after clearing logs: %d %s", w.Code, w.Body.String())
	}
}

// A patch that holds no names reads and records as before: no label_names key in the answer, the row or the list, and
// k8s-service is not told for a change that is only shown.
func TestUpdateCluster_WithoutLabelNamesTheRowAndAuditAreAsBefore(t *testing.T) {
	h, store, invalidated, id := labelNamesHandler(t)
	w := patchClusterAs(h, id, `{"display_name":"Prod (eu)"}`)
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), "label_names") {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if len(store.written) != 1 || strings.Contains(string(store.written[0].After), "label_names") || strings.Contains(string(store.written[0].Before), "label_names") {
		t.Fatalf("rows %+v", store.written)
	}
	if invalidated.Load() != 0 {
		t.Errorf("a display name told k8s-service %d times", invalidated.Load())
	}
	// the list of clusters has no key for a cluster with no names
	r := httptest.NewRequest(http.MethodGet, "/api/v1/clusters", nil)
	r = r.WithContext(auth.WithPayload(r.Context(), auth.TokenPayload{UserID: "a1", Perms: auth.PermissionMatrix{"*": {auth.PermClustersList}}}))
	lw := httptest.NewRecorder()
	h.ListClusters(lw, r)
	if lw.Code != http.StatusOK || strings.Contains(lw.Body.String(), "label_names") {
		t.Fatalf("list: %d %s", lw.Code, lw.Body.String())
	}
	// and an empty group changes nothing, so it does not move the connection either
	if w := patchClusterAs(h, id, `{"label_names":{}}`); w.Code != http.StatusOK || invalidated.Load() != 0 {
		t.Errorf("an empty names object: %d, told %d times", w.Code, invalidated.Load())
	}
}
