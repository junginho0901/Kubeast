package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// A topology whose Deployments or Pods could not be listed is an error, not a graph without them.
func TestATopologyThatCouldNotListIsAnError(t *testing.T) {
	for _, refused := range []string{"deployments", "pods"} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch p := r.URL.Path; {
			case strings.HasSuffix(p, "/services/web"):
				_, _ = w.Write([]byte(`{"metadata":{"name":"web"},"spec":{"selector":{"app":"web"}}}`))
			case strings.HasSuffix(p, "/deployments/web"):
				_, _ = w.Write([]byte(`{"metadata":{"name":"web"},"spec":{"selector":{"matchLabels":{"app":"web"}}}}`))
			case strings.HasSuffix(p, "/"+refused):
				w.WriteHeader(http.StatusInternalServerError)
			default:
				_, _ = w.Write([]byte(`{"metadata":{},"items":[]}`))
			}
		}))
		t.Cleanup(srv.Close)
		k := kubernetes.NewForConfigOrDie(&rest.Config{Host: srv.URL, QPS: -1})
		s := &Service{}
		s.defaultBundle.Store(&clientBundle{clientset: k})
		if _, err := s.GetServiceTopology(context.Background(), "a", "web"); err == nil {
			t.Errorf("service topology, %s not listed: no error", refused)
		}
		if _, err := s.GetDeploymentTopology(context.Background(), "a", "web"); (err == nil) != (refused == "deployments") {
			t.Errorf("deployment topology, %s not listed: %v", refused, err)
		}
	}
}
