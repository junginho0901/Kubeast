package handler

import (
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"slices"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// Per-cluster role grants (step 08). These let an admin give a user a role on a
// specific cluster (deny-by-default: no grant = no access). Grants take effect
// on the user's NEXT token issuance (re-login) — userGrants reads
// user_cluster_roles at login. All require admin.users.update.
//
// Mounted under the existing admin-users group:
//   GET    /auth/admin/users/{user_id}/cluster-roles            { clusterID: roleName }
//   GET    /auth/admin/users/{user_id}/cluster-grants           [{cluster_id, role, namespaces?, expires_at?}]
//   PUT    /auth/admin/users/{user_id}/cluster-roles/{cluster_id}   { "role": "Read", "namespaces": ["web", "api"] }
//   DELETE /auth/admin/users/{user_id}/cluster-roles/{cluster_id}
//   PUT    /auth/admin/users/{user_id}/cluster-addons/{cluster_id}  { "addons": ["dashboard-write"] } (cluster_addons.go)

type setClusterRoleRequest struct {
	Role string `json:"role"` // role name, e.g. "Admin" / "Read"
	// Namespaces limits the grant to these namespaces (at most
	// maxGrantNamespaces); empty = the whole cluster, as before.
	Namespaces []string `json:"namespaces"`
}

// GetUserClusterRoles returns the user's grants as { clusterID: roleName }.
func (h *AuthHandler) GetUserClusterRoles(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireClusterRoleAdmin(w, r); !ok {
		return
	}
	userID := chi.URLParam(r, "user_id")

	target, err := h.repo.GetUserByID(r.Context(), userID)
	if err != nil || target == nil {
		response.Error(w, http.StatusNotFound, "User not found")
		return
	}
	roles, err := h.repo.ListUserClusterRoleNames(r.Context(), userID)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, roles)
}

// GetUserClusterGrants returns the user's active grants with their namespace
// scope and expiry — what the grant editor shows and edits (GetUserClusterRoles
// keeps the {clusterID: roleName} shape other screens read).
func (h *AuthHandler) GetUserClusterGrants(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireClusterRoleAdmin(w, r); !ok {
		return
	}
	userID := chi.URLParam(r, "user_id")
	target, err := h.repo.GetUserByID(r.Context(), userID)
	if err != nil || target == nil {
		response.Error(w, http.StatusNotFound, "User not found")
		return
	}
	grants, err := h.repo.ListUserClusterGrants(r.Context(), userID)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, grants)
}

// GetClusterUserRoles returns the per-cluster access list for one cluster: every
// user that has a grant on it and their role (the inverse of GetUserClusterRoles,
// for the cluster-management "who has access" modal).
func (h *AuthHandler) GetClusterUserRoles(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireClusterRoleAdmin(w, r); !ok {
		return
	}
	clusterID := chi.URLParam(r, "cluster_id")
	rows, err := h.repo.ListClusterUserRoles(r.Context(), clusterID)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, rows)
}

