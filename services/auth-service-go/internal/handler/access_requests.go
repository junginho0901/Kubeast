package handler

import (
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// Access requests: temporary per-cluster role grants.
//
// A user who already reaches a cluster asks for a higher role on it for a
// bounded time with a reason; a user holding admin.users.update (the same
// permission a direct grant needs) approves or rejects — never their own
// request. An approval writes a temporary grant (user_cluster_roles.expires_at)
// and revokes the requester's tokens, so the next request signs them in again
// with the role; the sweeper (internal/accessrequests) reverts the grant when
// the time passes. Off unless ACCESS_REQUESTS_ENABLED.
//
//   GET    /api/v1/auth/access-requests/config
//   POST   /api/v1/auth/access-requests
//   GET    /api/v1/auth/access-requests                      (own)
//   DELETE /api/v1/auth/access-requests/{id}                 (own, pending)
//   GET    /api/v1/auth/admin/access-requests?status=&q=&limit=&offset=
//   POST   /api/v1/auth/admin/access-requests/{id}/approve   { "note": "" }
//   POST   /api/v1/auth/admin/access-requests/{id}/reject    { "note": "" }

// Audit actions (docs/audit-log-plan.md §5-2).
const (
	auditAccessRequestCreate  = "access.request.create"
	auditAccessRequestCancel  = "access.request.cancel"
	auditAccessRequestApprove = "access.request.approve"
	auditAccessRequestReject  = "access.request.reject"
)

type accessRequestsConfigResponse struct {
	Enabled  bool     `json:"enabled"`
	MaxHours int      `json:"max_hours"`
	Roles    []string `json:"roles"`
	HelpText string   `json:"help_text,omitempty"`
	HelpURL  string   `json:"help_url,omitempty"`
}

// AccessRequestsConfig tells the UI whether to offer requests and within what
// bounds, and where a user with no cluster asks for one (chart
// auth.accessHelp; a URL that is not http(s) is dropped).
func (h *AuthHandler) AccessRequestsConfig(w http.ResponseWriter, r *http.Request) {
	cfg := h.cfg.AccessRequests
	roles := make([]string, 0, len(cfg.Roles))
	for _, role := range cfg.Roles {
		if role = strings.TrimSpace(role); role != "" {
			roles = append(roles, role)
		}
	}
	helpURL := strings.TrimSpace(cfg.HelpURL)
	if u, err := url.Parse(helpURL); err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		helpURL = ""
	}
	response.JSON(w, http.StatusOK, accessRequestsConfigResponse{
		Enabled: cfg.Enabled, MaxHours: cfg.MaxHours, Roles: roles,
		HelpText: strings.TrimSpace(cfg.HelpText), HelpURL: helpURL,
	})
}

