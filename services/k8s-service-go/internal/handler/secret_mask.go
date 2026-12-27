package handler

import (
	"net/http"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// Secret values on the generic resource paths (/resources, /resources/json,
// /resources/yaml, /resources/describe, /search) follow the dedicated Secret
// endpoints: data/stringData are shown only to a caller holding
// resource.secret.reveal, and that read is audited as k8s.secret.reveal.
// Lists and searches never carry values — no screen needs them there.

const secretMask = k8s.SecretMask

func isSecretObject(obj map[string]interface{}) bool {
	kind, _ := obj["kind"].(string)
	return kind == "Secret"
}

// maskSecretValues blanks data/stringData (and the last-applied annotation,
// which repeats them) of a Secret object in place. Other kinds are untouched.
func maskSecretValues(obj map[string]interface{}) bool {
	if obj == nil || !isSecretObject(obj) {
		return false
	}
	k8s.MaskSecretObject(obj)
	return true
}

// coreResource is the core/v1 resource a resource_type names, whatever its spelling ("secrets" for secret, v1/secrets ...),
// and "" for one of another group. A read answers the error: without the cluster's API list the rules of the type are not
// known.
func (h *Handler) coreResource(r *http.Request, resourceType string) (string, error) {
	gvr, _, err := h.svc.ResolveResource(r.Context(), resourceType)
	if err != nil || gvr.Group != "" {
		return "", err
	}
	return gvr.Resource, nil
}

// hidesConfigMapValues: a ConfigMap's values are hidden from a caller who can neither save it nor reveal Secrets on
// this cluster. One who can save it must read what is stored, or a save would write the mark over the value.
func (h *Handler) hidesConfigMapValues(r *http.Request) bool {
	return !h.canForCluster(r, "resource.secret.reveal") && !h.canForCluster(r, "resource.configmap.edit")
}

// yamlAnswer is a YAML read's answer, with the keys whose values were hidden when there are any.
func yamlAnswer(yaml string, hidden []string) map[string]interface{} {
	answer := map[string]interface{}{"yaml": yaml}
	if len(hidden) > 0 {
		answer["hidden_keys"] = hidden
	}
	return answer
}

// secretRevealAllowed is the dedicated endpoints' rule: true (and audited)
// when the caller holds resource.secret.reveal on this cluster. A non-nil
// error means the caller may reveal but the read cannot be recorded — the
// handler answers 503 instead of the values (refuseUnaudited).
func (h *Handler) secretRevealAllowed(r *http.Request, namespace, name, via string, err error) (bool, error) {
	if !h.canForCluster(r, "resource.secret.reveal") {
		return false, nil
	}
	if rerr := h.auditReady(r); rerr != nil {
		return false, rerr
	}
	if werr := h.recordAuditWithPayload(r, "k8s.secret.reveal", "secret", name, namespace, err,
		nil, audit.MustJSON(map[string]interface{}{"via": via})); werr != nil {
		return false, werr
	}
	return true, nil
}