// SetUserClusterRole grants (or re-grants) a role to the user on a cluster.
func (h *AuthHandler) SetUserClusterRole(w http.ResponseWriter, r *http.Request) {
	payload, ok := h.requireClusterRoleAdmin(w, r)
	if !ok {
		return
	}
	userID := chi.URLParam(r, "user_id")
	clusterID := chi.URLParam(r, "cluster_id")

	var req setClusterRoleRequest
	err := jsonbody.Decode(r.Body, &req)
	if jsonbody.Refused(err) {
		response.Error(w, http.StatusBadRequest, "Invalid request body: "+err.Error())
		return
	}
	if err != nil || req.Role == "" {
		response.Error(w, http.StatusBadRequest, "Invalid request body: role required")
		return
	}
	if h.refuseOwnClusterAccess(w, r, "user.cluster_role.set", payload, userID, clusterID, map[string]any{"role": req.Role}) {
		return
	}

	target, err := h.repo.GetUserByID(r.Context(), userID)
	if err != nil || target == nil {
		response.Error(w, http.StatusNotFound, "User not found")
		return
	}
	if h.refuseWiderGrant(w, r, "user.cluster_role.set", payload, target, clusterID, map[string]any{"role": req.Role}) {
		return
	}
	role, err := h.repo.GetRoleByName(r.Context(), req.Role)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if role == nil {
		response.Error(w, http.StatusBadRequest, "Unknown role: "+req.Role)
		return
	}
	namespaces, err := normalizeNamespaces(req.Namespaces)
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	after := map[string]any{"role": req.Role}
	if len(namespaces) > 0 {
		after["namespaces"] = namespaces
	}
	// A role sharing another role's group is not given any more; grants already stored stay.
	shared, err := sharedGroupOf(r.Context(), h.repo, role.ID)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if shared != nil {
		h.auditClusterRole(r, "user.cluster_role.set", payload, userID, target.Email, clusterID, after, shared)
		refuseSharedGroupRole(w, shared)
		return
	}
	if err := h.chartBoundGrantCeiling(payload, role.Name, clusterID); err != nil {
		h.auditClusterRole(r, "user.cluster_role.set", payload, userID, target.Email, clusterID, after, err)
		response.Error(w, http.StatusForbidden, err.Error())
		return
	}
	// Ceiling: the grantor must hold everything the role gives on this cluster,
	// and may not reach beyond their own namespaces there.
	if missing := missingPermissions(payload, role.Permissions, clusterID); len(missing) > 0 {
		err := ceilingError(missing)
		h.auditClusterRole(r, "user.cluster_role.set", payload, userID, target.Email, clusterID, after, err)
		response.Error(w, http.StatusForbidden, err.Error())
		return
	}
	if missing := missingNamespaces(payload, clusterID, namespaces); len(missing) > 0 {
		err := ceilingNamespacesError(missing)
		h.auditClusterRole(r, "user.cluster_role.set", payload, userID, target.Email, clusterID, after, err)
		response.Error(w, http.StatusForbidden, err.Error())
		return
	}

	change, setErr := h.repo.SetUserClusterRoleEndingTokens(r.Context(), userID, clusterID, role.ID, namespaces)
	h.auditClusterRoleChange(r, "user.cluster_role.set", payload, userID, target.Email, clusterID, change, after, setErr)
	// Which row the grant points at is gone: the cluster, or the user or role deleted since it was read above.
	switch repository.ForeignKeyConstraint(setErr) {
	case "user_cluster_roles_cluster_id_fkey":
		response.Error(w, http.StatusNotFound, "Unknown cluster: "+clusterID)
		return
	case "user_cluster_roles_user_id_fkey":
		response.Error(w, http.StatusNotFound, "User not found")
		return
	case "user_cluster_roles_role_id_fkey":
		response.Error(w, http.StatusBadRequest, "Unknown role: "+req.Role)
		return
	}
	if setErr != nil {
		response.InternalError(w, r, setErr)
		return
	}
	// A direct grant is permanent: an approved access request behind the old
	// grant is over.
	h.endApprovedRequests(r, userID, clusterID, repository.EndReasonSuperseded)
	response.JSON(w, http.StatusOK, map[string]any{"cluster_id": clusterID, "role": req.Role, "namespaces": namespaces, "addons": append([]string{}, change.After...)})
}

