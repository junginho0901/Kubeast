package repository

import (
	"context"

	"github.com/jackc/pgx/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
)

func (r *Repository) CreateRole(ctx context.Context, name, description string, permissions []string) (*model.RoleWithPermissions, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	var role model.Role
	err = tx.QueryRow(ctx,
		`INSERT INTO roles (name, description) VALUES ($1, $2)
		 RETURNING id, name, description, is_system, created_at, updated_at`,
		name, description,
	).Scan(&role.ID, &role.Name, &role.Description, &role.IsSystem, &role.CreatedAt, &role.UpdatedAt)
	if err != nil {
		return nil, err
	}

	for _, p := range permissions {
		if _, err := tx.Exec(ctx,
			`INSERT INTO role_permissions (role_id, permission) VALUES ($1, $2)`, role.ID, p,
		); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &model.RoleWithPermissions{Role: role, Permissions: permissions}, nil
}

func (r *Repository) GetRoleByID(ctx context.Context, id int) (*model.RoleWithPermissions, error) {
	var role model.Role
	err := r.pool.QueryRow(ctx,
		`SELECT id, name, description, is_system, created_at, updated_at FROM roles WHERE id = $1`, id,
	).Scan(&role.ID, &role.Name, &role.Description, &role.IsSystem, &role.CreatedAt, &role.UpdatedAt)
	if err == pgx.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

	perms, err := r.GetPermissionsByRoleID(ctx, role.ID)
	if err != nil {
		return nil, err
	}
	return &model.RoleWithPermissions{Role: role, Permissions: perms}, nil
}

func (r *Repository) GetRoleByName(ctx context.Context, name string) (*model.RoleWithPermissions, error) {
	var role model.Role
	err := r.pool.QueryRow(ctx,
		`SELECT id, name, description, is_system, created_at, updated_at FROM roles WHERE name = $1`, name,
	).Scan(&role.ID, &role.Name, &role.Description, &role.IsSystem, &role.CreatedAt, &role.UpdatedAt)
	if err == pgx.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

	perms, err := r.GetPermissionsByRoleID(ctx, role.ID)
	if err != nil {
		return nil, err
	}
	return &model.RoleWithPermissions{Role: role, Permissions: perms}, nil
}

func (r *Repository) ListRoles(ctx context.Context) ([]model.RoleWithPermissions, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT id, name, description, is_system, created_at, updated_at FROM roles ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var roles []model.RoleWithPermissions
	for rows.Next() {
		var role model.Role
		if err := rows.Scan(&role.ID, &role.Name, &role.Description, &role.IsSystem, &role.CreatedAt, &role.UpdatedAt); err != nil {
			return nil, err
		}
		perms, err := r.GetPermissionsByRoleID(ctx, role.ID)
		if err != nil {
			return nil, err
		}
		roles = append(roles, model.RoleWithPermissions{Role: role, Permissions: perms})
	}
	if roles == nil {
		roles = []model.RoleWithPermissions{}
	}
	return roles, rows.Err()
}

// ListRoleNames returns every role's id, name and system mark, for checking a
// new name against them without reading their permissions.
func (r *Repository) ListRoleNames(ctx context.Context) ([]model.Role, error) {
	rows, err := r.pool.Query(ctx, `SELECT id, name, is_system FROM roles ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var roles []model.Role
	for rows.Next() {
		var role model.Role
		if err := rows.Scan(&role.ID, &role.Name, &role.IsSystem); err != nil {
			return nil, err
		}
		roles = append(roles, role)
	}
	return roles, rows.Err()
}

// RoleGrant is where a role is granted: a cluster and the namespaces there, nil
// for the whole cluster.
type RoleGrant struct {
	ClusterID  string
	Namespaces []string
}

// ListRoleGrants returns where the role is granted, including a grant that goes
// back to it when a temporary one ends.
func (r *Repository) ListRoleGrants(ctx context.Context, roleID int) ([]RoleGrant, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT cluster_id, namespaces FROM user_cluster_roles WHERE role_id = $1
		 UNION
		 SELECT cluster_id, restore_namespaces FROM user_cluster_roles WHERE restore_role_id = $1`, roleID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var grants []RoleGrant
	for rows.Next() {
		var g RoleGrant
		if err := rows.Scan(&g.ClusterID, &g.Namespaces); err != nil {
			return nil, err
		}
		grants = append(grants, g)
	}
	return grants, rows.Err()
}

// RoleTokens says whose issued tokens an edit of a role ends.
type RoleTokens int

const (
	RoleTokensKept RoleTokens = iota
	// RoleTokensOfGrants ends the tokens of the accounts holding the role on a cluster.
	RoleTokensOfGrants
	// RoleTokensOfAllHolders also ends those of the accounts holding it as their global role.
	RoleTokensOfAllHolders
)

func (t RoleTokens) statement() string {
	switch t {
	case RoleTokensOfGrants:
		return `UPDATE auth_users SET token_version = token_version + 1, updated_at = NOW()
		 WHERE id IN (SELECT user_id FROM user_cluster_roles WHERE role_id = $1)`
	case RoleTokensOfAllHolders:
		return `UPDATE auth_users SET token_version = token_version + 1, updated_at = NOW()
		 WHERE role_id = $1 OR id IN (SELECT user_id FROM user_cluster_roles WHERE role_id = $1)`
	}
	return ""
}

// UpdateRole changes the role and ends the tokens in one transaction, so no edit
// that takes something away stands while the old tokens still work.
func (r *Repository) UpdateRole(ctx context.Context, id int, name, description string, permissions []string, tokens RoleTokens) (*model.RoleWithPermissions, error) {
	return r.UpdateRoleKeepingAdmin(ctx, nil, id, name, description, permissions, tokens)
}

// UpdateRoleKeepingAdmin is UpdateRole that answers ErrLastAdmin instead of taking the admin permission from the last
// usable admin (rule nil = no check).
func (r *Repository) UpdateRoleKeepingAdmin(ctx context.Context, rule *AdminRule, id int, name, description string, permissions []string, tokens RoleTokens) (*model.RoleWithPermissions, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	var role model.Role
	change := func() error {
		err := tx.QueryRow(ctx,
			`UPDATE roles SET name = $1, description = $2, updated_at = NOW()
			 WHERE id = $3
			 RETURNING id, name, description, is_system, created_at, updated_at`,
			name, description, id,
		).Scan(&role.ID, &role.Name, &role.Description, &role.IsSystem, &role.CreatedAt, &role.UpdatedAt)
		if err != nil {
			return err
		}

		if _, err := tx.Exec(ctx, `DELETE FROM role_permissions WHERE role_id = $1`, id); err != nil {
			return err
		}
		for _, p := range permissions {
			if _, err := tx.Exec(ctx,
				`INSERT INTO role_permissions (role_id, permission) VALUES ($1, $2)`, id, p,
			); err != nil {
				return err
			}
		}
		if statement := tokens.statement(); statement != "" {
			if _, err := tx.Exec(ctx, statement, id); err != nil {
				return err
			}
		}
		return nil
	}
	if err := keepingAdmin(ctx, tx, rule, change); err != nil {
		return nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &model.RoleWithPermissions{Role: role, Permissions: permissions}, nil
}

func (r *Repository) DeleteRole(ctx context.Context, id int) error {
	_, err := r.pool.Exec(ctx, `DELETE FROM roles WHERE id = $1 AND is_system = false`, id)
	return err
}

// RoleUsage counts what still names the role by foreign key: accounts holding it, cluster grants giving it or
// returning to it when a temporary grant ends, and access requests that asked for it.
func (r *Repository) RoleUsage(ctx context.Context, id int) (users, grants, requests int, err error) {
	err = r.pool.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM auth_users WHERE role_id = $1),
		(SELECT count(*) FROM user_cluster_roles WHERE role_id = $1 OR restore_role_id = $1),
		(SELECT count(*) FROM access_requests WHERE role_id = $1)`, id).Scan(&users, &grants, &requests)
	return users, grants, requests, err
}

func (r *Repository) GetPermissionsByRoleID(ctx context.Context, roleID int) ([]string, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT permission FROM role_permissions WHERE role_id = $1 ORDER BY permission`, roleID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var perms []string
	for rows.Next() {
		var p string
		if err := rows.Scan(&p); err != nil {
			return nil, err
		}
		perms = append(perms, p)
	}
	if perms == nil {
		perms = []string{}
	}
	return perms, rows.Err()
}
