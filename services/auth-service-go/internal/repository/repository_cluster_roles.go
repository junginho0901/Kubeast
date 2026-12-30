package repository

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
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
	// Addons are the permission sets added on top of the role (model.WithAddons); GetUserClusterGrant leaves it empty.
	Addons []string `json:"addons"`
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
		`SELECT ucr.cluster_id, ucr.role_id, ro.name, ucr.expires_at, ucr.namespaces, ucr.addons
		   FROM user_cluster_roles ucr JOIN roles ro ON ro.id = ucr.role_id
		  WHERE ucr.user_id = $1 AND `+activeGrant+` ORDER BY ucr.cluster_id`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []UserClusterGrant{}
	for rows.Next() {
		var g UserClusterGrant
		if err := rows.Scan(&g.ClusterID, &g.RoleID, &g.Role, &g.ExpiresAt, &g.Namespaces, &g.Addons); err != nil {
			return nil, err
		}
		if g.Addons == nil {
			g.Addons = []string{}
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

// UserClusterGrantSet is every active grant of the user as one read gives it: what each cluster's role holds
// and its addons add (Perms), the role's name (Roles), the namespaces of a scoped grant (Namespaces, absent for a
// whole-cluster grant) and the addons stored on a grant (Addons, absent for none). A scoped grant's addons add nothing.
type UserClusterGrantSet struct {
	Perms      map[string][]string
	Roles      map[string]string
	Namespaces map[string][]string
	Addons     map[string][]string
}

// ListUserClusterGrantSet reads the permissions, the role names and the namespaces of the user's active grants in one
// statement, so they come from the same rows at the same instant: read apart, a temporary grant that ends between the
// reads would leave its permissions with no namespace limit. The one place a grant's addons become permissions: every
// token and every answer about a person's access reads them here.
func (r *Repository) ListUserClusterGrantSet(ctx context.Context, userID string) (UserClusterGrantSet, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT ucr.cluster_id, ro.name, ucr.namespaces, rp.permission, ucr.addons
		   FROM user_cluster_roles ucr
		   JOIN roles ro ON ro.id = ucr.role_id
		   LEFT JOIN role_permissions rp ON rp.role_id = ucr.role_id
		  WHERE ucr.user_id = $1 AND `+activeGrantOf("ucr")+`
		  ORDER BY ucr.cluster_id, rp.permission`, userID)
	if err != nil {
		return UserClusterGrantSet{}, err
	}
	defer rows.Close()

	out := UserClusterGrantSet{Perms: map[string][]string{}, Roles: map[string]string{}, Namespaces: map[string][]string{}, Addons: map[string][]string{}}
	for rows.Next() {
		var cluster, role string
		var ns, addons []string
		var permission *string
		if err := rows.Scan(&cluster, &role, &ns, &permission, &addons); err != nil {
			return UserClusterGrantSet{}, err
		}
		out.Roles[cluster] = role
		if len(ns) > 0 {
			out.Namespaces[cluster] = ns
		}
		if len(addons) > 0 {
			out.Addons[cluster] = addons
		}
		if _, ok := out.Perms[cluster]; !ok {
			out.Perms[cluster] = []string{}
		}
		if permission != nil {
			out.Perms[cluster] = append(out.Perms[cluster], *permission)
		}
	}
	if err := rows.Err(); err != nil {
		return UserClusterGrantSet{}, err
	}
	for cluster, addons := range out.Addons {
		if _, scoped := out.Namespaces[cluster]; !scoped {
			out.Perms[cluster] = model.WithAddons(out.Perms[cluster], addons)
		}
	}
	return out, nil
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
	Addons     []string `json:"addons"`
}

// ListClusterUserRoles returns every user that has a per-cluster grant on
// clusterID, with their granted role. Global admins are NOT listed here — they
// reach every cluster via the "*" matrix entry without a per-cluster row.
func (r *Repository) ListClusterUserRoles(ctx context.Context, clusterID string) ([]ClusterUserRole, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT u.id, u.name, u.email, ro.name, ucr.expires_at, ucr.namespaces, ucr.addons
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
		if err := rows.Scan(&c.UserID, &c.Name, &c.Email, &c.Role, &c.ExpiresAt, &c.Namespaces, &c.Addons); err != nil {
			return nil, err
		}
		if c.Addons == nil {
			c.Addons = []string{}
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

// AddonChange is what a write of a grant did to its addons: those stored before it and those left after it.
type AddonChange struct {
	Before, After []string
}

// SetUserClusterRole grants (or re-grants) roleID to userID on clusterID,
// limited to namespaces when the list is not empty (nil = the whole cluster).
// Upsert on the (user_id, cluster_id) pair so a re-grant updates the role. An
// explicit grant is permanent: it clears the temporary-access fields a
// previous approval may have left. The grant keeps its addons unless the new
// one is limited to namespaces.
func (r *Repository) SetUserClusterRole(ctx context.Context, userID, clusterID string, roleID int, namespaces []string) (AddonChange, error) {
	return r.setClusterRole(ctx, userID, clusterID, roleID, namespaces, false)
}

// SetUserClusterRoleEndingTokens is SetUserClusterRole for a person's change, in one transaction with ending the tokens
// that carry the old matrix: the change never stands while they still work.
func (r *Repository) SetUserClusterRoleEndingTokens(ctx context.Context, userID, clusterID string, roleID int, namespaces []string) (AddonChange, error) {
	return r.setClusterRole(ctx, userID, clusterID, roleID, namespaces, true)
}

// Two conditions on the stored row say which addons a write onto it must not keep, so that no save or approval, by
// someone who may hold none of their keys, brings back addons that are not in effect or makes permanent addons that were
// about to end. A temporary grant returns to the whole cluster when it has a permanent grant before it that is not
// limited to namespaces; only then do its addons stay after it.
//
// leftAddons is for a permanent write: the addons of a permanent grant limited to namespaces (a release that did not
// know the column can have left them there), and those of a temporary grant that would not stay after it.
const leftAddons = `CASE WHEN user_cluster_roles.expires_at IS NULL THEN user_cluster_roles.namespaces IS NOT NULL
		  ELSE user_cluster_roles.restore_role_id IS NULL OR user_cluster_roles.restore_namespaces IS NOT NULL END`

// deadAddons is for a temporary write, which ends again: as leftAddons, but the addons a temporary grant has in effect
// now (not past its end, not limited to namespaces) go on under the new one.
const deadAddons = `CASE WHEN user_cluster_roles.expires_at IS NULL THEN user_cluster_roles.namespaces IS NOT NULL
		  ELSE (user_cluster_roles.restore_role_id IS NULL OR user_cluster_roles.restore_namespaces IS NOT NULL)
		    AND (user_cluster_roles.namespaces IS NOT NULL OR user_cluster_roles.expires_at <= NOW()) END`

const setClusterRoleSQL = `INSERT INTO user_cluster_roles (user_id, cluster_id, role_id, namespaces)
		 VALUES ($1, $2, $3, $4)
		 ON CONFLICT (user_id, cluster_id) DO UPDATE
		   SET role_id = EXCLUDED.role_id, namespaces = EXCLUDED.namespaces,
		       addons = CASE WHEN EXCLUDED.namespaces IS NOT NULL OR ` + leftAddons + ` THEN NULL ELSE user_cluster_roles.addons END,
		       expires_at = NULL, restore_role_id = NULL, restore_namespaces = NULL, request_id = NULL`

const endTokensSQL = `UPDATE auth_users SET token_version = token_version + 1, updated_at = NOW() WHERE id = $1`

func (r *Repository) setClusterRole(ctx context.Context, userID, clusterID string, roleID int, namespaces []string, endTokens bool) (AddonChange, error) {
	if len(namespaces) == 0 {
		namespaces = nil
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return AddonChange{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var change AddonChange
	var left bool
	err = tx.QueryRow(ctx,
		`SELECT addons, `+leftAddons+` FROM user_cluster_roles WHERE user_id = $1 AND cluster_id = $2 FOR UPDATE`,
		userID, clusterID).Scan(&change.Before, &left)
	if err != nil && err != pgx.ErrNoRows {
		return AddonChange{}, err
	}
	if namespaces == nil && !left {
		change.After = change.Before
	}
	if _, err := tx.Exec(ctx, setClusterRoleSQL, userID, clusterID, roleID, namespaces); err != nil {
		return AddonChange{}, err
	}
	if endTokens {
		if _, err := tx.Exec(ctx, endTokensSQL, userID); err != nil {
			return AddonChange{}, err
		}
	}
	return change, tx.Commit(ctx)
}

// ErrNoClusterGrant: the user holds no active grant on the cluster.
var ErrNoClusterGrant = errors.New("no such cluster grant")

// SetUserClusterAddonsEndingTokens stores addons (sorted, without repeats; empty = none) on the user's grant and,
// when that changes it, ends the user's tokens, in one transaction. Adding a name takes an active grant; taking names
// away also works on a temporary grant past its end that the sweeper has not reached, which would otherwise hand them
// back. check sees the grant's namespaces and stored addons
// with the row held, so what it allows is what is written; its error stops the write. It returns the addons stored
// before, and whether they changed.
func (r *Repository) SetUserClusterAddonsEndingTokens(ctx context.Context, userID, clusterID string, addons []string,
	check func(namespaces, stored []string) error) (before []string, changed bool, err error) {
	if len(addons) == 0 {
		addons = nil
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var namespaces []string
	var active bool
	err = tx.QueryRow(ctx,
		`SELECT namespaces, addons, `+activeGrant+` FROM user_cluster_roles WHERE user_id = $1 AND cluster_id = $2 FOR UPDATE`,
		userID, clusterID).Scan(&namespaces, &before, &active)
	if err == pgx.ErrNoRows {
		return nil, false, ErrNoClusterGrant
	}
	if err != nil {
		return nil, false, err
	}
	if !active && slices.ContainsFunc(addons, func(name string) bool { return !slices.Contains(before, name) }) {
		return nil, false, ErrNoClusterGrant
	}
	if err := check(namespaces, before); err != nil {
		return before, false, err
	}
	if slices.Equal(before, addons) {
		return before, false, nil
	}
	if _, err := tx.Exec(ctx, `UPDATE user_cluster_roles SET addons = $3 WHERE user_id = $1 AND cluster_id = $2`,
		userID, clusterID, addons); err != nil {
		return before, false, err
	}
	if _, err := tx.Exec(ctx, endTokensSQL, userID); err != nil {
		return before, false, err
	}
	return before, true, tx.Commit(ctx)
}

// AddonSync is what SyncUserClusterAddonsEndingTokens did to one grant: the addons before and after, and the names
// asked for that the grant could not take.
type AddonSync struct {
	ClusterID     string
	Before, After []string
	Withheld      []string
}

// syncedAddons is what a grant holds once its addons follow want (sorted, without repeats): every name of want when the
// grant can take new ones, else only those it already stores. A name not in want goes either way.
func syncedAddons(stored, want []string, canAdd bool) (after, withheld []string) {
	for _, name := range want {
		if canAdd || slices.Contains(stored, name) {
			after = append(after, name)
		} else {
			withheld = append(withheld, name)
		}
	}
	return after, withheld
}

// SyncUserClusterAddonsEndingTokens makes the addons of each of the user's grants follow want (cluster → addons; a
// grant's cluster that is not in it keeps none) and, when that changes any, ends the user's tokens, in one transaction
// with the rows held. A temporary grant past its end that the sweeper has not reached is included, as it would hand its
// addons back; like a grant limited to namespaces it takes no new one. No grant is made. One AddonSync per grant.
func (r *Repository) SyncUserClusterAddonsEndingTokens(ctx context.Context, userID string, want map[string][]string) ([]AddonSync, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	rows, err := tx.Query(ctx,
		`SELECT cluster_id, namespaces, addons, `+activeGrant+` FROM user_cluster_roles WHERE user_id = $1 ORDER BY cluster_id FOR UPDATE`,
		userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []AddonSync
	for rows.Next() {
		var g AddonSync
		var namespaces []string
		var active bool
		if err := rows.Scan(&g.ClusterID, &namespaces, &g.Before, &active); err != nil {
			return nil, err
		}
		g.After, g.Withheld = syncedAddons(g.Before, want[g.ClusterID], active && len(namespaces) == 0)
		out = append(out, g)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	changed := false
	for _, g := range out {
		if slices.Equal(g.Before, g.After) {
			continue
		}
		changed = true
		if _, err := tx.Exec(ctx, `UPDATE user_cluster_roles SET addons = $3 WHERE user_id = $1 AND cluster_id = $2`,
			userID, g.ClusterID, g.After); err != nil {
			return nil, err
		}
	}
	if changed {
		if _, err := tx.Exec(ctx, endTokensSQL, userID); err != nil {
			return nil, err
		}
	}
	return out, tx.Commit(ctx)
}

// deleteClusterRole removes the grant and returns whether there was one and the addons that went with it.
func deleteClusterRole(ctx context.Context, q interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}, userID, clusterID string) (bool, []string, error) {
	rows, err := q.Query(ctx, `DELETE FROM user_cluster_roles WHERE user_id = $1 AND cluster_id = $2 RETURNING addons`, userID, clusterID)
	if err != nil {
		return false, nil, err
	}
	defer rows.Close()
	var addons []string
	for rows.Next() {
		if err := rows.Scan(&addons); err != nil {
			return false, nil, err
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return false, nil, err
	}
	return rows.CommandTag().RowsAffected() > 0, addons, nil
}

// DeleteUserClusterRoleEndingTokens is DeleteUserClusterRole in one transaction with ending the tokens that carry the
// grant; without a grant no token is ended.
func (r *Repository) DeleteUserClusterRoleEndingTokens(ctx context.Context, userID, clusterID string) (bool, []string, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	existed, addons, err := deleteClusterRole(ctx, tx, userID, clusterID)
	if err != nil {
		return false, nil, err
	}
	if !existed {
		return false, nil, tx.Commit(ctx)
	}
	if _, err := tx.Exec(ctx, endTokensSQL, userID); err != nil {
		return false, nil, err
	}
	return true, addons, tx.Commit(ctx)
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
// row existed (so the handler can 404 a no-op delete) and the addons it held.
func (r *Repository) DeleteUserClusterRole(ctx context.Context, userID, clusterID string) (bool, []string, error) {
	return deleteClusterRole(ctx, r.pool, userID, clusterID)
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
