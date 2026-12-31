package handler

import (
	"errors"
	"net/http"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// GetApplications handles GET /api/v1/applications?namespaces=a,b&refresh=1: one row for each application of the
// workloads, Services, Ingresses, claims and Pods the caller may read.
func (h *Handler) GetApplications(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	namespaces := append(splitList(q.Get("namespaces")), givenValues(r, "namespace")...)
	out, err := h.svc.GetApplications(r.Context(), namespaces, q.Get("refresh") == "1")
	if errors.Is(err, k8s.ErrTooManyObjects) {
		response.JSON(w, http.StatusUnprocessableEntity, map[string]string{"detail": k8s.ErrTooManyObjects.Error(), "code": "too_many_objects"})
		return
	}
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, out)
}

// GetAppMembers handles GET /api/v1/applications/members?resource=…&namespaces=a,b&names=ns/name,…&refresh=1: which
// application each object of one list is in.
func (h *Handler) GetAppMembers(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	out, err := h.svc.GetAppMembers(r.Context(), k8s.AppMembersQuery{Resource: q.Get("resource"), Namespace: q.Get("namespace"),
		Namespaces: splitList(q.Get("namespaces")), Names: appMemberNames(r), Refresh: q.Get("refresh") == "1"})
	if writeAppFilterFailure(w, err) {
		return
	}
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, out)
}

// GetApplicationObjects handles GET /api/v1/applications/objects?app=<key>&namespaces=a,b&refresh=1.
func (h *Handler) GetApplicationObjects(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	namespaces := append(splitList(q.Get("namespaces")), givenValues(r, "namespace")...)
	out, err := h.svc.GetApplicationObjects(r.Context(), q.Get("app"), namespaces, q.Get("refresh") == "1")
	if errors.Is(err, k8s.ErrTooManyObjects) {
		response.JSON(w, http.StatusUnprocessableEntity, map[string]string{"detail": k8s.ErrTooManyObjects.Error(), "code": "too_many_objects"})
		return
	}
	if err != nil {
		h.handleError(w, err)
		return
	}
	response.JSON(w, http.StatusOK, out)
}

// appMemberNames is every object names= carries; the handler and the namespace rule read it alike.
func appMemberNames(r *http.Request) []string {
	var out []string
	for _, v := range r.URL.Query()["names"] {
		out = append(out, splitList(v)...)
	}
	return out
}

// writeAppFilterFailure answers what keeps the application filter from answering now.
func writeAppFilterFailure(w http.ResponseWriter, err error) bool {
	switch {
	case errors.Is(err, k8s.ErrAppsReading):
		response.JSON(w, http.StatusAccepted, map[string]bool{"reading": true})
	case errors.Is(err, k8s.ErrAppsBusy):
		response.JSON(w, http.StatusServiceUnavailable, map[string]string{"detail": k8s.ErrAppsBusy.Error(), "code": "app_filter_busy"})
	case errors.Is(err, k8s.ErrTooManyObjects):
		response.JSON(w, http.StatusUnprocessableEntity, map[string]string{"detail": k8s.ErrTooManyObjects.Error(), "code": "too_many_objects"})
	default:
		return false
	}
	return true
}
