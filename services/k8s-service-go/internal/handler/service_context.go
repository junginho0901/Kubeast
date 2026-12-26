package handler

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
	"slices"

	"k8s.io/apimachinery/pkg/util/validation"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// ServiceKnowledgeOn is serviceKnowledge.enabled (SERVICE_KNOWLEDGE_ENABLED), off by default.
func ServiceKnowledgeOn() bool { return pkgconfig.EnvSwitch("SERVICE_KNOWLEDGE_ENABLED") }

// serviceKnowledgeKeys is serviceKnowledge.keys (SERVICE_KNOWLEDGE_KEYS, JSON): a name left out keeps its default,
// an empty one is not read.
func serviceKnowledgeKeys() k8s.ServiceContextKeys {
	keys := k8s.ServiceContextKeys{
		Owner:     "service.kubeast.io/owner",
		Tier:      "service.kubeast.io/tier",
		Lifecycle: "service.kubeast.io/lifecycle",
		Runbook:   "service.kubeast.io/runbook",
		SLO:       "service.kubeast.io/slo",
	}
	raw := os.Getenv("SERVICE_KNOWLEDGE_KEYS")
	if raw == "" {
		return keys
	}
	var set map[string]*string
	if err := json.Unmarshal([]byte(raw), &set); err != nil {
		slog.Warn("SERVICE_KNOWLEDGE_KEYS is not a JSON object of names; the default names are read")
		return keys
	}
	for field, to := range map[string]*string{"owner": &keys.Owner, "tier": &keys.Tier, "lifecycle": &keys.Lifecycle, "runbook": &keys.Runbook, "slo": &keys.SLO} {
		if v := set[field]; v != nil {
			*to = *v
		}
		// deploy-service marks its own objects with this name; it is not an owner
		if *to == "kubeast.io/owner" {
			*to = ""
		}
	}
	return keys
}

var serviceContextTypes = []string{"deployments", "statefulsets", "daemonsets", "cronjobs", "jobs", "replicasets", "pods"}

// GetServiceContext handles GET /api/v1/service-context?resource_type=&resource_name=&namespace=: the owner, tier,
// lifecycle, runbook and SLO declared on the workload behind the object, read as the caller. slo=false leaves the SLO
// resources unread.
func (h *Handler) GetServiceContext(w http.ResponseWriter, r *http.Request) {
	if !ServiceKnowledgeOn() {
		response.Error(w, http.StatusNotFound, "service knowledge is off (serviceKnowledge.enabled)")
		return
	}
	resourceType := queryParam(r, "resource_type", "")
	name := queryParam(r, "resource_name", "")
	namespace := queryParam(r, "namespace", "")
	if !slices.Contains(serviceContextTypes, resourceType) {
		response.Error(w, http.StatusBadRequest, "resource_type must be one of deployments, statefulsets, daemonsets, cronjobs, jobs, replicasets, pods")
		return
	}
	if len(validation.IsDNS1123Subdomain(name)) > 0 || len(validation.IsDNS1123Label(namespace)) > 0 {
		response.Error(w, http.StatusBadRequest, "resource_name and namespace must be names of an object and its namespace")
		return
	}
	data, err := h.svc.ServiceContext(r.Context(), resourceType, namespace, name, serviceKnowledgeKeys(), queryParam(r, "slo", "") != "false")
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}
