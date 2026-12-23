package repository

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// UserClusterRole is one (cluster, role) grant for a user — a row of
// user_cluster_roles. No row for a (user, cluster) pair means no access to that
// cluster (deny-by-default).
type UserClusterRole struct {
	ClusterID  string
	RoleID     int
	Namespaces []string // nil = the whole cluster
}

// activeGrant keeps the queries that feed tokens and access lists to grants
// that have not expired. A temporary grant (access request) carries
// expires_at; once it passes, the grant is gone for every new token even
// before the sweeper restores the row.
const activeGrant = `(expires_at IS NULL OR expires_at > NOW())`

// activeGrantOf is activeGrant for a query that joins, with the grant table under alias.
func activeGrantOf(alias string) string {
	return `(` + alias + `.expires_at IS NULL OR ` + alias + `.expires_at > NOW())`
}

// UserClusterGrant is a grant with its temporary-access fields.
type UserClusterGrant struct {
	ClusterID string     `json:"cluster_id"`
	RoleID    int        `json:"-"`
	Role      string     `json:"role"`
	ExpiresAt *time.Time `json:"expires_at,omitempty"`
	// Namespaces limits the grant to these namespaces; empty = the whole cluster.
	Namespaces []string `json:"namespaces,omitempty"`
}

// GetUserClusterGrant returns the user's active grant on clusterID, or nil.
func (r *Repository) GetUserClusterGrant(ctx context.Context, userID, clusterID string) (*UserClusterGrant, error) {
	var g UserClusterGrant
	err := r.pool.QueryRow(ctx,
		`SELECT ucr.cluster_id, ucr.role_id, ro.name, ucr.expires_at, ucr.namespaces
		   FROM user_cluster_roles ucr JOIN roles ro ON ro.id = ucr.role_id
		  WHERE ucr.user_id = $1 AND ucr.cluster_id = $2 AND `+activeGrant,
		userID, clusterID).Scan(&g.ClusterID, &g.RoleID, &g.Role, &g.ExpiresAt, &g.Namespaces)
	if err == pgx.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &g, nil
}

// ListUserClusterGrants returns the user's active grants with their expiry.
func (r *Repository) ListUserClusterGrants(ctx context.Context, userID string) ([]UserClusterGrant, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT ucr.cluster_id, ucr.role_id, ro.name, ucr.expires_at, ucr.namespaces
		   FROM user_cluster_roles ucr JOIN roles ro ON ro.id = ucr.role_id
		  WHERE ucr.user_id = $1 AND `+activeGrant+` ORDER BY ucr.cluster_id`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []UserClusterGrant{}
	for rows.Next() {
		var g UserClusterGrant
		if err := rows.Scan(&g.ClusterID, &g.RoleID, &g.Role, &g.ExpiresAt, &g.Namespaces); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

// ListUserClusterRoles returns every per-cluster role grant for a user. Used
// when building the JWT permission matrix at login.
func (r *Repository) ListUserClusterRoles(ctx context.Context, userID string) ([]UserClusterRole, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT cluster_id, role_id, namespaces FROM user_cluster_roles WHERE user_id = $1 AND `+activeGrant, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []UserClusterRole
	for rows.Next() {
		var ucr UserClusterRole
		if err := rows.Scan(&ucr.ClusterID, &ucr.RoleID, &ucr.Namespaces); err != nil {
			return nil, err
		}
		out = append(out, ucr)
	}
	return out, rows.Err()
}

