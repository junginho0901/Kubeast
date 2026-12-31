package repository_test

import (
	"context"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
)

// permissionsGrantByGrant is every active grant's role permissions, read one grant at a time: the oracle of the one read.
func permissionsGrantByGrant(t *testing.T, repo *repository.Repository, user string) map[string][]string {
	t.Helper()
	ctx := context.Background()
	grants, err := repo.ListUserClusterRoles(ctx, user)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string][]string{}
	for _, g := range grants {
		perms, err := repo.GetPermissionsByRoleID(ctx, g.RoleID)
		if err != nil {
			t.Fatal(err)
		}
		out[g.ClusterID] = perms
	}
	return out
}

// ListUserClusterGrantSet gives, from one statement, what each grant's role permissions, ListUserClusterRoleNames and
// ListUserClusterNamespaces give one by one, and the three parts name the same clusters: a scoped grant that has ended
// is in none of them, so no read can hold its permissions without its namespaces (the three read apart could, when it
// ended between them). The older reads are the oracle.
func TestPostgresListUserClusterGrantSetIsWhatTheSeparateReadsGave(t *testing.T) {
	pool := migratedDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	wide := roleID(t, pool, "g-wide", "resource.*.write", "menu.dashboard")
	empty := roleID(t, pool, "g-empty")
	exec(t, pool, `INSERT INTO clusters (id, display_name, mode) VALUES ('c1','1','external'),('c2','2','external'),('c3','3','external')`)
	for _, id := range []string{"u1", "u2"} {
		exec(t, pool, `INSERT INTO auth_users (id, name, email, password_hash, role_id) VALUES ($1, $1, $2, 'x', $3)`, id, id+"@example.com", empty)
	}
	exec(t, pool, `INSERT INTO user_cluster_roles (user_id, cluster_id, role_id, namespaces) VALUES ('u1','c1',$1,ARRAY['web','api']),('u1','c2',$1,NULL),('u1','c3',$2,NULL)`, wide, empty)
	// a scoped grant that has ended: nothing of it stands, not its permissions either
	exec(t, pool, `INSERT INTO user_cluster_roles (user_id, cluster_id, role_id, namespaces, expires_at) VALUES ('u2','c1',$1,ARRAY['web'], NOW() - INTERVAL '1 minute'),('u2','c2',$1,ARRAY['web'], NOW() + INTERVAL '1 hour')`, wide)

	for _, user := range []string{"u1", "u2", "nobody"} {
		got, err := repo.ListUserClusterGrantSet(ctx, user)
		if err != nil {
			t.Fatal(err)
		}
		perms := permissionsGrantByGrant(t, repo, user)
		roles, err := repo.ListUserClusterRoleNames(ctx, user)
		if err != nil {
			t.Fatal(err)
		}
		namespaces, err := repo.ListUserClusterNamespaces(ctx, user)
		if err != nil {
			t.Fatal(err)
		}
		if len(got.Perms) != len(perms) || len(got.Roles) != len(roles) || len(got.Namespaces) != len(namespaces) {
			t.Fatalf("%s: %+v want perms %v roles %v namespaces %v", user, got, perms, roles, namespaces)
		}
		for c, w := range perms {
			if g, ok := got.Perms[c]; !ok || g == nil || strings.Join(g, ",") != strings.Join(w, ",") {
				t.Fatalf("%s %s perms: %v want %v", user, c, g, w)
			}
		}
		for c, w := range roles {
			if got.Roles[c] != w {
				t.Fatalf("%s %s role: %q want %q", user, c, got.Roles[c], w)
			}
		}
		for c, w := range namespaces {
			if strings.Join(got.Namespaces[c], ",") != strings.Join(w, ",") {
				t.Fatalf("%s %s namespaces: %v want %v", user, c, got.Namespaces[c], w)
			}
		}
		for c := range got.Namespaces {
			if _, ok := got.Perms[c]; !ok {
				t.Fatalf("%s: namespaces of %s with no permissions: %+v", user, c, got)
			}
		}
	}
	if got, _ := repo.ListUserClusterGrantSet(ctx, "u2"); len(got.Perms) != 1 || got.Namespaces["c2"] == nil || got.Perms["c1"] != nil {
		t.Fatalf("u2: only the grant that stands is in the set: %+v", got)
	}
}
