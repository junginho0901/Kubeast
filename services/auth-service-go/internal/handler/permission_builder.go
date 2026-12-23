package handler

import (
	"context"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// buildPermissionMatrix assembles the per-cluster permission matrix embedded in
// a user's JWT (00-COMMON §2-3, step 06):
//
//   - "*" entry — the user's GLOBAL permissions only: admin.* (and the "*"
//     superuser wildcard). Cluster-scoped perms (resource.*/menu.*/ai.tool.*)
//     from the global role are deliberately NOT placed here; on their own they
//     grant nothing.
//   - one entry per user_cluster_roles row, holding that role's full perms.
//
// deny-by-default: a cluster with no grant has no key, so HasForCluster denies
// it — there is no cluster fallback. A global admin ("*") reaches every cluster
// automatically, including ones registered later.
func (h *AuthHandler) buildPermissionMatrix(ctx context.Context, userID string, globalRolePerms []string) (auth.PermissionMatrix, error) {
	// every active grant with its role's permissions in one read, not one read for each grant
	perClusterPerms, err := h.repo.ListUserClusterPermissions(ctx, userID)
	if err != nil {
		return nil, err
	}
	return permissionMatrixOf(globalRolePerms, perClusterPerms), nil
}

// permissionMatrixOf is buildPermissionMatrix for the grants already read (perClusterPerms: cluster → its role's permissions).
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
