package main

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
)

type fakeAdminStore struct {
	ended   []string
	endErr  error
	usable  int
	partial int // admins who can get in without holding *
	source  string
}

func (f *fakeAdminStore) EndTokensOfAccount(_ context.Context, email string) error {
	f.ended = append(f.ended, email)
	return f.endErr
}

func (f *fakeAdminStore) UsableAdmins(context.Context, repository.AdminRule) (repository.AdminCount, error) {
	return repository.AdminCount{Usable: f.usable + f.partial, Full: f.usable, NoWayIn: 2}, nil
}

func (f *fakeAdminStore) GetUserByEmail(context.Context, string) (*model.User, error) {
	return &model.User{AuthSource: f.source}, nil
}

func watchOver(store *fakeAdminStore) (*adminOffWatch, *bytes.Buffer) {
	out := &bytes.Buffer{}
	return &adminOffWatch{store: store, rule: repository.AdminRule{BuiltinEmail: "admin"}, log: slog.New(slog.NewTextHandler(out, nil))}, out
}

const noAdminLine = "no other admin holding every permission (*) can sign in"

// Turned off, the account's tokens end at the start and at every check, and the warning of no usable admin comes at
// the start and once when the count falls to none.
func TestTheTurnedOffAdminWatch(t *testing.T) {
	store := &fakeAdminStore{usable: 1}
	watch, out := watchOver(store)
	if err := watch.start(context.Background()); err != nil {
		t.Fatal(err)
	}
	watch.check(context.Background())
	if len(store.ended) != 2 || store.ended[0] != "admin" {
		t.Fatalf("tokens ended %v, want the admin's at the start and at the check", store.ended)
	}
	if strings.Contains(out.String(), noAdminLine) || !strings.Contains(out.String(), "usable_admins=1") {
		t.Fatalf("log: %s", out.String())
	}
	store.usable = 0
	watch.check(context.Background())
	watch.check(context.Background())
	if n := strings.Count(out.String(), noAdminLine); n != 1 || !strings.Contains(out.String(), "admin.enabled=true") {
		t.Fatalf("%d warnings, want one naming the way back: %s", n, out.String())
	}
}

func TestTheTurnedOffAdminWatchAtTheStart(t *testing.T) {
	store := &fakeAdminStore{source: "oidc", partial: 1}
	watch, out := watchOver(store)
	watch.passwordOff = true
	if err := watch.start(context.Background()); err != nil {
		t.Fatalf("no usable admin must not stop the start: %v", err)
	}
	if !strings.Contains(out.String(), noAdminLine) || !strings.Contains(out.String(), "admins_without_a_way_in=2") || !strings.Contains(out.String(), "real person") ||
		!strings.Contains(out.String(), "auth.passwordLogin=admin-only") {
		t.Fatalf("log: %s", out.String())
	}
	broken, _ := watchOver(&fakeAdminStore{endErr: errors.New("down")})
	if err := broken.start(context.Background()); err == nil {
		t.Fatal("tokens that could not be ended must be said")
	}
}
