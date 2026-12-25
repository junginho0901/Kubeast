package repository_test

import (
	"context"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// Of the three alerting keys the seed lets Write change the rules alone and Read none, wildcards counted.
func TestPostgresAlertingKeysOfTheSystemRoles(t *testing.T) {
	pool := migratedDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	if err := repo.SeedSystemRoles(ctx); err != nil {
		t.Fatalf("seed: %v", err)
	}
	for _, c := range []struct {
		role, key string
		want      bool
	}{
		{"Write", "resource.alertrule.write", true},
		{"Write", "resource.alertreceiver.write", false},
		{"Write", "admin.alerting.manage", false},
		{"Read", "resource.alertrule.write", false},
		{"Read", "resource.alertreceiver.write", false},
		{"Read", "admin.alerting.manage", false},
		{"Admin", "resource.alertrule.write", true},
		{"Admin", "resource.alertreceiver.write", true},
		{"Admin", "admin.alerting.manage", true},
	} {
		role, err := repo.GetRoleByName(ctx, c.role)
		if err != nil || role == nil {
			t.Fatalf("role %s: %v, %v", c.role, role, err)
		}
		if has := auth.MatchAny(role.Permissions, c.key); has != c.want {
			t.Errorf("%s has %s = %v, want %v", c.role, c.key, has, c.want)
		}
	}
}
