package handler

import (
	"context"
	"net/http"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/limits"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

const (
	ownerGrantsMaxBytes = 64 << 10
	ownerGrantsMaxUsers = 500
)

type ownerGrantsRequest struct {
	UserIDs []string `json:"user_ids"`
}

// ownerGrants is what the alert engine reads of a rule's owner: an owner that does not exist has exists false and
// nothing else.
type ownerGrants struct {
	Exists        bool        `json:"exists"`
	Pending       bool        `json:"pending"`
	DormantLocked bool        `json:"dormant_locked"`
	Grants        ownerAccess `json:"grants"`
}

type ownerAccess struct {
	Perms      auth.PermissionMatrix `json:"perms"`
	Namespaces map[string][]string   `json:"namespaces"`
}

// AlertEngineEnabled says whether Kubeast runs its own alert engine (alerting.mode c).
func (h *AuthHandler) AlertEngineEnabled() bool { return h.cfg.AlertingMode == "c" }

// OwnerGrants handles POST /auth/internal/owner-grants (behind the internal token; the gateway never routes
// /api/v1/auth/internal/): the current grants of the owners of alert rules, read as sign-in reads them. A user that
// could not be read fails the whole answer, so the engine never takes part of it for the whole.
func (h *AuthHandler) OwnerGrants(w http.ResponseWriter, r *http.Request) {
	var req ownerGrantsRequest
	if err := jsonbody.Decode(http.MaxBytesReader(w, r.Body, ownerGrantsMaxBytes), &req); err != nil {
		if limits.TooLarge(err) {
			response.Error(w, http.StatusRequestEntityTooLarge, limits.TooLargeDetail(ownerGrantsMaxBytes))
			return
		}
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("invalid body", err))
		return
	}
	if len(req.UserIDs) == 0 || len(req.UserIDs) > ownerGrantsMaxUsers {
		response.Error(w, http.StatusBadRequest, "user_ids takes 1 to 500 ids")
		return
	}
	answer, err := ownerGrantsOf(r.Context(), req.UserIDs, h.ownerByID, h.userGrants)
	if err != nil {
		response.Error(w, http.StatusServiceUnavailable, "owner grants unreadable")
		return
	}
	response.JSON(w, http.StatusOK, answer)
}

// ownerByID reads a rule's owner. The built-in admin turned off reads as a locked account: its rules go on and say
// their owner is locked.
func (h *AuthHandler) ownerByID(ctx context.Context, id string) (*model.User, error) {
	user, err := h.repo.GetUserByID(ctx, id)
	if err != nil || user == nil || user.DormantLockedAt != nil || !BuiltinAdminOff(h.cfg, user.Email) {
		return user, err
	}
	now := time.Now().UTC()
	user.DormantLockedAt = &now
	return user, nil
}

func ownerGrantsOf(ctx context.Context, ids []string,
	userByID func(context.Context, string) (*model.User, error),
	grantsOf func(context.Context, *model.User) ([]string, auth.TokenGrants, error),
) (map[string]ownerGrants, error) {
	out := make(map[string]ownerGrants, len(ids))
	for _, id := range ids {
		if _, done := out[id]; done {
			continue
		}
		user, err := userByID(ctx, id)
		if err != nil {
			return nil, err
		}
		if user == nil {
			out[id] = ownerGrants{}
			continue
		}
		_, grants, err := grantsOf(ctx, user)
		if err != nil {
			return nil, err
		}
		out[id] = ownerGrants{Exists: true, Pending: user.RoleName == "Pending", DormantLocked: user.DormantLockedAt != nil,
			Grants: ownerAccess{Perms: grants.Perms, Namespaces: grants.Namespaces}}
	}
	return out, nil
}