// DeleteUserClusterRole revokes the user's access to a cluster.
func (h *AuthHandler) DeleteUserClusterRole(w http.ResponseWriter, r *http.Request) {
	payload, ok := h.requireClusterRoleAdmin(w, r)
	if !ok {
		return
	}
	userID := chi.URLParam(r, "user_id")
	clusterID := chi.URLParam(r, "cluster_id")
	if h.refuseOwnClusterAccess(w, r, "user.cluster_role.unset", payload, userID, clusterID, nil) {
		return
	}

	target, err := h.repo.GetUserByID(r.Context(), userID)
	if err != nil || target == nil {
		response.Error(w, http.StatusNotFound, "User not found")
		return
	}
	if h.refuseWiderGrant(w, r, "user.cluster_role.unset", payload, target, clusterID, nil) {
		return
	}

	existed, addons, delErr := h.repo.DeleteUserClusterRoleEndingTokens(r.Context(), userID, clusterID)
	h.auditClusterRoleChange(r, "user.cluster_role.unset", payload, userID, target.Email, clusterID, repository.AddonChange{Before: addons}, nil, delErr)
	if delErr != nil {
		response.InternalError(w, r, delErr)
		return
	}
	if existed {
		h.endApprovedRequests(r, userID, clusterID, repository.EndReasonRevoked)
	}
	if !existed {
		response.Error(w, http.StatusNotFound, "No such grant")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// chartBoundGrantCeiling keeps a role the chart binds (auth.impersonation.customRoles) to whoever acts as cluster-admin
// on clusterID already, a global admin or an Admin there not limited to namespaces: its holders get ClusterRoles no
// permission key describes, so the key ceiling cannot compare them. Read, Write and Admin, which the chart binds only
// for grants limited to namespaces, keep the key ceiling. A refusal wraps errCeiling.
func (h *AuthHandler) chartBoundGrantCeiling(actor auth.TokenPayload, role, clusterID string) error {
	slug := auth.RoleGroupSlug(role)
	if builtinSlug(slug) || !h.chartBinds(slug) {
		return nil
	}
	if _, groups := actor.Impersonation(clusterID); slices.Contains(groups, auth.GroupAdmin) {
		return nil
	}
	return fmt.Errorf("%w: the chart binds kubeast:role:%s on the clusters (auth.impersonation.customRoles) to ClusterRoles no permission key describes. Only a global admin or an Admin of cluster %s not limited to namespaces can give role %s", errCeiling, slug, clusterID, role)
}

// chartBinds: the chart binds group kubeast:role:<slug> (IMPERSONATION_CUSTOM_ROLES).
func (h *AuthHandler) chartBinds(slug string) bool {
	for _, name := range h.cfg.ImpersonationCustomRoles {
		if auth.RoleGroupSlug(name) == slug {
			return true
		}
	}
	return false
}

// refuseOwnClusterAccess stops a change to the caller's own cluster access, as a change of one's own role is: the
// change would end the caller's sessions (the token carries the old matrix) and an access request is the way to
// change one's own access.
func (h *AuthHandler) refuseOwnClusterAccess(w http.ResponseWriter, r *http.Request, action string, payload auth.TokenPayload, userID, clusterID string, after map[string]any) bool {
	if userID != payload.UserID {
		return false
	}
	err := errors.New("cannot change your own cluster access")
	h.auditClusterRole(r, action, payload, userID, payload.Email, clusterID, after, err)
	response.Error(w, http.StatusForbidden, "Cannot change your own cluster access")
	return true
}

// refuseWiderGrant answers a change to the grant of an account out of reach
// (globalCeiling) with 403 and a failure row naming the cluster, and says whether
// it answered.
func (h *AuthHandler) refuseWiderGrant(w http.ResponseWriter, r *http.Request, action string, actor auth.TokenPayload, target *model.User, clusterID string, after map[string]any) bool {
	err := h.globalCeiling(r.Context(), actor, target)
	if err == nil {
		return false
	}
	if !errors.Is(err, errCeiling) {
		response.InternalError(w, r, err)
		return true
	}
	h.auditClusterRole(r, action, actor, target.ID, target.Email, clusterID, after, err)
	response.Error(w, http.StatusForbidden, err.Error())
	return true
}

// endApprovedRequests closes the approved access requests behind the user's
// grant on clusterID after an admin changed or revoked it by hand.
func (h *AuthHandler) endApprovedRequests(r *http.Request, userID, clusterID, reason string) {
	if _, err := h.repo.EndApprovedRequests(r.Context(), userID, clusterID, reason, time.Now()); err != nil {
		slog.Warn("cluster role: closing access requests failed", "user", userID, "cluster", clusterID, "err", err)
	}
}

// requireClusterRoleAdmin gates the cluster-role endpoints on admin.users.update.
func (h *AuthHandler) requireClusterRoleAdmin(w http.ResponseWriter, r *http.Request) (auth.TokenPayload, bool) {
	return requirePerm(h.auditStore, w, r, "admin.users.update")
}

// auditClusterRole records a user.cluster_role.set/.unset or user.cluster_addon.set entry with the cluster scoped on the
// record. Best-effort: a failed write never blocks the response.
func (h *AuthHandler) auditClusterRole(r *http.Request, action string, actor auth.TokenPayload, userID, targetEmail, clusterID string, after map[string]any, opErr error) {
	h.auditClusterAccess(r, action, actor, userID, targetEmail, clusterID, nil, after, opErr)
}

// auditClusterRoleChange is auditClusterRole for a write of a grant: after.addons names the addons the grant still holds,
// before.addons those the write removed.
func (h *AuthHandler) auditClusterRoleChange(r *http.Request, action string, actor auth.TokenPayload, userID, targetEmail, clusterID string,
	change repository.AddonChange, after map[string]any, opErr error) {
	var before map[string]any
	if opErr == nil && len(change.After) > 0 {
		after = maps.Clone(after)
		if after == nil {
			after = map[string]any{}
		}
		after["addons"] = change.After
	}
	if opErr == nil && len(change.Before) > 0 && len(change.After) == 0 {
		before = map[string]any{"addons": change.Before}
	}
	h.auditClusterAccess(r, action, actor, userID, targetEmail, clusterID, before, after, opErr)
}

func (h *AuthHandler) auditClusterAccess(r *http.Request, action string, actor auth.TokenPayload, userID, targetEmail, clusterID string, before, after map[string]any, opErr error) {
	rec := audit.FromHTTPRequest(r)
	rec.Service = audit.ServiceAuth
	rec.Action = action
	rec.TargetType = "user"
	rec.TargetID = userID
	rec.TargetEmail = targetEmail
	rec.Cluster = clusterID
	rec.ActorUserID = actor.UserID
	rec.ActorEmail = actor.Email
	if before != nil {
		rec.Before = audit.MustJSON(before)
	}
	if after != nil {
		rec.After = audit.MustJSON(after)
	}
	if opErr != nil {
		rec.Result = audit.ResultFailure
		rec.Error = opErr.Error()
	}
	if _, err := h.auditStore.Write(r.Context(), rec); err != nil {
		// Best-effort: log and move on (audit must not abort the operation).
		slog.Error("failed to create audit log", "error", err, "action", action)
	}
}
