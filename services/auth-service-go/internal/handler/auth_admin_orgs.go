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
	if orgs, _ := h.repo.ListOrganizations(r.Context(), "team"); orgs != nil {
		for _, o := range orgs {
			if o.ID == id {
				before["type"], before["name"] = o.Type, o.Name
			}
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
