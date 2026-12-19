package handler

import (
	"fmt"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"
	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// TimelineDiffOn is features.timelineDiff.enabled (TIMELINE_DIFF_ENABLED), off by default.
func TimelineDiffOn() bool { return pkgconfig.EnvSwitch("TIMELINE_DIFF_ENABLED") }

// revisionParam reads one revision number of the query: absent is 0 (the default the route documents), anything but a
// positive whole number is refused.
func revisionParam(r *http.Request, key string) (int64, error) {
	v := r.URL.Query().Get(key)
	if v == "" {
		return 0, nil
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil || n <= 0 {
		return 0, fmt.Errorf("%s must be a positive whole number", key)
	}
	return n, nil
}

// GetWorkloadRevisionDiff handles GET /api/v1/namespaces/{namespace}/{kind}/{name}/revisions/diff?from=&to=: what differs
// between the pod templates of two revisions Kubernetes still keeps, as a unified diff with no value in it.
func (h *Handler) GetWorkloadRevisionDiff(w http.ResponseWriter, r *http.Request) {
	if !TimelineDiffOn() {
		response.Error(w, http.StatusNotFound, "the revision diff is off (features.timelineDiff.enabled)")
		return
	}
	kind := kindFromPath(routePattern(r))
	if kind == "" {
		response.Error(w, http.StatusBadRequest, "unable to determine workload kind from URL")
		return
	}
	from, err := revisionParam(r, "from")
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	to, err := revisionParam(r, "to")
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	out, err := h.svc.GetRevisionDiff(r.Context(), chi.URLParam(r, "namespace"), chi.URLParam(r, "name"), kind, from, to)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, out)
}
