package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// A scoped overview whose read of one namespace fails is that failure, not a count without the namespace; a refusal is
// still left out of the count.
func TestScopedOverviewFailsWithAFailedRead(t *testing.T) {
	for _, resource := range []string{"namespaces", "pods", "services", "deployments", "persistentvolumeclaims"} {
		for _, c := range []struct {
			code   int
			reason string
		}{{429, "TooManyRequests"}, {500, "InternalError"}, {403, "Forbidden"}, {404, "NotFound"}} {
			// a namespace of the grant that was deleted is left out, not an error
			if c.code == 404 && resource != "namespaces" {
				continue
			}
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				// namespace b's read of the resource: its Namespace, or its list
				if strings.HasSuffix(r.URL.Path, "/namespaces/b/"+resource) || resource == "namespaces" && strings.HasSuffix(r.URL.Path, "/namespaces/b") {
					w.WriteHeader(c.code)
					_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"` + c.reason + `","code":` + strconv.Itoa(c.code) + `}`))
					return
				}
				_, _ = w.Write([]byte(`{"items":[]}`))
			}))
			cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, QPS: -1})
			if err != nil {
				t.Fatal(err)
			}
			s := &Service{}
			s.defaultBundle.Store(&clientBundle{clientset: cs})
			got, err := s.getScopedOverviewUncached(context.Background(), []string{"a", "b"})
			srv.Close()
			if c.code != 403 && c.code != 404 && (err == nil || got != nil || apierrors.IsForbidden(err)) {
				t.Errorf("%s %d: overview %v, error %v", resource, c.code, got, err)
			}
			if (c.code == 403 || c.code == 404) && err != nil {
				t.Errorf("%s: a refusal: %v", resource, err)
			}
		}
	}
}
