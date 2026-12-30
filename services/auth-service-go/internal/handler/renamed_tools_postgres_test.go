package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
)

// Runs against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): a key of a renamed tool opens
// nothing through the role and grant routes, stored or sent.
func TestRenamedToolKeysThroughTheRoutes(t *testing.T) {
	raw := os.Getenv("DBMIGRATE_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("DBMIGRATE_TEST_DATABASE_URL not set: needs a PostgreSQL server")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	name := fmt.Sprintf("auth_renamed_tools_test_%d", time.Now().UnixNano())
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
	repo := repository.New(pool)
	if err := repo.SeedSystemRoles(ctx); err != nil {
		t.Fatalf("roles: %v", err)
	}
	member, err := repo.GetRoleByName(ctx, "Member")
	if err != nil || member == nil {
		t.Fatalf("role Member: %v", err)
	}
	if err := repo.CreateUser(ctx, &model.User{ID: "u1", Name: "u1", Email: "u1@example.com", RoleID: member.ID, PasswordHash: "x", CreatedAt: time.Now(), UpdatedAt: time.Now()}); err != nil {
		t.Fatalf("user: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO clusters (id, display_name, mode) VALUES ('c1', 'c1', 'external')`); err != nil {
		t.Fatalf("cluster: %v", err)
	}
	old, err := repo.CreateRole(ctx, "Old", "", []string{"ai.tool.prometheus_query"})
	if err != nil {
		t.Fatalf("role Old: %v", err)
	}

	// manages users and roles, reaches no cluster
	editor := auth.TokenPayload{UserID: "a1", Email: "a1@example.com", Perms: auth.PermissionMatrix{"*": {"admin.users.*", "admin.roles.*"}}}
	ah := &AuthHandler{repo: repo, auditStore: &memAuditStore{}, teams: repo}
	rh := &RoleHandler{repo: repo, auditStore: &memAuditStore{}}
	call := func(h http.HandlerFunc, method, body string, params map[string]string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/", strings.NewReader(body))
		rc := chi.NewRouteContext()
		for k, v := range params {
			rc.URLParams.Add(k, v)
		}
		r = r.WithContext(auth.WithPayload(context.WithValue(r.Context(), chi.RouteCtxKey, rc), editor))
		w := httptest.NewRecorder()
		h(w, r)
		return w
	}
	expect := func(what string, w *httptest.ResponseRecorder, status int, says string) {
		t.Helper()
		if w.Code != status || !strings.Contains(w.Body.String(), says) {
			t.Fatalf("%s: %d %s, want %d %q", what, w.Code, w.Body.String(), status, says)
		}
	}
	grant := func() *httptest.ResponseRecorder {
		return call(ah.SetUserClusterRole, http.MethodPut, `{"role":"Old"}`, map[string]string{"user_id": "u1", "cluster_id": "c1"})
	}
	body := func(name string) string {
		b, _ := json.Marshal(map[string]any{"name": name, "permissions": []string{"ai.tool.prometheus_query"}})
		return string(b)
	}

	// an old key sent in a save
	expect("create", call(rh.CreateRole, http.MethodPost, body("New"), nil), http.StatusBadRequest, "Unknown permissions: ai.tool.prometheus_query")
	expect("update", call(rh.UpdateRole, http.MethodPut, body("Old"), map[string]string{"id": strconv.Itoa(old.ID)}), http.StatusBadRequest, "Unknown permissions")
	// a stored one, before boot has taken it out: counted like any key
	expect("grant a role with an old key", grant(), http.StatusForbidden, "ai.tool.prometheus_query")

	// after boot the role is empty, and a grant of it reaches no cluster
	if _, err := repo.RemoveRenamedToolPermissions(ctx); err != nil {
		t.Fatalf("remove: %v", err)
	}
	expect("grant the emptied role", grant(), http.StatusOK, "")
	set, err := repo.ListUserClusterGrantSet(ctx, "u1")
	if err != nil {
		t.Fatalf("grants: %v", err)
	}
	matrix := permissionMatrixOf(nil, set.Perms)
	if (auth.TokenPayload{Perms: matrix}).ReachesCluster("c1") {
		t.Fatalf("the emptied role opens c1: %v", matrix)
	}
}
