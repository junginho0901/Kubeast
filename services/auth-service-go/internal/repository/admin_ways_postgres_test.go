package repository_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
)

// While the built-in admin is off: the count reads the real rows, two admins demoting or deleting each other leave
// one, a role edit that takes the permission from the last one is rolled back, and ending the built-in admin's tokens
// keeps updated_at.
func TestPostgresTheLastUsableAdminStays(t *testing.T) {
	pool := migratedDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	if err := repo.SeedSystemRoles(ctx); err != nil {
		t.Fatalf("seed: %v", err)
	}
	seeded := func(name string) int {
		t.Helper()
		role, err := repo.GetRoleByName(ctx, name)
		if err != nil || role == nil {
			t.Fatalf("seeded role %s: %v", name, err)
		}
		return role.ID
	}
	admin, member := seeded("Admin"), seeded("Member")
	own, err := repo.CreateRole(ctx, "people", "", []string{"admin.users.update"})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	account := func(id, email string, role int) {
		t.Helper()
		if err := repo.CreateUser(ctx, &model.User{ID: id, Name: id, Email: email, RoleID: role, PasswordHash: "x", CreatedAt: now, UpdatedAt: now}); err != nil {
			t.Fatal(err)
		}
	}
	rule := &repository.AdminRule{BuiltinEmail: "admin", PasswordLogin: true, Grants: func(p []string) bool {
		for _, one := range p {
			if one == "*" || one == "admin.users.update" {
				return true
			}
		}
		return false
	}}
	usable := func() int {
		t.Helper()
		n, err := repo.UsableAdmins(ctx, *rule)
		if err != nil {
			t.Fatal(err)
		}
		return n.Full
	}
	// an admin who holds admin.users.update alone does not stand in for one who holds *
	account("c", "c@example.com", own.ID)
	account("builtin", "admin", admin)
	account("a", "a@example.com", admin)
	account("b", "b@example.com", admin)

	for round := 0; round < 10; round++ {
		if _, err := pool.Exec(ctx, `UPDATE auth_users SET role_id = $1 WHERE id IN ('a', 'b')`, admin); err != nil {
			t.Fatal(err)
		}
		var wg sync.WaitGroup
		errs := make([]error, 2)
		for i, id := range []string{"a", "b"} {
			wg.Add(1)
			go func() {
				defer wg.Done()
				errs[i] = repo.UpdateUserKeepingAdmin(ctx, rule, id, member, nil, nil)
			}()
		}
		wg.Wait()
		refused := 0
		for _, err := range errs {
			if errors.Is(err, repository.ErrLastAdmin) {
				refused++
			} else if err != nil {
				t.Fatal(err)
			}
		}
		if refused != 1 || usable() != 1 {
			t.Fatalf("round %d: %d refused, %d usable, want one of each", round, refused, usable())
		}
	}

	// a role of one's own that holds *, so that its permissions can be edited
	every, err := repo.CreateRole(ctx, "everything", "", []string{"*"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE auth_users SET role_id = $1 WHERE id = 'a'`, every.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE auth_users SET role_id = $1 WHERE id = 'b'`, member); err != nil {
		t.Fatal(err)
	}
	if err := repo.DeleteUserKeepingAdmin(ctx, rule, "a"); !errors.Is(err, repository.ErrLastAdmin) || usable() != 1 {
		t.Fatalf("delete of the last admin: %v", err)
	}
	if _, err := repo.UpdateRoleKeepingAdmin(ctx, rule, every.ID, "everything", "", []string{"admin.users.update"}, repository.RoleTokensOfAllHolders); !errors.Is(err, repository.ErrLastAdmin) || usable() != 1 {
		t.Fatalf("role edit: %v", err)
	}

	var before, after time.Time
	var version int
	if err := pool.QueryRow(ctx, `SELECT updated_at FROM auth_users WHERE id = 'builtin'`).Scan(&before); err != nil {
		t.Fatal(err)
	}
	if err := repo.EndTokensOfAccount(ctx, "admin"); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `SELECT updated_at, token_version FROM auth_users WHERE id = 'builtin'`).Scan(&after, &version); err != nil {
		t.Fatal(err)
	}
	if version != 1 || !after.Equal(before) {
		t.Fatalf("token_version %d, updated_at %v -> %v", version, before, after)
	}

	if _, err := pool.Exec(ctx, `UPDATE auth_users SET role_id = $1 WHERE id = 'c'`, member); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE auth_users SET role_id = $1 WHERE id = 'a'`, admin); err != nil {
		t.Fatal(err)
	}
	rule.PasswordLogin, rule.SSOIssuer = false, "https://id.example.com"
	if usable() != 0 {
		t.Fatal("no sign-in through the provider yet")
	}
	if err := repo.TouchSSOLogin(ctx, "a", "https://id.example.com", now); err != nil {
		t.Fatal(err)
	}
	if usable() != 1 {
		t.Fatal("a recorded sign-in through the provider is a way in")
	}
}