// CreateAccessRequest files a request for the signed-in user.
func (h *AuthHandler) CreateAccessRequest(w http.ResponseWriter, r *http.Request) {
	payload, ok := auth.FromContext(r.Context())
	if !ok {
		response.Error(w, http.StatusUnauthorized, "Unauthorized")
		return
	}
	if !h.cfg.AccessRequests.Enabled {
		response.Error(w, http.StatusNotFound, "Access requests are disabled")
		return
	}
	var in accessRequestInput
	if err := jsonbody.Decode(r.Body, &in); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}
	in.Reason = strings.TrimSpace(in.Reason)
	if err := validateAccessRequestInput(in, h.cfg.AccessRequests); err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	// the listed role's own name: a built-in listed in other capitals is the built-in
	in.Role, _ = requestedRole(in.Role, h.cfg.AccessRequests.Roles)
	ctx := r.Context()

	// Escalation only: the user must already hold a role on the cluster.
	grant, err := h.repo.GetUserClusterGrant(ctx, payload.UserID, in.ClusterID)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if grant == nil {
		self := &repository.AccessRequest{UserID: payload.UserID, UserEmail: payload.Email, ClusterID: in.ClusterID, Role: in.Role}
		h.auditAccessRequest(r, auditAccessRequestCreate, payload, self, map[string]any{"role": in.Role}, errors.New("no grant on the cluster"))
		response.Error(w, http.StatusForbidden, "You have no access to this cluster to escalate; ask an admin for a grant first")
		return
	}
	if grant.Role == in.Role {
		response.Error(w, http.StatusBadRequest, "You already hold this role on the cluster")
		return
	}
	role, err := h.repo.GetRoleByName(ctx, in.Role)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if role == nil {
		response.Error(w, http.StatusBadRequest, "Unknown role: "+in.Role)
		return
	}
	ceiling, err := h.repo.GetRoleByName(ctx, accessRequestCeilingRole)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if ceiling == nil {
		response.InternalError(w, r, errors.New("access requests: ceiling role "+accessRequestCeilingRole+" missing"))
		return
	}
	if uncovered := uncoveredPermissions(role.Permissions, ceiling.Permissions); len(uncovered) > 0 {
		response.Error(w, http.StatusBadRequest, "Role "+role.Name+" exceeds the "+accessRequestCeilingRole+" ceiling: "+strings.Join(uncovered, ", "))
		return
	}
	pending, err := h.repo.HasPendingAccessRequest(ctx, payload.UserID, in.ClusterID)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if pending {
		response.Error(w, http.StatusConflict, "You already have a pending request on this cluster")
		return
	}

	namespaces, _ := normalizeNamespaces(in.Namespaces) // validated above
	if err := requestWithinGrant(grant, namespaces); err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	id := uuid.New().String()
	createErr := h.repo.CreateAccessRequest(ctx, id, payload.UserID, in.ClusterID, role.ID, in.DurationMinutes, in.Reason, namespaces)
	target := &repository.AccessRequest{ID: id, UserID: payload.UserID, UserEmail: payload.Email, ClusterID: in.ClusterID, Role: role.Name}
	createAfter := map[string]any{
		"request_id": id, "role": role.Name, "current_role": grant.Role,
		"duration_minutes": in.DurationMinutes, "reason": in.Reason,
	}
	if len(namespaces) > 0 {
		createAfter["namespaces"] = namespaces
	}
	h.auditAccessRequest(r, auditAccessRequestCreate, payload, target, createAfter, createErr)
	if createErr != nil {
		if repository.IsForeignKeyViolation(createErr) {
			response.Error(w, http.StatusNotFound, "Unknown cluster: "+in.ClusterID)
			return
		}
		response.InternalError(w, r, createErr)
		return
	}
	created, err := h.repo.GetAccessRequest(ctx, id)
	if err != nil || created == nil {
		response.JSON(w, http.StatusCreated, map[string]string{"id": id, "status": repository.AccessRequestPending})
		return
	}
	response.JSON(w, http.StatusCreated, created)
}

// myAccessRequestsLimit is the page the user's own list answers without ?limit=.
const myAccessRequestsLimit = 50

// ListMyAccessRequests returns the signed-in user's requests, newest first:
// ?limit= (0–500; 0 lists none) and ?offset=. X-Kubeast-Total counts all of
// them, so the Settings page reaches the ones past a page.
func (h *AuthHandler) ListMyAccessRequests(w http.ResponseWriter, r *http.Request) {
	payload, ok := auth.FromContext(r.Context())
	if !ok {
		response.Error(w, http.StatusUnauthorized, "Unauthorized")
		return
	}
	f, err := myAccessRequestListFilter(r.URL.Query(), payload.UserID)
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	items := []repository.AccessRequest{}
	if f.Limit > 0 {
		if items, err = h.repo.ListAccessRequests(r.Context(), f); err != nil {
			response.InternalError(w, r, err)
			return
		}
	}
	total, err := h.repo.CountAccessRequests(r.Context(), f)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	w.Header().Set("X-Kubeast-Total", strconv.Itoa(total))
	response.JSON(w, http.StatusOK, items)
}

// myAccessRequestListFilter reads the signed-in user's list query: a page of
// that user's own requests, whatever else the query names.
func myAccessRequestListFilter(q url.Values, userID string) (repository.AccessRequestFilter, error) {
	f := repository.AccessRequestFilter{UserID: userID}
	var err error
	if f.Limit, err = boundedQueryInt(q, "limit", myAccessRequestsLimit, 0, 500); err != nil {
		return f, err
	}
	if f.Offset, err = boundedQueryInt(q, "offset", 0, 0, math.MaxInt32); err != nil {
		return f, err
	}
	return f, nil
}

