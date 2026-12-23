package handler

import (
	"net/http"

	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// handleMetricsError: the API server's 503 or 504 for metrics.k8s.io is metrics-server not answering, not the cluster, so a 502, which the breaker does not count.
func (h *Handler) handleMetricsError(w http.ResponseWriter, err error) {
	if apierrors.IsServiceUnavailable(err) || apierrors.IsTimeout(err) || apierrors.IsServerTimeout(err) {
		response.Error(w, http.StatusBadGateway, response.Public(err))
		return
	}
	h.handleError(w, err)
}

// GetPodMetrics handles GET /api/v1/metrics/pods.
func (h *Handler) GetPodMetrics(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	namespace := queryParam(r, "namespace", "")
	data, err := h.svc.GetPodMetrics(ctx, namespace)
	if err != nil {
		h.handleMetricsError(w, err)
		return
	}
	// with_limits=1 (Monitoring Pods): each row with its pod's cpu and memory limits, from the pod rows the
	// caller may see, so the page needs no pod list
	if queryParam(r, "with_limits", "") == "1" {
		h.svc.AddPodLimits(ctx, namespace, data)
	}
	response.JSON(w, http.StatusOK, data)
}

// GetNodeMetrics handles GET /api/v1/metrics/nodes.
func (h *Handler) GetNodeMetrics(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	data, err := h.svc.GetNodeMetrics(ctx)
	if err != nil {
		h.handleMetricsError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}

// GetTopResources handles GET /api/v1/metrics/top-resources. skip=pods,nodes leaves out a part the cluster refused the
// caller, which the dashboard keeps from that answer.
func (h *Handler) GetTopResources(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	podLimit := queryParamInt(r, "pod_limit", 10)
	nodeLimit := queryParamInt(r, "node_limit", 10)
	var skip k8s.TopSkip
	for _, part := range splitList(queryParam(r, "skip", "")) {
		skip.Pods = skip.Pods || part == "pods"
		skip.Nodes = skip.Nodes || part == "nodes"
	}
	data, err := h.svc.GetTopResources(ctx, podLimit, nodeLimit, skip)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}
