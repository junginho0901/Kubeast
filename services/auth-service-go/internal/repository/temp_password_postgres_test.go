package repository_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
)

// A temporary password is one whose mark is of the hash the account holds: a write that knows nothing of the two
// columns (an older release after a rollback) ends it, a rehash keeps it, a replacement happens once, and while the
// built-in admin is off a reset leaves one usable admin.
func TestPostgresTemporaryPassword(t *testing.T) {
	pool := migratedDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	if err := repo.SeedSystemRoles(ctx); err != nil {
		t.Fatalf("seed: %v", err)
	}
	role, err := repo.GetRoleByName(ctx, "Admin")
	if err != nil || role == nil {
		t.Fatalf("seeded role Admin: %v", err)
	}
	admin := role.ID
	now := time.Now().UTC()
	for _, id := range []string{"a", "b"} {
		if err := repo.CreateUser(ctx, &model.User{ID: id, Name: id, Email: id + "@example.com", RoleID: admin, PasswordHash: "first", CreatedAt: now, UpdatedAt: now}); err != nil {
			t.Fatal(err)
		}
	}
	read := func(id string) *model.User {
		t.Helper()
		u, err := repo.GetUserByID(ctx, id)
		if err != nil || u == nil {
			t.Fatalf("%s: %v", id, err)
		}
		return u
	}
	if read("a").TemporaryPassword() {
		t.Fatal("an account made without the mark is temporary")
	}
	if err := repo.SetTemporaryPassword(ctx, nil, "a", "temp"); err != nil {
		t.Fatal(err)
	}
	if ok, err := repo.RehashPassword(ctx, "a", "temp", "temp-again"); err != nil || !ok || !read("a").TemporaryPassword() {
		t.Fatalf("after a rehash: %v %v", ok, err)
	}
	version := read("a").TokenVersion
	if _, ok, err := repo.ReplaceTemporaryPassword(ctx, "a", "temp", "own", version); err != nil || ok {
		t.Fatalf("replaced over another hash: %v %v", ok, err)
	}
	if _, ok, err := repo.ReplaceTemporaryPassword(ctx, "a", "temp-again", "own", version-1); err != nil || ok {
		t.Fatalf("replaced an account that changed since it was read: %v %v", ok, err)
	}
	wrote, ok, err := repo.ReplaceTemporaryPassword(ctx, "a", "temp-again", "own", version)
	if err != nil || !ok || wrote != version+1 || read("a").TemporaryPassword() {
		t.Fatalf("replace: %v %v", ok, err)
	}
	if _, ok, err := repo.ReplaceTemporaryPassword(ctx, "a", "own", "other", wrote); err != nil || ok {
		t.Fatalf("replaced a password that is not temporary: %v %v", ok, err)
	}

	if err := repo.UpdateUserPassword(ctx, "a", "made-by-reset-admin", true); err != nil || !read("a").TemporaryPassword() {
		t.Fatalf("a password set as temporary: %v", err)
	}
	// an older release writes the hash alone
	if err := repo.SetTemporaryPassword(ctx, nil, "a", "temp"); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE auth_users SET password_hash = 'written-by-the-old-release' WHERE id = 'a'`); err != nil {
		t.Fatal(err)
	}
	if read("a").TemporaryPassword() {
		t.Fatal("a password written by an older release is temporary")
	}

	rule := &repository.AdminRule{BuiltinEmail: "admin", PasswordLogin: true, Grants: func([]string) bool { return true }}
	if err := repo.SetTemporaryPassword(ctx, rule, "a", "temp-a"); err != nil {
		t.Fatalf("one other admin stays: %v", err)
	}
	if err := repo.SetTemporaryPassword(ctx, rule, "b", "temp-b"); !errors.Is(err, repository.ErrLastAdmin) {
		t.Fatalf("the last usable admin was reset: %v", err)
	}
	if read("b").PasswordHash != "first" {
		t.Fatal("a refused reset wrote")
	}
}
