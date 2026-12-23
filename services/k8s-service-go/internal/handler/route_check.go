package handler

import (
	"net/http"
	"regexp"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

var routeCheckName = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$`)

// RouteCheck handles GET /api/v1/namespaces/{namespace}/route-check?workload=<name>: the guided checks' route step. It
// reads, as the person, the Services, HTTPRoutes, Ingresses and the Gateways they hang on for one workload, once per
// request, and answers what is wrong with that chain as fixed codes (internal/routecheck). Nothing is changed or kept.
func (h *Handler) RouteCheck(w http.ResponseWriter, r *http.Request) {
	namespace, workload := chi.URLParam(r, "namespace"), r.URL.Query().Get("workload")
	if !routeCheckName.MatchString(namespace) || !routeCheckName.MatchString(workload) {
		response.Error(w, http.StatusBadRequest, "namespace and workload are names of at most 63 lowercase letters, digits and dashes")
		return
	}
	data, err := h.svc.RouteCheck(r.Context(), namespace, workload)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}
