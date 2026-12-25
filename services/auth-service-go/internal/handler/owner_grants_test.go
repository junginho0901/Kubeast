package handler

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A user that cannot be read is a 503 and nothing else in the body; more than 500 ids are refused.
func TestOwnerGrantsAnswersNoPart(t *testing.T) {
	pool, err := pgxpool.New(context.Background(), "postgres://u:p@127.0.0.1:1/none?sslmode=disable&connect_timeout=1")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	h := &AuthHandler{repo: repository.New(pool)}
	ask := func(ids int) *httptest.ResponseRecorder {
		body := `{"user_ids":[` + strings.TrimSuffix(strings.Repeat(`"u",`, ids), ",") + `]}`
		w := httptest.NewRecorder()
		h.OwnerGrants(w, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body)))
		return w
	}
	if w := ask(1); w.Code != http.StatusServiceUnavailable || w.Body.String() != "{\"detail\":\"owner grants unreadable\"}\n" {
		t.Errorf("unreadable: %d %q", w.Code, w.Body.String())
	}
	if w := ask(501); w.Code != http.StatusBadRequest {
		t.Errorf("501 ids: %d", w.Code)
	}
}

func TestOwnerGrantsOf(t *testing.T) {
	locked := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	users := map[string]*model.User{
		"writer":  {ID: "writer", RoleName: "Member"},
		"pending": {ID: "pending", RoleName: "Pending"},
		"asleep":  {ID: "asleep", RoleName: "Member", DormantLockedAt: &locked},
	}
	grants := auth.TokenGrants{Perms: auth.PermissionMatrix{"c1": {"resource.pod.read"}}, Namespaces: map[string][]string{"c1": {"a"}}}
	byID := func(_ context.Context, id string) (*model.User, error) { return users[id], nil }
	of := func(context.Context, *model.User) ([]string, auth.TokenGrants, error) { return nil, grants, nil }

	got, err := ownerGrantsOf(context.Background(), []string{"writer", "pending", "asleep", "gone", "writer"}, byID, of)
	if err != nil {
		t.Fatal(err)
	}
	access := ownerAccess{Perms: grants.Perms, Namespaces: grants.Namespaces}
	want := map[string]ownerGrants{
		"writer":  {Exists: true, Grants: access},
		"pending": {Exists: true, Pending: true, Grants: access},
		"asleep":  {Exists: true, DormantLocked: true, Grants: access},
		"gone":    {},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v; want %+v", got, want)
	}

	// Neither read failing answers in part.
	down := errors.New("database down")
	for name, run := range map[string]func() (map[string]ownerGrants, error){
		"user": func() (map[string]ownerGrants, error) {
			return ownerGrantsOf(context.Background(), []string{"writer"}, func(context.Context, string) (*model.User, error) { return nil, down }, of)
		},
		"grants": func() (map[string]ownerGrants, error) {
			return ownerGrantsOf(context.Background(), []string{"gone", "writer"}, byID,
				func(context.Context, *model.User) ([]string, auth.TokenGrants, error) {
					return nil, auth.TokenGrants{}, down
				})
		},
	} {
		if got, err := run(); !errors.Is(err, down) || got != nil {
			t.Errorf("%s read failing: %+v, %v", name, got, err)
		}
	}
}