// CancelAccessRequest withdraws the signed-in user's own pending request.
func (h *AuthHandler) CancelAccessRequest(w http.ResponseWriter, r *http.Request) {
	payload, ok := auth.FromContext(r.Context())
	if !ok {
		response.Error(w, http.StatusUnauthorized, "Unauthorized")
		return
	}
	id := chi.URLParam(r, "id")
	req, err := h.repo.GetAccessRequest(r.Context(), id)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if req == nil || req.UserID != payload.UserID {
		response.Error(w, http.StatusNotFound, "Access request not found")
		return
	}
	cancelErr := h.repo.CancelAccessRequest(r.Context(), id, payload.UserID, time.Now())
	h.auditAccessRequest(r, auditAccessRequestCancel, payload, req, map[string]any{"request_id": id, "role": req.Role}, cancelErr)
	if errors.Is(cancelErr, repository.ErrAccessRequestNotPending) {
		response.Error(w, http.StatusConflict, "Access request is "+req.Status)
		return
	}
	if cancelErr != nil {
		response.InternalError(w, r, cancelErr)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// adminAccessRequestsLimit is the page an admin list answers without ?limit=.
const adminAccessRequestsLimit = 200

// AdminListAccessRequests lists requests for reviewers, newest first:
// ?status= one status or "decided" (every one no longer pending), ?q= text
// in the requester, cluster, role, reason or decider, ?limit= (0–500; 0
// lists none) and ?offset=. X-Kubeast-Total counts every match.
func (h *AuthHandler) AdminListAccessRequests(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireClusterRoleAdmin(w, r); !ok {
		return
	}
	f, err := accessRequestListFilter(r.URL.Query())
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	items := []repository.AccessRequest{}
	if f.Limit > 0 {
		if items, err = h.repo.ListAccessRequests(r.Context(), f); err != nil {
			response.InternalError(w, r, err)
			return
		}
	}
	total, err := h.repo.CountAccessRequests(r.Context(), f)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	w.Header().Set("X-Kubeast-Total", strconv.Itoa(total))
	response.JSON(w, http.StatusOK, items)
}

// accessRequestListFilter reads the admin list's query.
func accessRequestListFilter(q url.Values) (repository.AccessRequestFilter, error) {
	f := repository.AccessRequestFilter{Status: strings.TrimSpace(q.Get("status")), Query: strings.TrimSpace(q.Get("q")), Limit: adminAccessRequestsLimit}
	var err error
	if f.Limit, err = boundedQueryInt(q, "limit", adminAccessRequestsLimit, 0, 500); err != nil {
		return f, err
	}
	if f.Offset, err = boundedQueryInt(q, "offset", 0, 0, math.MaxInt32); err != nil {
		return f, err
	}
	return f, nil
}

// boundedQueryInt reads an integer parameter within [lo, hi], def when absent.
func boundedQueryInt(q url.Values, name string, def, lo, hi int) (int, error) {
	raw := strings.TrimSpace(q.Get(name))
	if raw == "" {
		return def, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < lo || n > hi {
		return 0, fmt.Errorf("%s must be a whole number from %d to %d", name, lo, hi)
	}
	return n, nil
}

type accessRequestDecision struct {
	Note string `json:"note"`
}

// AdminApproveAccessRequest grants the requested role for the requested time.
func (h *AuthHandler) AdminApproveAccessRequest(w http.ResponseWriter, r *http.Request) {
	h.decideAccessRequest(w, r, true)
}

// AdminRejectAccessRequest refuses a pending request.
func (h *AuthHandler) AdminRejectAccessRequest(w http.ResponseWriter, r *http.Request) {
	h.decideAccessRequest(w, r, false)
}

func (h *AuthHandler) decideAccessRequest(w http.ResponseWriter, r *http.Request, approve bool) {
	payload, ok := h.requireClusterRoleAdmin(w, r)
	if !ok {
		return
	}
	action := auditAccessRequestReject
	if approve {
		action = auditAccessRequestApprove
	}
	ctx := r.Context()
	id := chi.URLParam(r, "id")
	req, err := h.repo.GetAccessRequest(ctx, id)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if req == nil {
		response.Error(w, http.StatusNotFound, "Access request not found")
		return
	}
	var in accessRequestDecision
	if r.Body != nil && r.ContentLength != 0 {
		if err := jsonbody.Decode(r.Body, &in); err != nil {
			response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
			return
		}
	}
	in.Note = strings.TrimSpace(in.Note)
	if msg := textTooLong("note", in.Note, accessRequestReasonMax); msg != "" {
		response.Error(w, http.StatusBadRequest, msg)
		return
	}
	if req.Status != repository.AccessRequestPending {
		response.Error(w, http.StatusConflict, "Access request is "+req.Status)
		return
	}
	if err := canDecideAccessRequest(payload, req); err != nil {
		h.auditAccessRequest(r, action, payload, req, map[string]any{"request_id": id, "role": req.Role}, err)
		response.Error(w, http.StatusForbidden, err.Error())
		return
	}

	after := map[string]any{
		"request_id": id, "role": req.Role, "duration_minutes": req.DurationMinutes, "reason": req.Reason,
	}
	if len(req.Namespaces) > 0 {
		after["namespaces"] = req.Namespaces
	}
	if in.Note != "" {
		after["note"] = in.Note
	}
	now := time.Now()
	if !approve {
		rejectErr := h.repo.RejectAccessRequest(ctx, id, payload.UserID, in.Note, now)
		h.auditAccessRequest(r, action, payload, req, after, rejectErr)
		if errors.Is(rejectErr, repository.ErrAccessRequestNotPending) {
			response.Error(w, http.StatusConflict, "Access request is no longer pending")
			return
		}
		if rejectErr != nil {
			response.InternalError(w, r, rejectErr)
			return
		}
		h.respondAccessRequest(w, r, id)
		return
	}

	// A role sharing another role's group is not given any more, by a grant or an approval.
	shared, err := sharedGroupOf(ctx, h.repo, req.RoleID)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if shared != nil {
		h.auditAccessRequest(r, action, payload, req, after, shared)
		refuseSharedGroupRole(w, shared)
		return
	}
	if err := h.chartBoundGrantCeiling(payload, req.Role, req.ClusterID); err != nil {
		h.auditAccessRequest(r, action, payload, req, after, err)
		response.Error(w, http.StatusForbidden, err.Error())
		return
	}
	// Ceiling, as for a direct grant: the approver must hold everything the
	// role gives on this cluster.
	perms, err := h.repo.GetPermissionsByRoleID(ctx, req.RoleID)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if missing := missingPermissions(payload, perms, req.ClusterID); len(missing) > 0 {
		err := ceilingError(missing)
		h.auditAccessRequest(r, action, payload, req, after, err)
		response.Error(w, http.StatusForbidden, err.Error())
		return
	}
	if missing := missingNamespaces(payload, req.ClusterID, req.Namespaces); len(missing) > 0 {
		err := ceilingNamespacesError(missing)
		h.auditAccessRequest(r, action, payload, req, after, err)
		response.Error(w, http.StatusForbidden, err.Error())
		return
	}
	expiresAt, approveErr := h.repo.ApproveAccessRequest(ctx, id, payload.UserID, in.Note, now)
	if approveErr == nil {
		after["expires_at"] = expiresAt.UTC().Format(time.RFC3339)
	}
	h.auditAccessRequest(r, action, payload, req, after, approveErr)
	if errors.Is(approveErr, repository.ErrAccessRequestNotPending) {
		response.Error(w, http.StatusConflict, "Access request is no longer pending")
		return
	}
	if approveErr != nil {
		response.InternalError(w, r, approveErr)
		return
	}
	h.respondAccessRequest(w, r, id)
}

func (h *AuthHandler) respondAccessRequest(w http.ResponseWriter, r *http.Request, id string) {
	req, err := h.repo.GetAccessRequest(r.Context(), id)
	if err != nil || req == nil {
		response.JSON(w, http.StatusOK, map[string]string{"id": id})
		return
	}
	response.JSON(w, http.StatusOK, req)
}

// auditAccessRequest writes one row scoped to the request's cluster, the
// requester as target. Best-effort: a failed write never blocks the response.
func (h *AuthHandler) auditAccessRequest(r *http.Request, action string, actor auth.TokenPayload, req *repository.AccessRequest, after map[string]any, opErr error) {
	rec := audit.FromHTTPRequest(r)
	rec.Service = audit.ServiceAuth
	rec.Action = action
	rec.TargetType = "user"
	rec.TargetID = req.UserID
	rec.TargetEmail = req.UserEmail
	rec.Cluster = req.ClusterID
	rec.ActorUserID = actor.UserID
	rec.ActorEmail = actor.Email
	if after != nil {
		rec.After = audit.MustJSON(after)
	}
	if opErr != nil {
		rec.Result = audit.ResultFailure
		rec.Error = opErr.Error()
	}
	if _, err := h.auditStore.Write(r.Context(), rec); err != nil {
		slog.Error("failed to create audit log", "error", err, "action", action)
	}
}
