package repository

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/turnlock"
)

// ErrLastAdmin is a change refused because it would leave no usable admin while the built-in admin is off.
var ErrLastAdmin = errors.New("last_admin")

// AdminRule says which accounts are usable admins while the built-in admin is off. A nil rule (the built-in admin on)
// checks nothing.
type AdminRule struct {
	BuiltinEmail  string
	PasswordLogin bool   // the password form opens password accounts (PASSWORD_LOGIN=on)
	SSOIssuer     string // the provider people sign in through now; "" while single sign-on is off
	// Grants says whether a global role's permissions let its holder give the admin role to another.
	Grants func(permissions []string) bool
}

// AdminAccount is an account that holds an admin permission, as the rule reads it.
type AdminAccount struct {
	AuthSource  string
	HasPassword bool
	SSOIssuer   *string // the provider of the last sign-in through one, nil when none is recorded
	SSOLoginAt  *time.Time
	Dormant     bool
	Temporary   bool // the password it holds is temporary (model.User.TemporaryPassword), so no way in by itself
	Permissions []string
}

// AdminCount is the admins the rule found: those who can get in, those it left out by reason, and the newest sign-in
// through single sign-on among those who can.
type AdminCount struct {
	Usable         int // hold the permission Grants asks for
	Full           int // of those, hold every permission (*)
	Dormant        int
	NoWayIn        int
	Temporary      int // their only way in would be a temporary password
	LatestSSOLogin *time.Time
}

// Count sorts the accounts. A way in is the password form (open, and a password account that holds one that is not
// temporary) or the current provider: a recorded sign-in through it, or an account the provider made with no record left.
func (rule AdminRule) Count(accounts []AdminAccount) AdminCount {
	var n AdminCount
	for _, a := range accounts {
		if !rule.Grants(a.Permissions) {
			continue
		}
		password := rule.PasswordLogin && a.AuthSource == model.AuthSourcePassword && a.HasPassword
		sso := rule.SSOIssuer != "" && ((a.SSOIssuer != nil && *a.SSOIssuer == rule.SSOIssuer) ||
			(a.SSOIssuer == nil && a.AuthSource == model.AuthSourceOIDC))
		switch {
		case a.Dormant:
			n.Dormant++
		case (password && !a.Temporary) || sso:
			n.Usable++
			// Only a holder of * can give the Admin role: nobody grants what they do not hold.
			if !slices.Contains(a.Permissions, "*") {
				continue
			}
			n.Full++
			if sso && a.SSOLoginAt != nil && (n.LatestSSOLogin == nil || a.SSOLoginAt.After(*n.LatestSSOLogin)) {
				n.LatestSSOLogin = a.SSOLoginAt
			}
		case password:
			n.Temporary++
		default:
			n.NoWayIn++
		}
	}
	return n
}

type querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

func countAdmins(ctx context.Context, q querier, rule AdminRule) (AdminCount, error) {
	rows, err := q.Query(ctx,
		`SELECT u.auth_source, u.password_hash, u.last_sso_issuer, u.last_sso_login_at, u.dormant_locked_at IS NOT NULL,
		        ARRAY(SELECT rp.permission FROM role_permissions rp WHERE rp.role_id = u.role_id),
		        u.temp_password_set_at, u.temp_password_of
		   FROM auth_users u
		  WHERE u.email <> $1 AND u.role_id IN (SELECT role_id FROM role_permissions WHERE permission = '*' OR permission LIKE 'admin.%')`,
		rule.BuiltinEmail)
	if err != nil {
		return AdminCount{}, err
	}
	defer rows.Close()
	var accounts []AdminAccount
	for rows.Next() {
		var a AdminAccount
		var u model.User
		if err := rows.Scan(&a.AuthSource, &u.PasswordHash, &a.SSOIssuer, &a.SSOLoginAt, &a.Dormant, &a.Permissions,
			&u.TempPasswordSetAt, &u.TempPasswordOf); err != nil {
			return AdminCount{}, err
		}
		a.HasPassword, a.Temporary = u.PasswordHash != "", u.TemporaryPassword()
		accounts = append(accounts, a)
	}
	if err := rows.Err(); err != nil {
		return AdminCount{}, err
	}
	return rule.Count(accounts), nil
}

// UsableAdmins counts the admins who can get in while the built-in admin is off.
func (r *Repository) UsableAdmins(ctx context.Context, rule AdminRule) (AdminCount, error) {
	return countAdmins(ctx, r.pool, rule)
}

// keepingAdmin runs change in tx. With a rule it takes one advisory lock first, so that two changes are judged one
// after the other, and answers ErrLastAdmin when the change takes the usable admins, or those among them who hold *,
// from some to none; the caller rolls tx back then. Where there were none already, the change goes through.
func keepingAdmin(ctx context.Context, tx pgx.Tx, rule *AdminRule, change func() error) error {
	if rule == nil {
		return change()
	}
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, turnlock.AuthAdminWays); err != nil {
		return err
	}
	before, err := countAdmins(ctx, tx, *rule)
	if err != nil {
		return err
	}
	if err := change(); err != nil {
		return err
	}
	if before.Usable == 0 {
		return nil
	}
	after, err := countAdmins(ctx, tx, *rule)
	if err != nil {
		return err
	}
	if after.Usable == 0 || (before.Full > 0 && after.Full == 0) {
		return ErrLastAdmin
	}
	return nil
}

func (r *Repository) inAdminTx(ctx context.Context, rule *AdminRule, change func(tx pgx.Tx) error) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if err := keepingAdmin(ctx, tx, rule, func() error { return change(tx) }); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// UpdateUserKeepingAdmin changes the account's role, ending its tokens as UpdateUserRoleEndingTokens does, and its
// name and team where given, all or nothing: ErrLastAdmin leaves the account as it was.
func (r *Repository) UpdateUserKeepingAdmin(ctx context.Context, rule *AdminRule, id string, roleID int, name, team *string) error {
	return r.inAdminTx(ctx, rule, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, updateRoleEndingTokens, roleID, time.Now().UTC(), id); err != nil {
			return err
		}
		query, args := profileUpdate(id, name, team)
		if query == "" {
			return nil
		}
		_, err := tx.Exec(ctx, query, args...)
		return err
	})
}

// DeleteUserKeepingAdmin is DeleteUser that answers ErrLastAdmin instead of deleting the last usable admin.
func (r *Repository) DeleteUserKeepingAdmin(ctx context.Context, rule *AdminRule, id string) error {
	return r.inAdminTx(ctx, rule, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `DELETE FROM auth_users WHERE id = $1`, id)
		return err
	})
}

// EndTokensOfAccount ends every token issued to the account at this address so far. updated_at stays: auth-service
// runs it again and again while the built-in admin is off.
func (r *Repository) EndTokensOfAccount(ctx context.Context, email string) error {
	_, err := r.pool.Exec(ctx, `UPDATE auth_users SET token_version = token_version + 1 WHERE email = $1`, email)
	return err
}

// TouchSSOLogin records a sign-in through the provider at issuer.
func (r *Repository) TouchSSOLogin(ctx context.Context, userID, issuer string, now time.Time) error {
	_, err := r.pool.Exec(ctx, `UPDATE auth_users SET last_sso_login_at = $2, last_sso_issuer = $3 WHERE id = $1`, userID, now.UTC(), issuer)
	return err
}
