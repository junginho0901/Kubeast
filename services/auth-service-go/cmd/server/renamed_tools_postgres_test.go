package main

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
)

// Runs against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): a start of the server takes
// the renamed tools' old keys out of the roles that hold them.
func TestStartRemovesRenamedToolKeys(t *testing.T) {
	raw := os.Getenv("DBMIGRATE_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("DBMIGRATE_TEST_DATABASE_URL not set: needs a PostgreSQL server")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	name := fmt.Sprintf("auth_start_renamed_test_%d", time.Now().UnixNano())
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
	role, err := repository.New(pool).CreateRole(ctx, "Old", "", []string{"ai.tool.loki_query"})
	if err != nil {
		t.Fatalf("role: %v", err)
	}

	dir, _ := signingKeyDir(t, 2048)
	lines, _ := startServer(t, "removed renamed tool permissions", "DEBUG=true", "PORT=0", "KEY_DIR="+dir, "DATABASE_URL="+u.String())
	log := strings.Join(lines, "\n")
	if !strings.Contains(log, `"roles":{"Old":["ai.tool.loki_query"]}`) {
		t.Fatalf("the start did not say what it removed:\n%s", log)
	}
	got, err := repository.New(pool).GetPermissionsByRoleID(ctx, role.ID)
	if err != nil || len(got) != 0 {
		t.Fatalf("the role holds %v (%v), want none", got, err)
	}
}
