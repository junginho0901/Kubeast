package handler

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// GetGitopsApps handles GET /api/v1/gitops/{tool}: the Argo CD applications, the Flux objects or the Argo Rollouts of the
// cluster, as a summary of each (k8s.GetGitopsApps). A read of objects (the read gate holds it to resource.objects.read),
// which the namespace scope narrows as the custom resource lists; a kind the caller may not read is told in `kinds`, the
// rest is answered.
func (h *Handler) GetGitopsApps(w http.ResponseWriter, r *http.Request) {
	tool := chi.URLParam(r, "tool")
	if !k8s.GitopsTool(tool) {
		response.Error(w, http.StatusBadRequest, "tool must be argocd, flux or rollouts")
		return
	}
	data, err := h.svc.GetGitopsApps(r.Context(), tool)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}
