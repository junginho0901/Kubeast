package handler

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
)

// Runs against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): a grant that points at no
// row says which one is missing (a cluster that is not registered 404, a user or role deleted meanwhile as when it was
// missing from the start), not 500, and leaves its failure row.
func TestSetUserClusterRole_AnUnregisteredClusterIsNotFound(t *testing.T) {
	raw := os.Getenv("DBMIGRATE_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("DBMIGRATE_TEST_DATABASE_URL not set: needs a PostgreSQL server")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	name := fmt.Sprintf("auth_grant_unknown_test_%d", time.Now().UnixNano())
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
	read, err := repo.GetRoleByName(ctx, "Read")
	if err != nil || read == nil {
		t.Fatalf("role Read: %v", err)
	}
	if err := repo.CreateUser(ctx, &model.User{ID: "u1", Name: "u1", Email: "u1@example.com", RoleID: read.ID, PasswordHash: "x", CreatedAt: time.Now(), UpdatedAt: time.Now()}); err != nil {
		t.Fatalf("user: %v", err)
	}

	exec := func(sql string) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	exec(`INSERT INTO clusters (id, display_name, mode) VALUES ('c1', 'c1', 'external')`)
	exec(`INSERT INTO roles (name) VALUES ('Passing')`)
	// The trigger stands for another request that deletes the row between the handler's read and its write.
	during := func(statement string) {
		exec(`CREATE OR REPLACE FUNCTION gone_meanwhile() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ` + statement + `; RETURN NEW; END $$`)
		exec(`DROP TRIGGER IF EXISTS gone_meanwhile ON user_cluster_roles`)
		exec(`CREATE TRIGGER gone_meanwhile BEFORE INSERT ON user_cluster_roles FOR EACH ROW EXECUTE FUNCTION gone_meanwhile()`)
	}

	grant := func(cluster, role string, status int, says string) {
		t.Helper()
		rows := &memAuditStore{}
		ah := &AuthHandler{repo: repo, auditStore: rows, teams: repo}
		r := httptest.NewRequest(http.MethodPut, "/api/v1/auth/admin/users/u1/cluster-roles/"+cluster, strings.NewReader(`{"role":"`+role+`"}`))
		rc := chi.NewRouteContext()
		rc.URLParams.Add("user_id", "u1")
		rc.URLParams.Add("cluster_id", cluster)
		r = r.WithContext(auth.WithPayload(context.WithValue(r.Context(), chi.RouteCtxKey, rc),
			auth.TokenPayload{UserID: "a1", Email: "a1@example.com", Perms: auth.PermissionMatrix{"*": {"*"}}}))
		w := httptest.NewRecorder()
		ah.SetUserClusterRole(w, r)
		if w.Code != status || !strings.Contains(w.Body.String(), says) {
			t.Errorf("%s: %d %s, want %d %q", says, w.Code, w.Body.String(), status, says)
		}
		if len(rows.written) != 1 || rows.written[0].Result != audit.ResultFailure {
			t.Errorf("%s: audit rows %+v", says, rows.written)
		}
	}
	grant("gone", "Read", http.StatusNotFound, "Unknown cluster: gone")
	during(`DELETE FROM roles WHERE name = 'Passing'`)
	grant("c1", "Passing", http.StatusBadRequest, "Unknown role: Passing")
	during(`DELETE FROM auth_users WHERE id = NEW.user_id`)
	grant("c1", "Read", http.StatusNotFound, "User not found")
}
