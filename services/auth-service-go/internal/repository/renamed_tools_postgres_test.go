package repository_test

import (
	"context"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
)

// An installation that upgrades holds the built-ins with the tools' old keys: the seed at boot writes them again.
func TestPostgresSeedReplacesRenamedToolKeys(t *testing.T) {
	pool := migratedDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	if err := repo.SeedSystemRoles(ctx); err != nil {
		t.Fatalf("seed: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE role_permissions SET permission = 'ai.tool.prometheus_query'
		WHERE permission = 'ai.tool.metrics_query'`); err != nil {
		t.Fatalf("make the old state: %v", err)
	}
	if err := repo.SeedSystemRoles(ctx); err != nil {
		t.Fatalf("seed again: %v", err)
	}
	var old, now int
	if err := pool.QueryRow(ctx, `SELECT count(*) FILTER (WHERE permission = 'ai.tool.prometheus_query'),
		count(*) FILTER (WHERE permission = 'ai.tool.metrics_query')
		FROM role_permissions p JOIN roles r ON r.id = p.role_id WHERE r.name = 'Read'`).Scan(&old, &now); err != nil {
		t.Fatalf("read: %v", err)
	}
	if old != 0 || now != 1 {
		t.Fatalf("Read holds old=%d new=%d, want 0 and 1", old, now)
	}
}
