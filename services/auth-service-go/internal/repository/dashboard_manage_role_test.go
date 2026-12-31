package repository_test

import (
	"context"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The key that changes others' view-only dashboards is the seeded Admin's alone: Write writes dashboards without it.
func TestPostgresDashboardManageIsTheAdminsAlone(t *testing.T) {
	pool := migratedDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	if err := repo.SeedSystemRoles(ctx); err != nil {
		t.Fatalf("seed: %v", err)
	}
	for name, want := range map[string]bool{"Read": false, "Write": false, "Admin": true} {
		role, err := repo.GetRoleByName(ctx, name)
		if err != nil || role == nil {
			t.Fatalf("role %s: %v, %v", name, role, err)
		}
		if has := auth.MatchAny(role.Permissions, "resource.dashboard.manage"); has != want {
			t.Errorf("%s has resource.dashboard.manage = %v, want %v", name, has, want)
		}
	}
}
