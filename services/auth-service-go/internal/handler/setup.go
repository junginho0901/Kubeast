package handler

import (
	"errors"
	"log/slog"
	"net/http"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/k8ssetup"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// setupClusterDisplayName is the display name (and slug → id) given to the
// first cluster registered through the initial Setup flow. Using "default"
// keeps the single-cluster fallback (?cluster=default and the no-param default)
// working unchanged. Admins can rename it later (PATCH); the id stays "default".
const setupClusterDisplayName = "default"

// SetupHandler drives the initial cluster registration. Since step 07 it shares
// the same rollout-free registration path as the cluster CRUD API: it writes a
// `clusters` row + a kubeconfig secret/file and k8s-service reads it lazily on
// the first request — no ConfigMap patch, no deployment restart (00-COMMON §2-4).
type SetupHandler struct {
	cfg        config.Config
	registry   *cluster.PostgresRegistry
	secrets    cluster.SecretWriter
	auditStore audit.Store
	// registerCodesReady answers GET /system/deployment-mode's cluster_register_codes; nil is false.
	registerCodesReady func() bool
}

// SetRegisterCodesReady gives the setup handler the answer of the clusters handler (ClustersHandler.RegisterCodesReady).
func (h *SetupHandler) SetRegisterCodesReady(f func() bool) { h.registerCodesReady = f }

func NewSetupHandler(cfg config.Config, registry *cluster.PostgresRegistry, secrets cluster.SecretWriter, auditStore audit.Store) *SetupHandler {
	return &SetupHandler{cfg: cfg, registry: registry, secrets: secrets, auditStore: auditStore}
}

// GetSetupPublic handles the unauthenticated GET /auth/setup. It answers only
// whether a cluster is registered yet, so the login page can route a fresh
// install to the wizard. Mode and connection details are on the authenticated
// GET /auth/setup/status.
func (h *SetupHandler) GetSetupPublic(w http.ResponseWriter, r *http.Request) {
	_, err := h.registry.Default(r.Context())
	if errors.Is(err, cluster.ErrNotFound) {
		response.JSON(w, http.StatusOK, model.ClusterSetupStatus{Configured: false})
		return
	}
	if err != nil {
		response.InternalError(w, r, err)
		return
	}
	response.JSON(w, http.StatusOK, model.ClusterSetupStatus{Configured: true})
}

// GetSetup handles GET /auth/setup/status (admin). "Configured" means at least
// one cluster is registered (the cluster_setup single-row table is retired).
func (h *SetupHandler) GetSetup(w http.ResponseWriter, r *http.Request) {
	if _, ok := requirePerm(h.auditStore, w, r, auth.PermClustersCreate); !ok {
		return
	}
	id, err := h.registry.Default(r.Context())
	if errors.Is(err, cluster.ErrNotFound) {
		response.JSON(w, http.StatusOK, model.ClusterSetupStatus{Configured: false})
		return
	}
	if err != nil {
		response.InternalError(w, r, err)
		return
	}

	meta, _ := h.registry.GetMeta(r.Context(), id)
	mode := ""
	if meta != nil {
		mode = string(meta.Mode)
	}

	connStatus, connMsg := k8ssetup.CheckK8sServiceHealth(h.cfg.K8sServiceHealthURL, 2)
	var msg *string
	if connMsg != "" {
		msg = &connMsg
	}
	response.JSON(w, http.StatusOK, model.ClusterSetupStatus{
		Configured:        true,
		Mode:              mode,
		ConnectionStatus:  connStatus,
		ConnectionMessage: msg,
	})
}

// PostSetup handles POST /auth/setup — registers the first cluster.
//
// Rollout-free: the kubeconfig is stored as a Secret (k8s) or file (docker) and
// the DB row is inserted. k8s-service picks it up on the next request; nothing
// is restarted.
func (h *SetupHandler) PostSetup(w http.ResponseWriter, r *http.Request) {
	payload, ok := requirePerm(h.auditStore, w, r, auth.PermClustersCreate)
	if !ok {
		return
	}
	if _, err := h.registry.Default(r.Context()); err == nil {
		response.Error(w, http.StatusConflict, "Already configured")
		return
	} else if !errors.Is(err, cluster.ErrNotFound) {
		response.InternalError(w, r, err)
		return
	}

	var req model.ClusterSetupRequest
	if err := jsonbody.Decode(r.Body, &req); err != nil {
		response.Error(w, http.StatusBadRequest, jsonbody.Detail("Invalid request body", err))
		return
	}

	var regErr error
	switch req.Mode {
	case "external":
		if req.Kubeconfig == nil || *req.Kubeconfig == "" {
			response.Error(w, http.StatusBadRequest, "Kubeconfig required for external mode")
			return
		}
		if verr := validateKubeconfigStatic(*req.Kubeconfig, h.cfg.KubeconfigExecCommands); verr != nil {
			response.Error(w, http.StatusBadRequest, verr.Error())
			return
		}
		probe, verr := probeKubeconfig(r, h.cfg, *req.Kubeconfig)
		if verr != nil {
			response.Error(w, http.StatusBadRequest, "Connection failed: "+shownProbeError(verr))
			return
		}
		_, regErr = h.registry.AddExternal(r.Context(), setupClusterDisplayName, *req.Kubeconfig, probe.Server, probe.UID, payload.Email, h.secrets)

	case "in_cluster":
		_, regErr = h.registry.AddSelf(r.Context(), setupClusterDisplayName, payload.Email)

	default:
		response.Error(w, http.StatusBadRequest, "Invalid mode. Must be in_cluster or external")
		return
	}

	writeClusterAudit(h.auditStore, r, "admin.cluster.register", payload, setupClusterDisplayName,
		nil, map[string]any{"mode": req.Mode, "display_name": setupClusterDisplayName, "via": "setup"}, regErr)
	if regErr != nil {
		var same *cluster.SameClusterError
		if errors.As(regErr, &same) {
			response.Error(w, http.StatusConflict, same.Error())
			return
		}
		// Another first setup took the name between the check above and the row.
		if errors.Is(regErr, cluster.ErrAlreadyExists) {
			response.Error(w, http.StatusConflict, "Failed to register cluster: "+regErr.Error())
			return
		}
		if req.Mode != "in_cluster" {
			response.InternalError(w, r, regErr)
			return
		}
		slog.Warn("setup: in-cluster registration failed", "err", regErr)
		response.Error(w, http.StatusBadRequest, inClusterRegisterFailure(regErr))
		return
	}

	response.JSON(w, http.StatusOK, model.ClusterSetupStatus{
		Configured:       true,
		Mode:             req.Mode,
		ConnectionStatus: "connected",
	})
}

// RolloutStatus handles GET /auth/setup/rollout-status.
//
// Registration is rollout-free, so "ready" now just means k8s-service can reach
// the freshly registered cluster (the UI's old "waiting for rollout" step
// becomes a connection check — 00-COMMON §2-4).
func (h *SetupHandler) RolloutStatus(w http.ResponseWriter, r *http.Request) {
	if _, ok := requirePerm(h.auditStore, w, r, auth.PermClustersCreate); !ok {
		return
	}
	connStatus, connMsg := k8ssetup.CheckK8sServiceHealth(h.cfg.K8sServiceHealthURL, 2)
	ready := connStatus == "connected"
	response.JSON(w, http.StatusOK, map[string]interface{}{
		"ready": ready,
		"deployments": map[string]interface{}{
			"k8s-service": map[string]interface{}{
				"ready":   ready,
				"message": connMsg,
			},
		},
	})
}

// The wizard's in-cluster registration that failed says why, without the address of what it failed at (the log has the whole error).
func inClusterRegisterFailure(err error) string {
	return "Failed to register cluster: " + response.Public(err)
}
