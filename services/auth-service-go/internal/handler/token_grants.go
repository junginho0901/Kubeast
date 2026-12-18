package handler

import (
	"context"
	"errors"
	"fmt"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// errGrantsUserGone: the user a grants read was asked for does not exist.
var errGrantsUserGone = errors.New("user not found")

// SignInGrants is what a sign-in token of userID holds, or, for a token marked auth.GrantsByLookupClaim, what the
// services take from the token-version lookup and auth-service's own middleware from here: the person's permissions
// as login reads them (the account role's global keys and each cluster grant's role), the cluster roles and the
// namespaces of scoped grants. It is the one place those are read for a token whose claims do not hold them.
func (h *AuthHandler) SignInGrants(ctx context.Context, userID string) (auth.TokenGrants, error) {
	user, err := h.repo.GetUserByID(ctx, userID)
	if err != nil {
		return auth.TokenGrants{}, err
	}
	if user == nil {
		return auth.TokenGrants{}, errGrantsUserGone
	}
	permissions, err := h.repo.GetPermissionsByRoleID(ctx, user.RoleID)
	if err != nil {
		return auth.TokenGrants{}, err
	}
	matrix, err := h.buildPermissionMatrix(ctx, user.ID, permissions)
	if err != nil {
		return auth.TokenGrants{}, err
	}
	roles, err := h.repo.ListUserClusterRoleNames(ctx, user.ID)
	if err != nil {
		return auth.TokenGrants{}, err
	}
	namespaces, err := h.repo.ListUserClusterNamespaces(ctx, user.ID)
	if err != nil {
		return auth.TokenGrants{}, err
	}
	if matrix == nil {
		matrix = auth.PermissionMatrix{}
	}
	return auth.TokenGrants{Perms: matrix, Roles: roles, Namespaces: namespaces}, nil
}

// keyTokenGrants is what a token made for an API key or an OAuth grant holds: the person's permissions as they are now,
// cut to the clusters (clusterIDs) and the role ceiling ceilingName gives (narrowForAPIKey), the cluster roles under that
// ceiling, and the namespaces of the person's scoped grants on the clusters left. Exchanging an API key and minting an
// OAuth access token both read them here, and nothing else does: a token of either kind keeps its grants in its claims
// and is never served by the token-version lookup (the lookup gives grants to a sign-in token only). what names the
// caller in an error ("api key", "oauth grant").
func (h *AuthHandler) keyTokenGrants(ctx context.Context, user *model.User, clusterIDs []string, ceilingName, what string) (auth.PermissionMatrix, map[string]string, map[string][]string, error) {
	permissions, err := h.repo.GetPermissionsByRoleID(ctx, user.RoleID)
	if err != nil {
		return nil, nil, nil, err
	}
	matrix, err := h.buildPermissionMatrix(ctx, user.ID, permissions)
	if err != nil {
		return nil, nil, nil, err
	}
	roles, err := h.repo.ListUserClusterRoleNames(ctx, user.ID)
	if err != nil {
		return nil, nil, nil, err
	}
	ceiling, err := h.repo.GetRoleByName(ctx, ceilingName)
	if err != nil || ceiling == nil {
		return nil, nil, nil, fmt.Errorf("%s ceiling role %q: %w", what, ceilingName, err)
	}
	narrowed, narrowedRoles := narrowForAPIKey(matrix, roles, clusterIDs, ceilingName, ceiling.Permissions)
	// A namespace-scoped grant stays scoped under the key: the "ns" claim is kept for the clusters the key reaches.
	allNamespaces, err := h.repo.ListUserClusterNamespaces(ctx, user.ID)
	if err != nil {
		return nil, nil, nil, err
	}
	namespaces := map[string][]string{}
	for c := range narrowed {
		if ns := allNamespaces[c]; len(ns) > 0 {
			namespaces[c] = ns
		}
	}
	return narrowed, narrowedRoles, namespaces, nil
}
