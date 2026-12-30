package handler

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// pendingRole is the role of an account nobody has approved yet.
const pendingRole = "Pending"

// Administration asks for a recent proof where it opens a way into another account or hands out an admin permission.

// formAccount says whether the password form takes the account: whoever sets its password can sign in as it.
func formAccount(cfg config.Config, user *model.User) bool {
	return SignsInWithPassword(cfg, user) && passwordLoginAllowed(cfg, user.Email)
}

// newFormAccount is formAccount of an account about to be created with a password.
func newFormAccount(cfg config.Config, email string) bool {
	return formAccount(cfg, &model.User{Email: email, AuthSource: model.AuthSourcePassword})
}

// holdsAdminPermission says whether the list carries a permission of the admin screens ("*" or "admin.…").
func holdsAdminPermission(perms []string) bool {
	return slices.ContainsFunc(perms, isGlobalPermission)
}

// addsAdminPermission says whether next carries an admin permission that old does not give.
func addsAdminPermission(old, next []string) bool {
	return slices.ContainsFunc(next, func(p string) bool { return isGlobalPermission(p) && !auth.MatchAny(old, p) })
}

// roleChangeAsks says whether moving target to role asks for a recent proof: it raises the account to admin
// permissions, or it approves a waiting account that signs in by the form.
func roleChangeAsks(ctx context.Context, cfg config.Config, repo *repository.Repository, target *model.User, role *model.RoleWithPermissions) (bool, error) {
	if target.RoleName == pendingRole && role.Name != pendingRole && formAccount(cfg, target) {
		return true, nil
	}
	if !holdsAdminPermission(role.Permissions) {
		return false, nil
	}
	old, err := repo.GetPermissionsByRoleID(ctx, target.RoleID)
	if err != nil {
		return false, err
	}
	return addsAdminPermission(old, role.Permissions), nil
}

// askAdminRecentSignIn is askRecentSignIn for an administrator's request: it reads the actor's row only when the proof
// is old, and when it refuses it also writes ev as a failure. It reports true when the request was answered.
func askAdminRecentSignIn(w http.ResponseWriter, r *http.Request, cfg config.Config, repo *repository.Repository, store audit.Store, payload auth.TokenPayload, ev auditEvent) bool {
	if recentlyProved(payload.ProvedAt, time.Now(), cfg.RecentSignInMinutes) {
		return false
	}
	actor, err := repo.GetUserByID(r.Context(), payload.UserID)
	if err != nil {
		response.InternalError(w, r, err)
		return true
	}
	if actor == nil {
		actor = &model.User{}
	}
	if !askRecentSignIn(w, r, cfg, repo, payload, actor) {
		return false
	}
	ev.err = errors.New(recentSignInRequired)
	writeAudit(store, r, payload, ev)
	return true
}

func (h *AuthHandler) askAdmin(w http.ResponseWriter, r *http.Request, payload auth.TokenPayload, ev auditEvent) bool {
	return askAdminRecentSignIn(w, r, h.cfg, h.repo, h.auditStore, payload, ev)
}

// provedIf is provedAfter for a change that asked for the proof.
func provedIf(asked bool, payload auth.TokenPayload, fields map[string]any) map[string]any {
	if !asked {
		return fields
	}
	return provedAfter(payload, fields)
}
