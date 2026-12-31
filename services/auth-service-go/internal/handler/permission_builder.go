package handler

import (
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// permissionMatrixOf assembles the per-cluster permission matrix embedded in a
// user's JWT (00-COMMON §2-3, step 06) from the account role's permissions and
// the grants already read (perClusterPerms: cluster → what its grant gives):
//
//   - "*" entry — the user's GLOBAL permissions only: admin.* (and the "*"
//     superuser wildcard). Cluster-scoped perms (resource.*/menu.*/ai.tool.*)
//     from the global role are deliberately NOT placed here; on their own they
//     grant nothing.
//   - one entry per user_cluster_roles row.
//
// deny-by-default: a cluster with no grant has no key, so HasForCluster denies
// it — there is no cluster fallback. A global admin ("*") reaches every cluster
// automatically, including ones registered later.
func permissionMatrixOf(globalRolePerms []string, perClusterPerms map[string][]string) auth.PermissionMatrix {
	matrix := auth.PermissionMatrix{}
	if global := globalPermissions(globalRolePerms); len(global) > 0 {
		matrix["*"] = global
	}
	for cluster, perms := range perClusterPerms {
		matrix[cluster] = perms
	}
	return matrix
}

// globalPermissions keeps what the token's "*" entry would hold.
func globalPermissions(perms []string) []string {
	var global []string
	for _, p := range perms {
		if isGlobalPermission(p) {
			global = append(global, p)
		}
	}
	return global
}

// isGlobalPermission: "*" and admin.* are global — the token's "*" entry holds
// them and auth.TokenPayload.HasPermission reads them from there alone.
func isGlobalPermission(p string) bool {
	return p == "*" || strings.HasPrefix(p, "admin.")
}
