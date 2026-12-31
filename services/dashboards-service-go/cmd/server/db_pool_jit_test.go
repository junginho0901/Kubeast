package main

import (
	"context"
	"os"
	"slices"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/pkg/dbsession"
	"github.com/junginho0901/kubeast/services/pkg/dbsession/dbsessiontest"
)

// queriesOfOneConnection is what a connection of newPoolConfig sends when it is made, before the ping.
func queriesOfOneConnection(t *testing.T, params string, limits dbsession.Limits, refuse bool) []string {
	t.Helper()
	t.Setenv("PGOPTIONS", "")
	srv := dbsessiontest.Start(t)
	if refuse {
		srv.Fail("set_config")
	}
	u := srv.URL()
	if params != "" {
		u += "&" + params
	}
	cfg, err := newPoolConfig(u, limits)
	if err != nil {
		t.Fatalf("newPoolConfig: %v", err)
	}
	cfg.MinConns = 0
	pool, err := pgxpool.NewWithConfig(context.Background(), cfg)
	if err != nil {
		t.Fatalf("pool: %v", err)
	}
	defer pool.Close()
	if err := pool.Ping(context.Background()); err != nil {
		t.Fatalf("ping: %v", err)
	}
	q := srv.Queries()
	return q[:len(q)-1]
}

func TestPoolTurnsJITOffAfterTheSessionLimits(t *testing.T) {
	limits := dbsession.Defaults.Statements()
	lockOnly := dbsession.Limits{LockTimeout: dbsession.Defaults.LockTimeout}
	for _, c := range []struct {
		name, params string
		limits       dbsession.Limits
		refuse       bool
		want         []string
	}{
		{"default", "", dbsession.Defaults, false, []string{limits, jitOffStatement}},
		{"one limit", "", lockOnly, false, []string{lockOnly.Statements(), jitOffStatement}},
		{"the server refuses it", "", dbsession.Defaults, true, []string{limits, jitOffStatement}},
		{"no session limits", "", dbsession.Limits{}, false, nil},
		{"jit in the URL", "jit=on", dbsession.Defaults, false, []string{limits}},
		{"jit in options", "options=-c%20JIT%3Don", dbsession.Defaults, false, []string{limits}},
		{"jit as a long option", "options=--jit%3Doff", dbsession.Defaults, false, []string{limits}},
		{"other options", "options=-c%20application_name%3Dx", dbsession.Defaults, false, []string{limits, jitOffStatement}},
	} {
		t.Run(c.name, func(t *testing.T) {
			if got := queriesOfOneConnection(t, c.params, c.limits, c.refuse); !slices.Equal(got, c.want) {
				t.Errorf("queries = %q, want %q", got, c.want)
			}
		})
	}
	cfg, err := newPoolConfig("postgres://kubeast:pw@db.example:5432/kubeast", dbsession.Defaults)
	if err != nil {
		t.Fatalf("newPoolConfig: %v", err)
	}
	if len(cfg.ConnConfig.RuntimeParams) != 0 {
		t.Errorf("RuntimeParams = %v, want none: a pooler refuses unknown startup parameters", cfg.ConnConfig.RuntimeParams)
	}
}

// Runs against PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset). It only reads the setting.
func TestPoolConnectionsRunWithoutJIT(t *testing.T) {
	raw := os.Getenv("DBMIGRATE_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("DBMIGRATE_TEST_DATABASE_URL not set: needs a PostgreSQL server")
	}
	t.Setenv("PGOPTIONS", "")
	ctx := context.Background()
	cfg, err := newPoolConfig(raw, dbsession.Defaults)
	if err != nil {
		t.Fatalf("newPoolConfig: %v", err)
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatalf("pool: %v", err)
	}
	defer pool.Close()
	// every connection of the pool, held at once
	for i := int32(0); i < cfg.MaxConns; i++ {
		conn, err := pool.Acquire(ctx)
		if err != nil {
			t.Fatalf("acquire: %v", err)
		}
		defer conn.Release()
		var jit, limit string
		if err := conn.QueryRow(ctx, "SELECT current_setting('jit'), current_setting('lock_timeout')").Scan(&jit, &limit); err != nil {
			t.Fatalf("read the settings: %v", err)
		}
		if jit != "off" || limit != "15s" {
			t.Errorf("connection %d: jit %q, lock_timeout %q, want off and 15s", i, jit, limit)
		}
	}
}
