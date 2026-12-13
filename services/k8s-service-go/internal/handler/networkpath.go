package handler

import (
	"net/http"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// NetworkPathOn is features.networkPath.enabled (NETWORK_PATH_ENABLED), off by default.
func NetworkPathOn() bool { return pkgconfig.EnvSwitch("NETWORK_PATH_ENABLED") }

// NetworkPath handles GET /api/v1/networkpath?start=<kind>/<namespace>/<name>&port=&from=<kind>/<namespace>/<name>:
// the static route from an Ingress, Gateway, HTTPRoute, GRPCRoute or Service through Service, EndpointSlice and
// pods, and whether NetworkPolicy lets `from` reach it. It reads objects as the user; a hop the user cannot read, or
// in a namespace outside their grant, says not_visible.
func (h *Handler) NetworkPath(w http.ResponseWriter, r *http.Request) {
	if !NetworkPathOn() {
		response.Error(w, http.StatusNotFound, "Network Path is off (features.networkPath.enabled)")
		return
	}
	// The answer carries Ingress hosts, Gateway listeners, routes and pod names, which resource.objects.read opens too.
	for _, perm := range []string{"resource.networkpolicy.read", auth.PermObjectsRead} {
		if err := h.requirePermissionForCluster(r, perm); err != nil {
			h.handleError(w, err)
			return
		}
	}
	q := r.URL.Query()
	start, err := k8s.ParsePathStart(q.Get("start"))
	if err != nil {
		h.handleError(w, err)
		return
	}
	var from *k8s.NetpolRef
	if f := q.Get("from"); f != "" {
		ref, err := k8s.ParseNetpolRef(f, false)
		if err != nil {
			h.handleError(w, err)
			return
		}
		from = &ref
	}
	var allowed func(string) bool
	if payload, ok := auth.FromContext(r.Context()); ok {
		id, _ := cluster.FromContext(r.Context())
		allowed = func(ns string) bool { return payload.AllowedIn(string(id), ns) }
	}
	data, err := h.svc.NetworkPath(r.Context(), start, q.Get("port"), from, allowed)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, data)
}
