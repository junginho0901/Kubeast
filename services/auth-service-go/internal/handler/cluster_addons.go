package handler

import (
	"errors"
	"net/http"
	"slices"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

const clusterAddonAction = "user.cluster_addon.set"

type setClusterAddonsRequest struct {
	// Addons replaces the grant's list; [] removes all. Required, so that a body without it removes nothing.
	Addons []string `json:"addons"`
}

var errAddonGrantLimited = errors.New("addons are not given on a grant limited to namespaces")

// refuseAddons answers a refused or failed addon change with a fixed code.
func refuseAddons(w http.ResponseWriter, status int, code, detail string) {
	response.JSON(w, status, map[string]any{"detail": detail, "code": code})
}

// SetUserClusterAddons sets the permission sets added on top of the user's role on a cluster. It changes nothing else of
// the grant: the role, its end and the access request behind it stay. Adding takes what the sets give, held on the whole
// cluster, and a grant on the whole cluster; removing takes neither, so that taking access away waits for nobody.
func (h *AuthHandler) SetUserClusterAddons(w http.ResponseWriter, r *http.Request) {
	payload, ok := h.requireClusterRoleAdmin(w, r)
	if !ok {
		return
	}
	userID := chi.URLParam(r, "user_id")
	clusterID := chi.URLParam(r, "cluster_id")

	var req setClusterAddonsRequest
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}
	if req.Addons == nil {
		response.Error(w, http.StatusBadRequest, "Invalid request body: addons required")
		return
	}
	addons := slices.Compact(slices.Sorted(slices.Values(req.Addons)))
	if addons == nil {
		addons = []string{}
	}
	for _, name := range addons {
		if _, known := model.AddonKeys(name); !known {
			refuseAddons(w, http.StatusBadRequest, "unknown_addon", "Unknown addon")
			return
		}
	}
	after := map[string]any{"addons": addons}
	if h.refuseOwnClusterAccess(w, r, clusterAddonAction, payload, userID, clusterID, after) {
		return
	}
	target, err := h.repo.GetUserByID(r.Context(), userID)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if target == nil {
		response.Error(w, http.StatusNotFound, "User not found")
		return
	}
	if err := h.globalCeiling(r.Context(), payload, target); err != nil {
		if !errors.Is(err, errCeiling) {
			response.InternalError(w, r, err)
			return
		}
		h.auditClusterRole(r, clusterAddonAction, payload, userID, target.Email, clusterID, after, err)
		refuseAddons(w, http.StatusForbidden, "permission_ceiling", "This account holds permissions you do not")
		return
	}

	var missing []string
	before, changed, err := h.repo.SetUserClusterAddonsEndingTokens(r.Context(), userID, clusterID, addons,
		func(namespaces, stored []string) error {
			var limited bool
			missing, limited = missingForAddons(payload, clusterID, namespaces, stored, addons)
			if len(missing) > 0 {
				return ceilingError(missing)
			}
			if limited {
				return errAddonGrantLimited
			}
			return nil
		})
	if errors.Is(err, repository.ErrNoClusterGrant) {
		refuseAddons(w, http.StatusNotFound, "grant_not_found", "No such grant")
		return
	}
	if before == nil {
		before = []string{}
	}
	was := map[string]any{"addons": before}
	if err != nil || changed {
		h.auditClusterAccess(r, clusterAddonAction, payload, userID, target.Email, clusterID, was, after, err)
	}
	switch {
	case errors.Is(err, errCeiling):
		response.JSON(w, http.StatusForbidden, map[string]any{
			"detail": "You cannot add what you do not hold on the whole cluster", "code": "permission_ceiling", "missing": missing})
	case errors.Is(err, errAddonGrantLimited):
		refuseAddons(w, http.StatusConflict, "grant_namespace_limited", "The grant is limited to namespaces")
	case err != nil:
		response.InternalError(w, r, err)
	default:
		response.JSON(w, http.StatusOK, map[string]any{"cluster_id": clusterID, "addons": addons})
	}
}

// missingForAddons judges a change from stored to want on a grant limited to namespaces (none = the whole cluster): for
// the names it adds, what the actor does not hold of them on the whole cluster, and whether the grant is limited. A
// change that adds no name is judged by neither.
func missingForAddons(actor auth.TokenPayload, clusterID string, namespaces, stored, want []string) (missing []string, limited bool) {
	var keys []string
	adds := false
	for _, name := range want {
		if !slices.Contains(stored, name) {
			k, _ := model.AddonKeys(name)
			keys, adds = append(keys, k...), true
		}
	}
	if !adds {
		return nil, false
	}
	missing = missingPermissions(actor, keys, clusterID)
	if len(missingNamespaces(actor, clusterID, nil)) > 0 {
		missing = append(missing, "the whole cluster")
	}
	return missing, len(namespaces) > 0
}
