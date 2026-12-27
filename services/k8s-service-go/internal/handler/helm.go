package handler

import (
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/helm"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// --- Helm read endpoints (v1.0) ---
//
// All handlers sit behind resource.helm.read. The menu gate
// (menu.helm) is enforced in the frontend — the API checks the action
// permission so a direct API call still honours RBAC.
//
// Write endpoints (rollback / upgrade / uninstall / test) live in
// helm_write.go and will land as part of v1.1.

// GetHelmReleases handles GET /api/v1/helm/releases?namespace=&status=&force_refresh=.
func (h *Handler) GetHelmReleases(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.helm.read"); err != nil {
		h.handleError(w, err)
		return
	}
	namespace := queryParam(r, "namespace", "")
	status := queryParam(r, "status", "")
	items, err := h.helmSvc.ListReleases(r.Context(), namespace, status, queryParamBool(r, "force_refresh", false))
	if err != nil {
		h.handleHelmError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"items": items})
}

// GetHelmRelease handles GET /api/v1/helm/releases/{namespace}/{name}.
func (h *Handler) GetHelmRelease(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.helm.read"); err != nil {
		h.handleError(w, err)
		return
	}
	ns := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")
	rel, err := h.helmSvc.GetRelease(r.Context(), ns, name)
	if err != nil {
		h.handleHelmError(w, err)
		return
	}
	reveal, rerr := h.helmReveal(r, ns, name, "detail")
	if rerr != nil {
		h.refuseUnaudited(w, r, rerr)
		return
	}
	if !reveal {
		rel.Manifest = helmRedactText(rel.Manifest)
		rel.Description = helm.MaskReason(rel.Description, name, ns, rel.Values) // before the values are masked
		rel.Values = helmRedactValues(rel.Values)
		rel.Notes = helmRedactText(rel.Notes)
	}
	response.JSON(w, http.StatusOK, rel)
}

// GetHelmReleaseSection handles GET /api/v1/helm/releases/{namespace}/{name}/{section}.
// Returns one of manifest|values|notes|hooks as a YAML / plain string.
func (h *Handler) GetHelmReleaseSection(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.helm.read"); err != nil {
		h.handleError(w, err)
		return
	}
	ns := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")
	section := helm.SectionKind(chi.URLParam(r, "section"))
	text, err := h.helmSvc.GetSection(r.Context(), ns, name, section)
	if err != nil {
		h.handleHelmError(w, err)
		return
	}
	reveal, rerr := h.helmReveal(r, ns, name, string(section))
	if rerr != nil {
		h.refuseUnaudited(w, r, rerr)
		return
	}
	if !reveal {
		text = helmRedactText(text)
	}
	// Keep the wire type uniform with existing .../yaml endpoints.
	response.JSON(w, http.StatusOK, map[string]string{
		"section": string(section),
		"content": text,
	})
}

// GetHelmReleaseHistory handles GET /api/v1/helm/releases/{namespace}/{name}/history.
func (h *Handler) GetHelmReleaseHistory(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.helm.read"); err != nil {
		h.handleError(w, err)
		return
	}
	ns := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")
	items, err := h.helmSvc.GetHistory(r.Context(), ns, name)
	if err != nil {
		h.handleHelmError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"items": items})
}

// GetHelmRevisionSection handles GET /api/v1/helm/releases/{namespace}/{name}/revisions/{revision}/{section}.
func (h *Handler) GetHelmRevisionSection(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.helm.read"); err != nil {
		h.handleError(w, err)
		return
	}
	ns := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")
	rev := parsePositiveInt(chi.URLParam(r, "revision"), 0)
	if rev <= 0 {
		response.Error(w, http.StatusBadRequest, "invalid revision")
		return
	}
	section := helm.SectionKind(chi.URLParam(r, "section"))
	// Full detail rather than the section-only path gives the UI a few
	// extra metadata fields (status/description) "for free" when the
	// user opens a revision row — avoids a second round-trip for the
	// overview banner in the history detail view.
	if section == "" {
		detail, err := h.helmSvc.GetRevision(r.Context(), ns, name, rev)
		if err != nil {
			h.handleHelmError(w, err)
			return
		}
		reveal, rerr := h.helmReveal(r, ns, name, "revision-detail")
		if rerr != nil {
			h.refuseUnaudited(w, r, rerr)
			return
		}
		if !reveal {
			detail.Manifest = helmRedactText(detail.Manifest)
			detail.Description = helm.MaskReason(detail.Description, name, ns, detail.Values)
			detail.Values = helmRedactValues(detail.Values)
			detail.Notes = helmRedactText(detail.Notes)
		}
		response.JSON(w, http.StatusOK, detail)
		return
	}
	text, err := h.helmSvc.GetRevisionSection(r.Context(), ns, name, rev, section)
	if err != nil {
		h.handleHelmError(w, err)
		return
	}
	reveal, rerr := h.helmReveal(r, ns, name, "revision-"+string(section))
	if rerr != nil {
		h.refuseUnaudited(w, r, rerr)
		return
	}
	if !reveal {
		text = helmRedactText(text)
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{
		"revision": rev,
		"section":  string(section),
		"content":  text,
	})
}

