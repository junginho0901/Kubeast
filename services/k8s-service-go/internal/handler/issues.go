package handler

import (
	"net/http"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// GetClusterIssues handles GET /api/v1/issues (gateway: /api/v1/cluster/issues).
// namespace = that namespace's objects only (the nodes stay whole; the grant's rule checks it, scopeQuery);
// window = minutes of Warning events to read (default ISSUES_EVENT_WINDOW_MINUTES); with_since = each issue's since, for the AI
// tool (AI_FAULT_ONSET in tool-server); with_onset (and symptom_start) = each issue's first_seen and background, background last;
// with_endpoints = the Services with no ready endpoint, for the AI tool (AI_QUIET_CHANGES in tool-server); with_discovery =
// the Services' wiring, each issue's timing and, in a named namespace, what changed near it, for the AI tool
// (AI_CAUSE_DISCOVERY in tool-server); with_shape = what the AI tool's answer shape reads (AI_CAUSE_MODE in tool-server):
// each pod row's owner, the support of a TargetPortNotExposed row and namespaces_created.
func (h *Handler) GetClusterIssues(w http.ResponseWriter, r *http.Request) {
	window := queryParamInt(r, "window", h.cfg.IssuesEventWindowMinutes)
	if window < 1 || window > 7*24*60 {
		window = h.cfg.IssuesEventWindowMinutes
	}
	onset, symptomStart, err := onsetOf(r, time.Now())
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	var shape *k8s.IssuesShape
	if queryParamBool(r, "with_shape", false) {
		shape = &k8s.IssuesShape{}
	}
	issues, err := h.svc.CollectIssues(r.Context(), k8s.IssuesOptions{
		Window:                time.Duration(window) * time.Minute,
		IncludeRestartHistory: queryParamBool(r, "include_restart_history", false),
		Namespace:             r.URL.Query().Get("namespace"),
		Since:                 queryParamBool(r, "with_since", false),
		Onset:                 onset,
		SymptomStart:          symptomStart,
		ServiceEndpoints:      queryParamBool(r, "with_endpoints", false),
		ServiceWiring:         queryParamBool(r, "with_discovery", false),
		Timing:                queryParamBool(r, "with_discovery", false),
		NearChanges:           queryParamBool(r, "with_discovery", false),
		EndedByObject:         queryParamBool(r, "with_ended", false),
		Shape:                 shape,
		Wider:                 k8s.IssuesWiderOn(),
	})
	if err != nil {
		h.handleError(w, err)
		return
	}
	answer := map[string]interface{}{
		"window_minutes": window,
		"generated_at":   time.Now().UTC().Format(time.RFC3339),
		"issues":         issues,
	}
	if shape != nil {
		answer["namespaces_created"] = shape.Created
	}
	response.JSON(w, http.StatusOK, answer)
}
