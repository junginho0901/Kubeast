package handler

import (
	"net/http"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// PreviewResourceYAML handles POST /api/v1/resources/yaml/preview: what saving an edited YAML would change, worked out
// by the cluster without saving. The body is the apply's. It needs the edit permission of the kind, as the save does, and
// the read of objects, since the answer holds the object. It writes nothing: the cluster does a dry run of the patch the
// save would send, as the person. A Secret's values are in the answer only for who holds resource.secret.reveal, and that
// is recorded as a reveal; without it they are masked and the answer does not say whether a value moved.
func (h *Handler) PreviewResourceYAML(w http.ResponseWriter, r *http.Request) {
	var body applyYAMLBody
	if err := decodeJSON(r, &body); err != nil {
		response.Error(w, http.StatusBadRequest, "invalid request body: "+err.Error())
		return
	}
	kind, err := h.svc.ResourceKind(r.Context(), body.ResourceType)
	if err != nil {
		h.handleError(w, err)
		return
	}
	for _, permission := range []string{"resource." + permResource(kind) + ".edit", auth.PermObjectsRead} {
		if err := h.requirePermissionForCluster(r, permission); err != nil {
			h.handleError(w, err)
			return
		}
	}
	if h.cfg.AdmissionPoliciesReadOnly && admissionPolicyKind(kind) {
		response.Error(w, http.StatusForbidden, errAdmissionPoliciesReadOnly.Error())
		return
	}
	if body.Name == "" {
		body.Name = body.ResourceName
	}
	reveal := false
	resource, err := h.coreResource(r, body.ResourceType)
	if err != nil {
		h.handleError(w, err)
		return
	}
	isSecret := resource == "secrets"
	if isSecret {
		if reveal, err = h.secretRevealAllowed(r, body.Namespace, body.Name, "yaml-preview", nil); err != nil {
			h.refuseUnaudited(w, r, err)
			return
		}
	}
	// A Secret's dry run answers a value written to an immutable Secret with 200 where it is the stored value and 422 where it
	// is not, which lets a caller without reveal try values: it leaves a row, as a save does, written after the dry run so
	// that the row says how it came out, and refused beforehand when it cannot be written.
	guessable := isSecret && !reveal
	if guessable {
		if rerr := h.auditReady(r); rerr != nil {
			h.refuseUnaudited(w, r, rerr)
			return
		}
	}
	out, err := h.svc.PreviewEditedYAML(r.Context(), body.ResourceType, body.Namespace, body.Name, body.Opened.text(body.YAML), body.YAML, guessable)
	if guessable {
		if werr := h.recordAuditWithPayload(r, "k8s.secret.reveal", "secret", body.Name, body.Namespace, err,
			nil, audit.MustJSON(map[string]interface{}{"via": "yaml-preview-masked", "revealed": false})); werr != nil {
			h.refuseUnaudited(w, r, werr)
			return
		}
	}
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, out)
}
