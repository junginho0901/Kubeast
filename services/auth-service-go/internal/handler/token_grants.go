package handler

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/oauth"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// errGrantsUserGone: the user a grants read was asked for does not exist.
var errGrantsUserGone = errors.New("user not found")

// userGrants is what a person may do, read the one way every token and answer of a sign-in takes it: the account role's
// permission list (also what the person's own answers show), and the grants a sign-in token holds or, for a token marked
// auth.GrantsByLookupClaim, the services take from the token-version answer: the permission matrix (the account role's
// global keys and each active cluster grant's role), the cluster roles and the namespaces of scoped grants. Sign-in,
// refresh, OIDC, a new token after a password change, /auth/me and SignInGrants all read them here, so a token and the
// lookup for it can not give different people.
func (h *AuthHandler) userGrants(ctx context.Context, user *model.User) ([]string, auth.TokenGrants, error) {
	permissions, grants, _, err := h.userGrantsAndAddons(ctx, user)
	return permissions, grants, err
}

// userGrantsAndAddons is userGrants with the addons stored on the grants, from the same read.
func (h *AuthHandler) userGrantsAndAddons(ctx context.Context, user *model.User) ([]string, auth.TokenGrants, map[string][]string, error) {
	permissions, err := h.repo.GetPermissionsByRoleID(ctx, user.RoleID)
	if err != nil {
		return nil, auth.TokenGrants{}, nil, err
	}
	// the matrix, the cluster roles and the namespaces come from one statement: a temporary grant that ends between
	// separate reads would keep its permissions and lose its namespace limit
	set, err := h.repo.ListUserClusterGrantSet(ctx, user.ID)
	if err != nil {
		return nil, auth.TokenGrants{}, nil, err
	}
	matrix, roles, namespaces := permissionMatrixOf(permissions, set.Perms), set.Roles, set.Namespaces
	if matrix == nil {
		matrix = auth.PermissionMatrix{}
	}
	return permissions, auth.TokenGrants{Perms: matrix, Roles: roles, Namespaces: namespaces}, set.Addons, nil
}

// SignInGrants is the grants of userID as userGrants reads them, for the token-version answer of a marked sign-in token
// and for auth-service's own routes.
func (h *AuthHandler) SignInGrants(ctx context.Context, userID string) (auth.TokenGrants, error) {
	user, err := h.repo.GetUserByID(ctx, userID)
	if err != nil {
		return auth.TokenGrants{}, err
	}
	if user == nil {
		return auth.TokenGrants{}, errGrantsUserGone
	}
	_, grants, err := h.userGrants(ctx, user)
	return grants, err
}

// TokenGrants is the grants of the token a marked bearer holds, as the token-version answer gives them and auth-service's
// own routes take them: a sign-in token's (SignInGrants) or, with akid, those of the token the API key or OAuth grant
// akid made, which exchange and minting build from the same key and grant rows and the same keyTokenGrants.
func (h *AuthHandler) TokenGrants(ctx context.Context, userID, akid string) (auth.TokenGrants, error) {
	if akid == "" {
		return h.SignInGrants(ctx, userID)
	}
	user, err := h.repo.GetUserByID(ctx, userID)
	if err != nil {
		return auth.TokenGrants{}, err
	}
	if user == nil {
		return auth.TokenGrants{}, errGrantsUserGone
	}
	var clusterIDs []string
	var ceiling, what string
	if grantID, ok := strings.CutPrefix(akid, repository.OAuthGrantTokenPrefix); ok {
		g, err := h.repo.OAuth().GetGrant(ctx, grantID)
		if err != nil || g == nil || g.UserID != userID {
			if err != nil && !errors.Is(err, oauth.ErrNotFound) {
				return auth.TokenGrants{}, err
			}
			return auth.TokenGrants{}, errGrantsUserGone
		}
		writeTools := h.oauth != nil && h.oauth.Config().WriteTools
		clusterIDs, ceiling, what = g.ClusterIDs, oauthMintCeiling(g.RoleCeiling, writeTools), "oauth grant"
	} else {
		key, err := h.repo.GetAPIKeyOf(ctx, akid, userID)
		if errors.Is(err, repository.ErrAPIKeyNotFound) {
			return auth.TokenGrants{}, errGrantsUserGone
		}
		if err != nil {
			return auth.TokenGrants{}, err
		}
		clusterIDs, ceiling, what = key.ClusterIDs, key.RoleCeiling, "api key"
		if clusterIDs == nil {
			if clusterIDs, err = h.reachableClusterIDs(ctx, user); err != nil {
				return auth.TokenGrants{}, err
			}
		}
	}
	matrix, roles, namespaces, err := h.keyTokenGrants(ctx, user, clusterIDs, ceiling, what)
	if err != nil {
		return auth.TokenGrants{}, err
	}
	return auth.TokenGrants{Perms: matrix, Roles: roles, Namespaces: namespaces}, nil
}

// keyTokenGrants is what a token made for an API key or an OAuth grant holds: the person's permissions as they are now,
// cut to the clusters (clusterIDs) and the role ceiling ceilingName gives (narrowForAPIKey), the cluster roles under that
// ceiling, and the namespaces of the person's scoped grants on the clusters left. Exchanging an API key, minting an OAuth
// access token and the token-version answer for such a token read them here, and nothing else does. what names the
// caller in an error ("api key", "oauth grant").
func (h *AuthHandler) keyTokenGrants(ctx context.Context, user *model.User, clusterIDs []string, ceilingName, what string) (auth.PermissionMatrix, map[string]string, map[string][]string, error) {
	_, grants, err := h.userGrants(ctx, user)
	if err != nil {
		return nil, nil, nil, err
	}
	ceiling, err := h.repo.GetRoleByName(ctx, ceilingName)
	if err != nil || ceiling == nil {
		return nil, nil, nil, fmt.Errorf("%s ceiling role %q: %w", what, ceilingName, err)
	}
	narrowed, narrowedRoles, namespaces := cutGrantsToKey(grants, clusterIDs, ceilingName, ceiling.Permissions)
	return narrowed, narrowedRoles, namespaces, nil
}

// cutGrantsToKey is the person's grants cut to the clusters and the role ceiling (whose permissions are ceilingPerms) of
// a key or an OAuth grant: the part of keyTokenGrants that needs no database.
func cutGrantsToKey(grants auth.TokenGrants, clusterIDs []string, ceilingName string, ceilingPerms []string) (auth.PermissionMatrix, map[string]string, map[string][]string) {
	narrowed, narrowedRoles := narrowForAPIKey(grants.Perms, grants.Roles, clusterIDs, ceilingName, ceilingPerms)
	// A namespace-scoped grant stays scoped under the key: the "ns" claim is kept for the clusters the key reaches.
	namespaces := map[string][]string{}
	for c := range narrowed {
		if ns := grants.Namespaces[c]; len(ns) > 0 {
			namespaces[c] = ns
		}
	}
	return narrowed, narrowedRoles, namespaces
}
