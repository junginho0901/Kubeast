package registercode

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
)

// Runs PG against PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (as services/pkg/dbmigrate; skipped when unset): a
// throwaway database, migrated with the real migrations.
const testDatabaseURLEnv = "DBMIGRATE_TEST_DATABASE_URL"

func freshMigratedDatabase(t *testing.T) *pgxpool.Pool {
	t.Helper()
	raw := os.Getenv(testDatabaseURLEnv)
	if raw == "" {
		t.Skipf("%s not set: needs a PostgreSQL server", testDatabaseURLEnv)
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	name := fmt.Sprintf("registercode_test_%d", time.Now().UnixNano())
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
	return pool
}

// The states move as Memory moves them, one conditional statement each: a code takes one kubeconfig at a time, is
// claimed by one registration, ends registered or failed, and from failed takes a kubeconfig again.
func TestPostgresTheStatesMoveByOneConditionalStatementEach(t *testing.T) {
	pool := freshMigratedDatabase(t)
	s := PG{DB: pool}
	ctx := context.Background()
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	code, hash, err := New()
	if err != nil {
		t.Fatal(err)
	}
	row := Row{ID: "c1", DisplayName: "prod", CreatedByID: "u1", CreatedBy: "u1@example.com", CreatedAt: now, ExpiresAt: now.Add(15 * time.Minute)}
	if err := s.Create(ctx, row, hash); err != nil {
		t.Fatal(err)
	}
	if err := s.Create(ctx, Row{ID: "c2", DisplayName: "x", CreatedByID: "u1", CreatedAt: now, ExpiresAt: now}, hash); err == nil {
		t.Fatal("a second row with the same hash is kept")
	}
	got, err := s.ByHash(ctx, Hash(code))
	if err != nil || got.ID != "c1" || got.State != StateWaiting {
		t.Fatalf("ByHash: %+v, %v", got, err)
	}
	if _, err := s.ByHash(ctx, Hash("kbr_nobody")); !errors.Is(err, ErrNotFound) {
		t.Fatalf("an unknown hash: %v", err)
	}
	if ok, _ := s.Claim(ctx, "c1", now); ok {
		t.Fatal("a code with no kubeconfig is claimed")
	}
	if ok, err := s.Receive(ctx, "c1", SecretName("c1"), "203.0.113.5:6443", now); !ok || err != nil {
		t.Fatalf("Receive: %v %v", ok, err)
	}
	if ok, _ := s.Receive(ctx, "c1", SecretName("c1"), "x", now); ok {
		t.Fatal("a second Receive took it")
	}
	if ok, _ := s.Claim(ctx, "c1", now.Add(16*time.Minute)); ok {
		t.Fatal("an expired code is claimed")
	}
	if ok, _ := s.Claim(ctx, "c1", now); !ok {
		t.Fatal("Claim")
	}
	if ok, _ := s.Claim(ctx, "c1", now); ok {
		t.Fatal("a second Claim took it: two registrations would run")
	}
	if err := s.Failed(ctx, "c1", "Connection test failed", true); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.ByID(ctx, "c1"); got.State != StateFailed || got.Failure != "Connection test failed" || got.SecretName != "" {
		t.Fatalf("after Failed: %+v", got)
	}
	if ok, _ := s.Receive(ctx, "c1", SecretName("c1"), "203.0.113.5:6443", now); !ok {
		t.Fatal("a failed code takes a kubeconfig again")
	}
	s.Claim(ctx, "c1", now)
	if err := s.Registered(ctx, "c1", "prod", "kind: Role\n", false); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.ByID(ctx, "c1"); got.State != StateRegistered || got.ClusterID != "prod" || got.ReadProxyYAML != "kind: Role\n" || got.Failure != "" || got.SecretName == "" {
		t.Fatalf("after Registered: %+v", got)
	}
	if ok, _ := s.Receive(ctx, "c1", SecretName("c1"), "x", now); ok {
		t.Fatal("a used code takes a kubeconfig")
	}
	if n, _ := s.CountActive(ctx, "u1", now); n != 0 {
		t.Fatalf("a registered code counts as waiting: %d", n)
	}
}

// A code takes MaxReceives kubeconfigs and no more, counted by the statement that moves it, and a receive that is undone
// is not counted.
func TestPostgresReceiveStopsAtTheCap(t *testing.T) {
	pool := freshMigratedDatabase(t)
	s := PG{DB: pool}
	ctx := context.Background()
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	_, hash, _ := New()
	if err := s.Create(ctx, Row{ID: "cap", DisplayName: "cap", CreatedByID: "u1", CreatedAt: now, ExpiresAt: now.Add(15 * time.Minute)}, hash); err != nil {
		t.Fatal(err)
	}
	if ok, _ := s.Receive(ctx, "cap", SecretName("cap"), "h", now); !ok {
		t.Fatal("first Receive")
	}
	if ok, _ := s.Unreceive(ctx, "cap", SecretName("cap")); !ok {
		t.Fatal("Unreceive")
	}
	if got, _ := s.ByID(ctx, "cap"); got.Receives != 0 {
		t.Fatalf("an undone receive is counted: %d", got.Receives)
	}
	for i := 0; i < MaxReceives; i++ {
		if ok, err := s.Receive(ctx, "cap", SecretName("cap"), "h", now); !ok || err != nil {
			t.Fatalf("Receive %d: %v %v", i+1, ok, err)
		}
		if ok, _ := s.Claim(ctx, "cap", now); !ok {
			t.Fatalf("Claim %d", i+1)
		}
		if err := s.Failed(ctx, "cap", "Connection test failed", true); err != nil {
			t.Fatal(err)
		}
	}
	if ok, _ := s.Receive(ctx, "cap", SecretName("cap"), "h", now); ok {
		t.Fatal("a code past its cap took a kubeconfig")
	}
	if got, _ := s.ByID(ctx, "cap"); got.Receives != MaxReceives || got.State != StateFailed {
		t.Fatalf("row: %+v", got)
	}
}

// The sweep deletes the secret of an expired code once, keeps a live code's, and drops a row a day after it expired.
func TestPostgresSweepDeletesExpiredSecretsAndOldRows(t *testing.T) {
	pool := freshMigratedDatabase(t)
	s := PG{DB: pool}
	ctx := context.Background()
	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	for i, expires := range []time.Time{now.Add(-time.Minute), now.Add(10 * time.Minute), now.Add(-2 * Keep)} {
		id := fmt.Sprintf("c%d", i)
		_, hash, _ := New()
		if err := s.Create(ctx, Row{ID: id, DisplayName: id, CreatedByID: "u1", CreatedAt: now.Add(-3 * Keep), ExpiresAt: expires}, hash); err != nil {
			t.Fatal(err)
		}
		if ok, err := s.Receive(ctx, id, SecretName(id), "h", now.Add(-4*Keep)); !ok || err != nil {
			t.Fatalf("Receive %s: %v %v", id, ok, err)
		}
	}
	var deleted []string
	secrets, rows, err := s.Sweep(ctx, now, func(_ context.Context, name string) error { deleted = append(deleted, name); return nil })
	if err != nil || secrets != 2 || rows != 1 || fmt.Sprint(deleted) != fmt.Sprint([]string{SecretName("c0"), SecretName("c2")}) {
		t.Fatalf("sweep: %d secrets, %d rows, %v, deleted %v", secrets, rows, err, deleted)
	}
	if _, err := s.ByID(ctx, "c1"); err != nil {
		t.Fatalf("the live code is gone: %v", err)
	}
	if got, _ := s.ByID(ctx, "c0"); got.SecretName != "" {
		t.Fatalf("the expired code still names its secret: %+v", got)
	}
	// a secret that cannot be deleted stays named, so the next sweep tries again
	_, hash, _ := New()
	_ = s.Create(ctx, Row{ID: "c9", DisplayName: "c9", CreatedByID: "u1", CreatedAt: now, ExpiresAt: now.Add(-time.Second)}, hash)
	_, _ = s.Receive(ctx, "c9", SecretName("c9"), "h", now.Add(-time.Hour))
	if _, _, err := s.Sweep(ctx, now, func(context.Context, string) error { return errors.New("refused") }); err == nil {
		t.Fatal("a failed delete is not reported")
	}
	if got, _ := s.ByID(ctx, "c9"); got.SecretName == "" {
		t.Fatal("the row forgot a secret that was not deleted")
	}
}
