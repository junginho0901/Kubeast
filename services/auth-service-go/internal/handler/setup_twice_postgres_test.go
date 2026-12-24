package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
)

// Runs against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): of two first setups at once,
// the one whose row comes second is answered 409.
func TestPostSetup_TheSecondOfTwoAtOnceIsAConflict(t *testing.T) {
	raw := os.Getenv("DBMIGRATE_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("DBMIGRATE_TEST_DATABASE_URL not set: needs a PostgreSQL server")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	name := fmt.Sprintf("auth_setup_twice_test_%d", time.Now().UnixNano())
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
	cfg := config.Config{K8sServiceURL: acceptingProbe(t, "https://10.0.0.1:6443")}
	h := NewSetupHandler(cfg, cluster.NewPostgresRegistry(pool, secrets), secrets, &memAuditStore{})

	// The other setup: its row is in, not yet committed.
	other, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Rollback(ctx)
	if _, err := other.Exec(ctx, `INSERT INTO clusters (id, display_name, mode) VALUES ($1, $1, 'external')`,
		cluster.Slugify(setupClusterDisplayName)); err != nil {
		t.Fatalf("other setup: %v", err)
	}
	body, _ := json.Marshal(map[string]string{"mode": "external", "kubeconfig": plainKubeconfig})
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		h.PostSetup(w, clusterAdmin(httptest.NewRequest(http.MethodPost, "/auth/setup", bytes.NewReader(body))))
	}()
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		var waiting int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity
			WHERE datname = current_database() AND wait_event_type = 'Lock'`).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
		if waiting > 0 || time.Now().After(deadline) {
			break
		}
	}
	if err := other.Commit(ctx); err != nil {
		t.Fatalf("commit the other setup: %v", err)
	}
	<-done
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), cluster.ErrAlreadyExists.Error()) {
		t.Errorf("answer %d %s, want 409 naming %v", w.Code, w.Body.String(), cluster.ErrAlreadyExists)
	}
}