// DiffHelmRelease handles POST /api/v1/helm/releases/{namespace}/{name}/diff.
func (h *Handler) DiffHelmRelease(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.helm.read"); err != nil {
		h.handleError(w, err)
		return
	}
	ns := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")

	var req helm.DiffRequest
	if err := decodeJSON(r, &req); err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.Section == "" {
		req.Section = helm.SectionManifest
	}

	result, err := h.helmSvc.DiffRevisions(r.Context(), ns, name, req)
	if err != nil {
		h.handleHelmError(w, err)
		return
	}
	reveal, rerr := h.helmReveal(r, ns, name, "diff")
	if rerr != nil {
		h.refuseUnaudited(w, r, rerr)
		return
	}
	if !reveal {
		result.Diff = result.MaskedDiff // masking the diff itself misses lines behind its +/- prefixes
	}
	response.JSON(w, http.StatusOK, result)
}

// GetHelmReleaseResources handles GET /api/v1/helm/releases/{namespace}/{name}/resources.
func (h *Handler) GetHelmReleaseResources(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.helm.read"); err != nil {
		h.handleError(w, err)
		return
	}
	ns := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")
	items, err := h.helmSvc.GetResources(r.Context(), ns, name)
	if err != nil {
		h.handleHelmError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"items": items})
}

// GetHelmReleaseImages handles GET /api/v1/helm/releases/{namespace}/{name}/images.
func (h *Handler) GetHelmReleaseImages(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.helm.read"); err != nil {
		h.handleError(w, err)
		return
	}
	ns := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")
	items, err := h.helmSvc.GetImages(r.Context(), ns, name)
	if err != nil {
		h.handleHelmError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"items": items})
}

// --- shared plumbing ---

// handleHelmError maps helm-specific sentinels to HTTP status codes
// before falling back to the generic handleError.
func (h *Handler) handleHelmError(w http.ResponseWriter, err error) {
	err = helm.Refusal(err)
	if writeHelmWriteError(w, err) {
		return
	}
	switch {
	case errors.Is(err, helm.ErrNotFound):
		response.Error(w, http.StatusNotFound, err.Error())
	case errors.Is(err, helm.ErrReleaseMoved):
		response.JSON(w, http.StatusConflict, map[string]string{"detail": err.Error(), "code": "release_moved"})
	case errors.Is(err, helm.ErrBusy):
		response.Error(w, http.StatusServiceUnavailable, err.Error())
	case errors.Is(err, helm.ErrInvalidSection), errors.Is(err, helm.ErrInvalidRevision), errors.Is(err, helm.ErrInvalidValues), errors.Is(err, helm.ErrMaskedValues), errors.Is(err, helm.ErrSubcharts),
		strings.Contains(err.Error(), "values don't meet the specifications of the schema"):
		response.Error(w, http.StatusBadRequest, err.Error())
	default:
		h.handleError(w, err)
	}
}

// writeHelmWriteError answers what only a write fails with, with a code the screen reads. false is any other error.
func writeHelmWriteError(w http.ResponseWriter, err error) bool {
	var removals *helm.RemovalsError
	switch {
	case errors.As(err, &removals):
		// refused for what it would delete: the screen shows the resources and asks
		response.JSON(w, http.StatusConflict, map[string]any{"detail": removals.Error(), "code": "removes_resources", "removes": removals.Removes})
	case errors.Is(err, helm.ErrDeletedWithErrors):
		response.JSON(w, http.StatusInternalServerError, map[string]string{"detail": response.Public(err), "code": "deleted_with_errors"})
	case errors.Is(err, helm.ErrHookTimeout):
		response.JSON(w, http.StatusGatewayTimeout, map[string]string{"detail": response.Public(err), "code": "hook_timeout"})
	case errors.Is(err, helm.ErrActionFailed) && statusForError(err) == http.StatusNotFound:
		// what was not found is something the action needed, not the release
		response.Error(w, http.StatusInternalServerError, response.Public(err))
	default:
		return false
	}
	return true
}

// parsePositiveInt parses a base-10 integer, returning fallback on any
// error or for non-positive values. Exists to avoid scattering the
// "revision must be > 0" check across handlers.
func parsePositiveInt(s string, fallback int) int {
	n := 0
	for _, r := range s {
		if r < '0' || r > '9' {
			return fallback
		}
		n = n*10 + int(r-'0')
		if n < 0 {
			return fallback
		}
	}
	if n <= 0 {
		return fallback
	}
	return n
}
