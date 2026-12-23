package handler

import (
	"net/http"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

// DeploymentMode handles GET /api/v1/system/deployment-mode.
// The frontend uses it to decide whether the "register self cluster" option is
// available (self registration needs an in-cluster ServiceAccount, k8s mode).
func (h *SetupHandler) DeploymentMode(w http.ResponseWriter, r *http.Request) {
	mode := h.cfg.DeploymentMode
	if mode == "" {
		mode = "k8s"
	}
	// cluster_register_codes: whether Register cluster offers its CLI tab (the registration code switch is on and the
	// RBAC text the tool reads is mounted). The window reads it here so it asks no write route to find out.
	codes := h.registerCodesReady != nil && h.registerCodesReady()
	response.JSON(w, http.StatusOK, map[string]any{"mode": mode, "cluster_register_codes": codes})
}
