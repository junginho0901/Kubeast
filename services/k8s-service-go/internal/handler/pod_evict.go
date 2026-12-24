package handler

import (
	"errors"
	"net/http"
	"regexp"
	"strconv"

	"github.com/go-chi/chi/v5"
	policyv1 "k8s.io/api/policy/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

// pdbBlockedCode is what the screen reads to tell a budget's refusal from any other failure.
const pdbBlockedCode = "pdb_blocked"

// budgetNamed finds the budget in the cause the API server words ("The disruption budget web-pdb needs 2 healthy pods
// and has 2 currently").
var budgetNamed = regexp.MustCompile(`The disruption budget (\S+) needs`)

// EvictPod handles POST /api/v1/namespaces/{namespace}/pods/{name}/evict: a pod's removal through the eviction API, which
// keeps to PodDisruptionBudgets. A budget that does not allow it now is 409 with code pdb_blocked and the API server's own
// words: the API server answers 429 for it and for its own overload, so that status alone cannot tell them apart. Nothing
// here goes on to a delete; that is a choice of its own.
func (h *Handler) EvictPod(w http.ResponseWriter, r *http.Request) {
	if err := h.requirePermissionForCluster(r, "resource.pod.delete"); err != nil {
		h.handleError(w, err)
		return
	}
	namespace := chi.URLParam(r, "namespace")
	name := chi.URLParam(r, "name")
	// created (unix seconds): the pod the screen showed; one of the same name made since is not evicted
	created := queryParamInt(r, "created", 0)
	// a value that is no whole number reads as none, and an eviction with no condition is not what was asked
	if _, bad := strconv.Atoi(r.URL.Query().Get("created")); created < 0 || (r.URL.Query().Get("created") != "" && bad != nil) {
		response.Error(w, http.StatusBadRequest, "created must be a creation time in unix seconds")
		return
	}
	err := h.svc.EvictPod(r.Context(), namespace, name, int64(created))
	h.recordAudit(r, "k8s.pod.evict", "pod", name, namespace, err)
	if err == nil {
		response.JSON(w, http.StatusOK, map[string]interface{}{"evicted": true})
		return
	}
	if reason, blocked := budgetRefusal(err); blocked {
		body := map[string]string{"detail": reason, "code": pdbBlockedCode}
		if m := budgetNamed.FindStringSubmatch(reason); m != nil {
			body["pdb"] = m[1]
		}
		response.JSON(w, http.StatusConflict, body)
		return
	}
	h.handleError(w, err)
}

// budgetRefusal is the API server's reason when err is a 429 whose cause is a PodDisruptionBudget (cause type
// DisruptionBudget, policy/v1); a 429 without that cause is not one.
func budgetRefusal(err error) (string, bool) {
	var status apierrors.APIStatus
	if !errors.As(err, &status) || !apierrors.IsTooManyRequests(err) {
		return "", false
	}
	s := status.Status()
	if s.Details == nil {
		return "", false
	}
	for _, c := range s.Details.Causes {
		if c.Type == policyv1.DisruptionBudgetCause {
			if c.Message != "" {
				return c.Message, true
			}
			return s.Message, true
		}
	}
	return "", false
}