// ListUserClusterPermissions is every active grant of the user as the permissions its role holds, by cluster, in one
// read: what ListUserClusterRoles and GetPermissionsByRoleID give a grant at a time (one read for each grant), with the
// same active-grant condition. A grant whose role holds nothing is a cluster with an empty list, as before; each list is
// in the order GetPermissionsByRoleID gives (by permission).
func (r *Repository) ListUserClusterPermissions(ctx context.Context, userID string) (map[string][]string, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT ucr.cluster_id, rp.permission
		   FROM user_cluster_roles ucr
		   LEFT JOIN role_permissions rp ON rp.role_id = ucr.role_id
		  WHERE ucr.user_id = $1 AND `+activeGrantOf("ucr")+`
		  ORDER BY ucr.cluster_id, rp.permission`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := map[string][]string{}
	for rows.Next() {
		var cluster string
		var permission *string
		if err := rows.Scan(&cluster, &permission); err != nil {
			return nil, err
		}
		if permission == nil {
			if _, ok := out[cluster]; !ok {
				out[cluster] = []string{}
			}
			continue
		}
		out[cluster] = append(out[cluster], *permission)
	}
	return out, rows.Err()
}

// UserClusterGrantSet is every active grant of the user as one read gives it: what each cluster's role holds
// (Perms), the role's name (Roles) and the namespaces of a scoped grant (Namespaces, absent for a whole-cluster grant).
type UserClusterGrantSet struct {
	Perms      map[string][]string
	Roles      map[string]string
	Namespaces map[string][]string
}

// ListUserClusterGrantSet reads the permissions, the role names and the namespaces of the user's active grants in one
// statement, so they come from the same rows at the same instant: read apart, a temporary grant that ends between the
// reads would leave its permissions with no namespace limit. Each part is what ListUserClusterPermissions,
// ListUserClusterRoleNames and ListUserClusterNamespaces give.
func (r *Repository) ListUserClusterGrantSet(ctx context.Context, userID string) (UserClusterGrantSet, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT ucr.cluster_id, ro.name, ucr.namespaces, rp.permission
		   FROM user_cluster_roles ucr
		   JOIN roles ro ON ro.id = ucr.role_id
		   LEFT JOIN role_permissions rp ON rp.role_id = ucr.role_id
		  WHERE ucr.user_id = $1 AND `+activeGrantOf("ucr")+`
		  ORDER BY ucr.cluster_id, rp.permission`, userID)
	if err != nil {
		return UserClusterGrantSet{}, err
	}
	defer rows.Close()

	out := UserClusterGrantSet{Perms: map[string][]string{}, Roles: map[string]string{}, Namespaces: map[string][]string{}}
	for rows.Next() {
		var cluster, role string
		var ns []string
		var permission *string
		if err := rows.Scan(&cluster, &role, &ns, &permission); err != nil {
			return UserClusterGrantSet{}, err
		}
		out.Roles[cluster] = role
		if len(ns) > 0 {
			out.Namespaces[cluster] = ns
		}
		if _, ok := out.Perms[cluster]; !ok {
			out.Perms[cluster] = []string{}
		}
		if permission != nil {
			out.Perms[cluster] = append(out.Perms[cluster], *permission)
		}
	}
	return out, rows.Err()
}

// ClusterUserRole is one user's grant on a given cluster — the inverse view of
// ListUserClusterRoleNames, for the per-cluster "who has access" UI.
type ClusterUserRole struct {
	UserID string `json:"user_id"`
	Name   string `json:"name"`
	Email  string `json:"email"`
	Role   string `json:"role"`
	// ExpiresAt is set for a temporary grant (approved access request).
	ExpiresAt *time.Time `json:"expires_at,omitempty"`
	// Namespaces limits the grant to these namespaces; empty = the whole cluster.
	Namespaces []string `json:"namespaces,omitempty"`
}

// ListClusterUserRoles returns every user that has a per-cluster grant on
// clusterID, with their granted role. Global admins are NOT listed here — they
// reach every cluster via the "*" matrix entry without a per-cluster row.
func (r *Repository) ListClusterUserRoles(ctx context.Context, clusterID string) ([]ClusterUserRole, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT u.id, u.name, u.email, ro.name, ucr.expires_at, ucr.namespaces
		   FROM user_cluster_roles ucr
		   JOIN auth_users u ON u.id = ucr.user_id
		   JOIN roles ro ON ro.id = ucr.role_id
		  WHERE ucr.cluster_id = $1 AND `+activeGrant+`
		  ORDER BY u.email`, clusterID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []ClusterUserRole{}
	for rows.Next() {
		var c ClusterUserRole
		if err := rows.Scan(&c.UserID, &c.Name, &c.Email, &c.Role, &c.ExpiresAt, &c.Namespaces); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// ListUserClusterRoleNames returns the user's per-cluster grants as a
// clusterID → role-name map (for the GET cluster-roles API). No rows → empty map.
func (r *Repository) ListUserClusterRoleNames(ctx context.Context, userID string) (map[string]string, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT ucr.cluster_id, ro.name
		   FROM user_cluster_roles ucr JOIN roles ro ON ro.id = ucr.role_id
		  WHERE ucr.user_id = $1 AND `+activeGrant, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make(map[string]string)
	for rows.Next() {
		var cid, role string
		if err := rows.Scan(&cid, &role); err != nil {
			return nil, err
		}
		out[cid] = role
	}
	return out, rows.Err()
}

