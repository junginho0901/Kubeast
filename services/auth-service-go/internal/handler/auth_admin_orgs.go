package handler

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// --- Organization endpoints ---

// ListOrganizations handles GET /auth/organizations?type=team (public, no admin required)
func (h *AuthHandler) ListOrganizations(w http.ResponseWriter, r *http.Request) {
	orgType := r.URL.Query().Get("type")
	if orgType != "team" {
		response.Error(w, http.StatusBadRequest, "type must be team")
		return
	}
	orgs, err := h.repo.ListOrganizations(r.Context(), orgType)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, orgs)
}

// AdminCreateOrganization handles POST /auth/admin/organizations
func (h *AuthHandler) AdminCreateOrganization(w http.ResponseWriter, r *http.Request) {
	payload, ok := requirePerm(h.auditStore, w, r, "admin.organizations.create")
	if !ok {
		return
	}

	var req struct {
		Type string `json:"type"`
		Name string `json:"name"`
	}
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}
	if req.Type != "team" {
		response.Error(w, http.StatusBadRequest, "type must be team")
		return
	}
	if strings.TrimSpace(req.Name) == "" {
		response.Error(w, http.StatusBadRequest, "name required")
		return
	}
	if msg := nameTooLong("name", strings.TrimSpace(req.Name), nameMax); msg != "" {
		response.Error(w, http.StatusBadRequest, msg)
		return
	}

	org, err := h.repo.CreateOrganization(r.Context(), req.Type, strings.TrimSpace(req.Name))
	ev := auditEvent{action: "admin.organizations.create", targetType: "organization",
		after: map[string]any{"type": req.Type, "name": strings.TrimSpace(req.Name)}, err: err}
	if org != nil {
		ev.targetID = strconv.Itoa(org.ID)
	}
	writeAudit(h.auditStore, r, payload, ev)
	if err != nil {
		if strings.Contains(err.Error(), "duplicate") || strings.Contains(err.Error(), "unique") {
			response.Error(w, http.StatusConflict, "Already exists")
			return
		}
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusCreated, org)
}

// AdminDeleteOrganization handles DELETE /auth/admin/organizations/{id}
func (h *AuthHandler) AdminDeleteOrganization(w http.ResponseWriter, r *http.Request) {
	payload, ok := requirePerm(h.auditStore, w, r, "admin.organizations.delete")
	if !ok {
		return
	}

	idStr := chi.URLParam(r, "id")
	id, err := strconv.Atoi(idStr)
	if err != nil {
		response.Error(w, http.StatusBadRequest, "Invalid ID")
		return
	}

	// The row is gone after the delete: keep its name for the audit trail.
	before := map[string]any{"id": id}
	if o, _ := h.repo.GetOrganization(r.Context(), id); o != nil {
		before["type"], before["name"] = o.Type, o.Name
		if o.ExternalID != nil {
			before["external_id"] = *o.ExternalID
		}
	}
	_, cleared, err := h.repo.DeleteOrganization(r.Context(), id)
	writeAudit(h.auditStore, r, payload, auditEvent{action: "admin.organizations.delete", targetType: "organization", targetID: idStr, before: before,
		after: map[string]any{"accounts_cleared": cleared}, err: err})
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// AdminListOrganizations handles GET /auth/admin/organizations?type=all (admin.users.read): every team with its member
// count, those made by hand and, with the team sync on, those a sign-in made, whose group value (external_id) only
// admins see. The public list above stays the hand-made teams alone.
func (h *AuthHandler) AdminListOrganizations(w http.ResponseWriter, r *http.Request) {
	if _, ok := requirePerm(h.auditStore, w, r, "admin.users.read"); !ok {
		return
	}
	if r.URL.Query().Get("type") != "all" {
		response.Error(w, http.StatusBadRequest, "type must be all")
		return
	}
	orgs, err := h.repo.ListOrganizationsAdmin(r.Context(), h.cfg.OIDC.Enabled && h.cfg.OIDC.TeamSync.Enabled)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, orgs)
}

// AdminListTeamMembers handles GET /auth/admin/organizations/{id}/members (admin.users.read): up to 500 people of a team.
func (h *AuthHandler) AdminListTeamMembers(w http.ResponseWriter, r *http.Request) {
	if _, ok := requirePerm(h.auditStore, w, r, "admin.users.read"); !ok {
		return
	}
	id, err := strconv.Atoi(chi.URLParam(r, "id"))
	if err != nil {
		response.Error(w, http.StatusBadRequest, "Invalid ID")
		return
	}
	org, err := h.repo.GetOrganization(r.Context(), id)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	if org == nil || (org.Type == "oidc_team" && !(h.cfg.OIDC.Enabled && h.cfg.OIDC.TeamSync.Enabled)) {
		response.Error(w, http.StatusNotFound, "Not found")
		return
	}
	members, err := h.repo.ListTeamMembers(r.Context(), *org)
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, members)
}
