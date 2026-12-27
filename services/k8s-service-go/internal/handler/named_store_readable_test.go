package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// A log or trace read that names a store is not answered by another one while the cluster's stores cannot be read.
func TestANamedLogOrTraceStoreIsNotAnsweredByAnotherWhileUnreadable(t *testing.T) {
	problem := func(context.Context, string) error { return k8s.ErrStoresUnreadable }
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	for target, want := range map[string]int{
		"/api/v1/namespaces/a/logsearch?source=audit": http.StatusServiceUnavailable,
		"/api/v1/traces/search?source=audit":          http.StatusServiceUnavailable,
		"/api/v1/namespaces/a/logsearch":              http.StatusOK,
		"/api/v1/policyreports?source=kyverno":        http.StatusOK,
	} {
		w := httptest.NewRecorder()
		namedStoreReadable(problem, next).ServeHTTP(w, httptest.NewRequest(http.MethodGet, target, nil))
		if w.Code != want {
			t.Errorf("%s: %d, want %d", target, w.Code, want)
		}
	}
}
