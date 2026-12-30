package handler

import (
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// GetDeploymentPage handles GET /api/v1/deployments/page: the first rows of one cluster's Deployments, read as the
// caller with no watch (namespace, q, state, sort, dir, limit up to 500). Its siblings do the same for their kind.
func (h *Handler) GetDeploymentPage(w http.ResponseWriter, r *http.Request) {
	h.workloadPage(w, r, k8s.WorkloadDeployments)
}

// GetStatefulSetPage handles GET /api/v1/statefulsets/page.
func (h *Handler) GetStatefulSetPage(w http.ResponseWriter, r *http.Request) {
	h.workloadPage(w, r, k8s.WorkloadStatefulSets)
}

// GetDaemonSetPage handles GET /api/v1/daemonsets/page.
func (h *Handler) GetDaemonSetPage(w http.ResponseWriter, r *http.Request) {
	h.workloadPage(w, r, k8s.WorkloadDaemonSets)
}

func (h *Handler) workloadPage(w http.ResponseWriter, r *http.Request, kind string) {
	q := k8s.WorkloadPageQuery{
		Kind:      kind,
		Namespace: queryParam(r, "namespace", ""),
		Search:    queryParam(r, "q", ""),
		State:     queryParam(r, "state", ""),
		Sort:      queryParam(r, "sort", ""),
		Limit:     queryParamInt(r, "limit", 50),
	}
	if q.Sort != "" && !slices.Contains(k8s.WorkloadSortKeys, q.Sort) {
		response.Error(w, http.StatusBadRequest, "sort must be one of "+strings.Join(k8s.WorkloadSortKeys, ", "))
		return
	}
	if states := k8s.WorkloadStateNames(kind); q.State != "" && !slices.Contains(states, q.State) {
		response.Error(w, http.StatusBadRequest, "state must be one of "+strings.Join(states, ", "))
		return
	}
	switch dir := queryParam(r, "dir", "asc"); dir {
	case "asc":
	case "desc":
		q.Desc = true
	default:
		response.Error(w, http.StatusBadRequest, "dir must be asc or desc")
		return
	}
	if q.Limit < 1 || q.Limit > k8s.WorkloadPageMaxLimit {
		response.Error(w, http.StatusBadRequest, fmt.Sprintf("limit must be 1 to %d", k8s.WorkloadPageMaxLimit))
		return
	}
	page, err := h.svc.GetWorkloadPage(r.Context(), q)
	if writePassiveListFailure(w, err) {
		return
	}
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, page)
}