// SetUserClusterRole grants (or re-grants) roleID to userID on clusterID,
// limited to namespaces when the list is not empty (nil = the whole cluster).
// Upsert on the (user_id, cluster_id) pair so a re-grant updates the role. An
// explicit grant is permanent: it clears the temporary-access fields a
// previous approval may have left.
func (r *Repository) SetUserClusterRole(ctx context.Context, userID, clusterID string, roleID int, namespaces []string) error {
	if len(namespaces) == 0 {
		namespaces = nil
	}
	_, err := r.pool.Exec(ctx, setClusterRoleSQL, userID, clusterID, roleID, namespaces)
	return err
}

const setClusterRoleSQL = `INSERT INTO user_cluster_roles (user_id, cluster_id, role_id, namespaces)
		 VALUES ($1, $2, $3, $4)
		 ON CONFLICT (user_id, cluster_id) DO UPDATE
		   SET role_id = EXCLUDED.role_id, namespaces = EXCLUDED.namespaces,
		       expires_at = NULL, restore_role_id = NULL, restore_namespaces = NULL, request_id = NULL`

const endTokensSQL = `UPDATE auth_users SET token_version = token_version + 1, updated_at = NOW() WHERE id = $1`

// SetUserClusterRoleEndingTokens is SetUserClusterRole for a person's change, in one transaction with ending the tokens
// that carry the old matrix: the change never stands while they still work.
func (r *Repository) SetUserClusterRoleEndingTokens(ctx context.Context, userID, clusterID string, roleID int, namespaces []string) error {
	if len(namespaces) == 0 {
		namespaces = nil
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, setClusterRoleSQL, userID, clusterID, roleID, namespaces); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, endTokensSQL, userID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// DeleteUserClusterRoleEndingTokens is DeleteUserClusterRole in one transaction with ending the tokens that carry the
// grant. Returns whether a grant existed; without one no token is ended.
func (r *Repository) DeleteUserClusterRoleEndingTokens(ctx context.Context, userID, clusterID string) (bool, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	tag, err := tx.Exec(ctx, `DELETE FROM user_cluster_roles WHERE user_id = $1 AND cluster_id = $2`, userID, clusterID)
	if err != nil {
		return false, err
	}
	if tag.RowsAffected() == 0 {
		return false, tx.Commit(ctx)
	}
	if _, err := tx.Exec(ctx, endTokensSQL, userID); err != nil {
		return false, err
	}
	return true, tx.Commit(ctx)
}

// ListUserClusterNamespaces returns the user's namespace-scoped grants as a
// clusterID → namespaces map (the token's "ns" claim). Unscoped grants are
// absent. No rows → empty map.
func (r *Repository) ListUserClusterNamespaces(ctx context.Context, userID string) (map[string][]string, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT cluster_id, namespaces FROM user_cluster_roles
		  WHERE user_id = $1 AND namespaces IS NOT NULL AND `+activeGrant, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string][]string{}
	for rows.Next() {
		var cid string
		var ns []string
		if err := rows.Scan(&cid, &ns); err != nil {
			return nil, err
		}
		if len(ns) > 0 {
			out[cid] = ns
		}
	}
	return out, rows.Err()
}

// DeleteUserClusterRole revokes a user's access to clusterID. Returns whether a
// row existed (so the handler can 404 a no-op delete).
func (r *Repository) DeleteUserClusterRole(ctx context.Context, userID, clusterID string) (bool, error) {
	tag, err := r.pool.Exec(ctx,
		`DELETE FROM user_cluster_roles WHERE user_id = $1 AND cluster_id = $2`, userID, clusterID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// ListAccessibleClusterIDs returns the distinct cluster IDs a user has any grant
// on — used by ListClusters(accessibleOnly) for non-admin callers.
func (r *Repository) ListAccessibleClusterIDs(ctx context.Context, userID string) ([]string, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT DISTINCT cluster_id FROM user_cluster_roles WHERE user_id = $1 AND `+activeGrant, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []string
	for rows.Next() {
		var cid string
		if err := rows.Scan(&cid); err != nil {
			return nil, err
		}
		out = append(out, cid)
	}
	return out, rows.Err()
}

// GrantClusterRoleToUsersWithGlobalRole grants (cluster, grantRoleID) to every
// user whose global role is globalRoleID. Used by grantToAllAdmins on cluster
// registration. Existing grants are left untouched. Returns rows inserted.
func (r *Repository) GrantClusterRoleToUsersWithGlobalRole(ctx context.Context, clusterID string, grantRoleID, globalRoleID int) (int64, error) {
	tag, err := r.pool.Exec(ctx,
		`INSERT INTO user_cluster_roles (user_id, cluster_id, role_id)
		 SELECT id, $1, $2 FROM auth_users WHERE role_id = $3
		 ON CONFLICT (user_id, cluster_id) DO NOTHING`,
		clusterID, grantRoleID, globalRoleID)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}
