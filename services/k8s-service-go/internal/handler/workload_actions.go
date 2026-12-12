package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"unicode"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/limits"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// The buttons on a workload's row and drawer: restart, scale and set image. Each asks resource.<kind>.edit, what the
// AI's k8s_rollout restart, k8s_scale and k8s_patch_resource ask for the same kind (tool-server screen_permissions.go),
// so a person does as much on the screen as through the AI; a restart takes the role editor's Restart key
// (resource.workload.restart) instead, as the AI's restart does. Argo CD's guard and the namespace rules come before, as
// for every write route.

// workloadActionBodyMax is what the routes read of a body: a number, or a container name and an image.
const workloadActionBodyMax = 1 << 16

// imageMaxLen bounds an image reference. The API server sets no length; this keeps an accident out of the pod template.
const imageMaxLen = 1024

// workloadKindOf is the kind the matched route names, read from its pattern, so a namespace or a name spelled like a
// kind's plural ("deployments") does not change it.
func workloadKindOf(r *http.Request) string {
	return kindFromPath(routePattern(r))
}

// workloadEditPermission is the permission a button asks for the workload kind of the request's path.
func workloadEditPermission(kind string) string {
	return "resource." + auth.PermResource(kind) + ".edit"
}

// restartPermission is the role editor's Restart key: a restart of a workload of any of the three kinds.
const restartPermission = "resource.workload.restart"

// requireRestartPermission takes the Restart key or the kind's edit permission in the request's cluster. A refusal
// names the edit permission first, as the other buttons' do, and its access-denied row is the edit permission's.
func (h *Handler) requireRestartPermission(r *http.Request, kind string) error {
	if _, ok := auth.FromContext(r.Context()); !ok {
		return fmt.Errorf("unauthorized")
	}
	if h.canForCluster(r, restartPermission) {
		return nil
	}
	perm := workloadEditPermission(kind)
	if h.canForCluster(r, perm) {
		return nil
	}
	cid, _ := cluster.FromContext(r.Context())
	return h.denied(r, perm, fmt.Errorf("forbidden: requires %s permission in cluster %q, or %s", perm, cid, restartPermission))
}

// decodeActionBody reads a button's small body; a body past the cap is a 413 naming it.
func decodeActionBody(w http.ResponseWriter, r *http.Request, into interface{}) bool {
	if err := jsonbody.Decode(http.MaxBytesReader(w, r.Body, workloadActionBodyMax), into); err != nil {
		if limits.TooLarge(err) {
			response.Error(w, http.StatusRequestEntityTooLarge, limits.TooLargeDetail(workloadActionBodyMax))
			return false
		}
		response.Error(w, http.StatusBadRequest, "invalid request body: "+err.Error())
		return false
	}
	return true
}

// RestartWorkload handles POST /api/v1/namespaces/{namespace}/{deployments|statefulsets|daemonsets}/{name}/restart:
// kubectl rollout restart. Audited as k8s.<kind>.restart with the time it set.
func (h *Handler) RestartWorkload(w http.ResponseWriter, r *http.Request) {
	kind := workloadKindOf(r)
	if kind == "" {
		response.Error(w, http.StatusBadRequest, "unable to determine workload kind from URL")
		return
	}
	if err := h.requireRestartPermission(r, kind); err != nil {
		h.handleError(w, err)
		return
	}
	namespace, name := chi.URLParam(r, "namespace"), chi.URLParam(r, "name")
	at, err := h.svc.RestartWorkload(r.Context(), namespace, name, kind)
	var after json.RawMessage
	if err == nil {
		after = audit.MustJSON(map[string]interface{}{"restarted_at": at})
	}
	h.recordAuditWithPayload(r, "k8s."+strings.ToLower(kind)+".restart", strings.ToLower(kind), name, namespace, err, nil, after)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"restarted_at": at})
}

// ScaleWorkload handles PATCH /api/v1/namespaces/{namespace}/{deployments|statefulsets}/{name}/scale with
// {"replicas": N}: kubectl scale. A DaemonSet has no scale route. Audited as k8s.<kind>.scale with the replicas before
// and after.
func (h *Handler) ScaleWorkload(w http.ResponseWriter, r *http.Request) {
	kind := workloadKindOf(r)
	if kind == "" || kind == "DaemonSet" {
		response.Error(w, http.StatusBadRequest, "unable to determine a scalable workload kind from URL")
		return
	}
	if err := h.requirePermissionForCluster(r, workloadEditPermission(kind)); err != nil {
		h.handleError(w, err)
		return
	}
	var body struct {
		Replicas *int64 `json:"replicas"`
	}
	if !decodeActionBody(w, r, &body) {
		return
	}
	if body.Replicas == nil || *body.Replicas < 0 || *body.Replicas > 1<<31-1 {
		response.Error(w, http.StatusBadRequest, "replicas must be a whole number from 0 to 2147483647")
		return
	}
	namespace, name := chi.URLParam(r, "namespace"), chi.URLParam(r, "name")
	res, err := h.svc.ScaleWorkload(r.Context(), namespace, name, kind, int32(*body.Replicas))
	var before json.RawMessage
	after := audit.MustJSON(map[string]interface{}{"replicas": *body.Replicas})
	if err == nil {
		before = audit.MustJSON(map[string]interface{}{"replicas": res.Previous})
		after = audit.MustJSON(map[string]interface{}{"replicas": res.Replicas})
	}
	h.recordAuditWithPayload(r, "k8s."+strings.ToLower(kind)+".scale", strings.ToLower(kind), name, namespace, err, before, after)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, res)
}

// SetWorkloadImage handles PATCH /api/v1/namespaces/{namespace}/{deployments|statefulsets|daemonsets}/{name}/image
// with {"container": "...", "image": "..."}: kubectl set image for one container. Audited as k8s.<kind>.set_image with
// the container and its image before and after.
func (h *Handler) SetWorkloadImage(w http.ResponseWriter, r *http.Request) {
	kind := workloadKindOf(r)
	if kind == "" {
		response.Error(w, http.StatusBadRequest, "unable to determine workload kind from URL")
		return
	}
	if err := h.requirePermissionForCluster(r, workloadEditPermission(kind)); err != nil {
		h.handleError(w, err)
		return
	}
	var body struct {
		Container string `json:"container"`
		Image     string `json:"image"`
	}
	if !decodeActionBody(w, r, &body) {
		return
	}
	switch {
	case body.Container == "":
		response.Error(w, http.StatusBadRequest, "container is required")
		return
	case body.Image == "" || len(body.Image) > imageMaxLen || strings.ContainsFunc(body.Image, isSpaceOrControl):
		response.Error(w, http.StatusBadRequest, "image must be an image reference of at most 1024 characters with no spaces")
		return
	}
	namespace, name := chi.URLParam(r, "namespace"), chi.URLParam(r, "name")
	res, err := h.svc.SetWorkloadImage(r.Context(), namespace, name, kind, body.Container, body.Image)
	var before json.RawMessage
	after := audit.MustJSON(map[string]interface{}{"container": body.Container, "image": body.Image})
	if res.Previous != "" {
		before = audit.MustJSON(map[string]interface{}{"container": res.Container, "image": res.Previous})
	}
	if res.Unchanged {
		after = audit.MustJSON(map[string]interface{}{"container": res.Container, "image": res.Image, "unchanged": true})
	}
	h.recordAuditWithPayload(r, "k8s."+strings.ToLower(kind)+".set_image", strings.ToLower(kind), name, namespace, err, before, after)
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, res)
}

func isSpaceOrControl(c rune) bool { return unicode.IsSpace(c) || unicode.IsControl(c) }
