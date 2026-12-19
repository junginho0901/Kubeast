package repository_test

import (
	"context"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
)

// ListUserClusterPermissions gives, in one read, what ListUserClusterRoles and a GetPermissionsByRoleID for each grant
// gave: the grants that have not ended, each with its role's permissions in the same order, a role with none as an empty
// list. The older reads are the oracle.
func TestPostgresListUserClusterPermissionsIsWhatTheReadsForEachGrantGave(t *testing.T) {
	pool := migratedDatabase(t)
	ctx := context.Background()
	repo := repository.New(pool)
	wide := roleID(t, pool, "u-wide", "resource.*.read", "menu.dashboard", "ai.tool.k8s_scale")
	empty := roleID(t, pool, "u-empty")
	other := roleID(t, pool, "u-other", "menu.workloads")
	exec(t, pool, `INSERT INTO clusters (id, display_name, mode) VALUES ('c1','1','external'),('c2','2','external'),('c3','3','external'),('c4','4','external')`)
	for _, id := range []string{"u1", "u2", "u3"} {
		exec(t, pool, `INSERT INTO auth_users (id, name, email, password_hash, role_id) VALUES ($1, $1, $2, 'x', $3)`, id, id+"@example.com", other)
	}
	exec(t, pool, `INSERT INTO user_cluster_roles (user_id, cluster_id, role_id) VALUES ('u1','c1',$1),('u1','c2',$2),('u1','c3',$3),('u2','c1',$3)`, wide, empty, other)
	// an ended grant and one that has not: only the second stands
	exec(t, pool, `INSERT INTO user_cluster_roles (user_id, cluster_id, role_id, expires_at) VALUES ('u1','c4',$1, NOW() - INTERVAL '1 hour'),('u3','c4',$1, NOW() + INTERVAL '1 hour')`, wide)

	for _, user := range []string{"u1", "u2", "u3", "nobody"} {
		got, err := repo.ListUserClusterPermissions(ctx, user)
		if err != nil {
			t.Fatal(err)
		}
		want := map[string][]string{}
		grants, err := repo.ListUserClusterRoles(ctx, user)
		if err != nil {
			t.Fatal(err)
		}
		for _, g := range grants {
			perms, err := repo.GetPermissionsByRoleID(ctx, g.RoleID)
			if err != nil {
				t.Fatal(err)
			}
			want[g.ClusterID] = perms
		}
		if len(got) != len(want) {
			t.Fatalf("%s: %v want %v", user, got, want)
		}
		for cluster, w := range want {
			g, ok := got[cluster]
			if !ok || g == nil || strings.Join(g, ",") != strings.Join(w, ",") {
				t.Fatalf("%s %s: %v want %v", user, cluster, g, w)
			}
		}
	}
}
