package main

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A person's grants (permission matrix, cluster roles, namespace limits) are one statement on user_cluster_roles at one
// instant: read apart, a temporary grant that ended between the reads kept its permissions and lost its namespace limit.
// A return to separate reads sends two or three statements, which this counts.
func TestAPersonsGrantsAreOneReadOfUserClusterRoles(t *testing.T) {
	for _, c := range []struct{ name, method, path string }{
		{"/me", http.MethodGet, "/me"},
		{"refresh", http.MethodPost, "/refresh"},
	} {
		t.Run(c.name, func(t *testing.T) {
			api := newAuthAPI(t, pendingRequest{owner: "requester"})
			api.db.forget()
			if w := api.call(api.sessionToken(), c.method, c.path, ""); w.Code != http.StatusOK {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
			if n := api.db.count("user_cluster_roles"); n != 1 {
				t.Errorf("%s read user_cluster_roles %d times, want one statement", c.name, n)
			}
		})
	}
	t.Run("the grants of a marked token's lookup", func(t *testing.T) {
		api := newAuthAPI(t, pendingRequest{owner: "requester"})
		h := handler.NewAuthHandler(repository.New(api.pool), api.mgr, config.Config{}, api.store)
		api.db.forget()
		if _, err := h.SignInGrants(context.Background(), "owner"); err != nil {
			t.Fatal(err)
		}
		if n := api.db.count("user_cluster_roles"); n != 1 {
			t.Errorf("SignInGrants read user_cluster_roles %d times, want one statement", n)
		}
	})
}

// The token-version route reads the version and a marked token's grants within one TokenVersionReadTimeout: with the
// version read taking 700 ms of 1 s and the grants read not ending, it answers 503 at the limit (about 1 s), not 700 ms
// plus a limit of its own for the grants (1.7 s).
func TestTokenVersionRouteGivesTheVersionAndTheGrantsOneLimit(t *testing.T) {
	was := security.TokenVersionReadTimeout
	security.TokenVersionReadTimeout = time.Second
	t.Cleanup(func() { security.TokenVersionReadTimeout = was })

	api := newAuthAPI(t, pendingRequest{owner: "requester"})
	// a person with so many grants that the token holds none of them (the claim gl)
	matrix := auth.PermissionMatrix{}
	roles := map[string]string{}
	for i := 0; i < 80; i++ {
		id := strings.Repeat("c", 30) + string(rune('a'+i%26)) + string(rune('a'+i/26))
		matrix[id] = []string{"resource.pod.read", "resource.deployment.read", "resource.service.read", "menu.dashboard", "menu.workloads"}
		roles[id] = "Read"
	}
	tok, err := api.mgr.CreateToken("owner", "owner@example.com", "Member", matrix, roles, nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	claims, err := api.mgr.ValidateToken(tok)
	if err != nil || !auth.GrantsByLookup(claims) {
		t.Fatalf("the token is not marked (%v)", err)
	}
	// the route's version read takes 700 ms and its grants read does not end
	api.db.delayOn("SELECT token_version, ARRAY(", 700*time.Millisecond)
	api.db.delayOn("ucr.namespaces, rp.permission", 5*time.Second)
	started := time.Now()
	w := api.call(tok, http.MethodGet, "/internal/token-version/owner", "")
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("%d %s, want 503", w.Code, w.Body.String())
	}
	if took := time.Since(started); took > 1500*time.Millisecond {
		t.Errorf("answered after %v, want at the %v limit and not after the grants read", took, security.TokenVersionReadTimeout)
	}
}
