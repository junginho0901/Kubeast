package repository_test

import (
	"context"
	"reflect"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
)

// An installation that upgrades holds roles with the tools' old keys: boot takes them out, each time it finds them.
func TestPostgresBootRemovesRenamedToolKeys(t *testing.T) {
	pool := migratedDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	only := roleID(t, pool, "OnlyOld", "ai.tool.prometheus_query", "ai.tool.loki_patterns")
	mixed := roleID(t, pool, "Mixed", "ai.tool.loki_query", "ai.tool.*", "ai.tool.helm_execute", "ai.tool.metrics_query")
	boot := func(want map[string][]string) {
		t.Helper()
		if err := repo.SeedSystemRoles(ctx); err != nil {
			t.Fatalf("seed: %v", err)
		}
		got, err := repo.RemoveRenamedToolPermissions(ctx)
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("removed %v (%v), want %v", got, err, want)
		}
	}
	holds := func(id int, want ...string) {
		t.Helper()
		got, err := repo.GetPermissionsByRoleID(ctx, id)
		if err != nil || len(got) != len(want) || len(want) > 0 && !reflect.DeepEqual(got, want) {
			t.Fatalf("role %d holds %v (%v), want %v", id, got, err, want)
		}
	}

	boot(map[string][]string{"OnlyOld": {"ai.tool.loki_patterns", "ai.tool.prometheus_query"}, "Mixed": {"ai.tool.loki_query"}})
	holds(only)
	holds(mixed, "ai.tool.*", "ai.tool.helm_execute", "ai.tool.metrics_query")
	boot(map[string][]string{})

	// a Pod of the version before writes one again while both run
	exec(t, pool, `INSERT INTO role_permissions (role_id, permission) VALUES ($1, 'ai.tool.loki_labels')`, only)
	boot(map[string][]string{"OnlyOld": {"ai.tool.loki_labels"}})
	holds(only)
}
