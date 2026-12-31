package handler

import (
	"context"
	"log/slog"
	"net/http"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// builtinAdminOffReason is the reason of every request refused because the built-in admin account is turned off.
const builtinAdminOffReason = "builtin_admin_off"

// lastAdminDetail is the answer of a change that would leave no usable admin while the built-in admin is off.
const lastAdminDetail = "The built-in admin account is off and this would leave no admin with every permission (*) who can sign in. Give another account the Admin role, or set admin.enabled: true, first."

// The answers of a reset refused for the same reason: the password it gives is temporary, no way in until replaced.
const (
	lastAdminResetDetail    = "The built-in admin account is off and a reset would leave no admin with every permission (*) who can sign in. Have the remaining admin change their password first, or make one more admin."
	lastAdminOwnResetDetail = "The built-in admin account is off and resetting your own password would leave no admin with every permission (*) who can sign in. Change it on the Account page instead."
)

// BuiltinAdminOff says whether the account at this address is the chart's admin account (isChartAdmin, the address as
// written) and admin.enabled is false: it gets in by no way then.
func BuiltinAdminOff(cfg config.Config, email string) bool {
	return cfg.AdminTurnedOff() && isChartAdmin(cfg, email)
}

// refusesTurnedOffAdmin says whether the password form refuses the account because it is the built-in admin turned
// off. A refusal spends one hash check against the dummy hash, as a wrong password does.
func (h *AuthHandler) refusesTurnedOffAdmin(password string, user *model.User) bool {
	if !BuiltinAdminOff(h.cfg, user.Email) {
		return false
	}
	h.checkPassword(password, h.dummyPasswordHash())
	return true
}

// AdminRule is which admins count while the built-in admin is off; nil while it is on, when no change is checked.
func AdminRule(cfg config.Config) *repository.AdminRule {
	if !cfg.AdminTurnedOff() {
		return nil
	}
	rule := &repository.AdminRule{BuiltinEmail: cfg.DefaultAdminEmail, PasswordLogin: cfg.PasswordLogin == "on", Grants: grantsAdminRole}
	if cfg.OIDC.Enabled {
		rule.SSOIssuer = cfg.OIDC.IssuerURL
	}
	return rule
}

// refuseLastAdmin answers a change that would leave no usable admin.
func refuseLastAdmin(w http.ResponseWriter) {
	response.JSON(w, http.StatusConflict, map[string]string{"detail": lastAdminDetail, "code": model.BulkRoleFailedLast})
}

// userAnswer is the account as the admin pages read it.
func (h *AuthHandler) userAnswer(u *model.User) model.UserResponse {
	resp := u.ToResponse()
	h.tempFields(&resp, u)
	resp.BuiltinAdminOff = BuiltinAdminOff(h.cfg, u.Email)
	return resp
}

// adminsLeft counts the usable admins for an answer; nil while the built-in admin is on or when they could not be
// counted, which the change the answer is about does not depend on.
func adminsLeft(ctx context.Context, repo *repository.Repository, rule *repository.AdminRule) *model.AdminsLeft {
	if rule == nil {
		return nil
	}
	n, err := repo.UsableAdmins(ctx, *rule)
	if err != nil {
		slog.Warn("usable admins not counted", "error", err)
		return nil
	}
	return &model.AdminsLeft{RemainingAdmins: n.Full, LatestAdminSSOLogin: n.LatestSSOLogin}
}

// grantsAdminRole says whether a global role's permissions let its holder make another account an admin again
// (admin.users.update, as a token made from the role would hold it).
func grantsAdminRole(permissions []string) bool {
	matrix := auth.PermissionMatrix{"*": globalPermissions(permissions)}
	return matrix.HasForCluster("admin.users.update", "*")
}
