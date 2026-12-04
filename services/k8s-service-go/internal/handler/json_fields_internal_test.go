package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The internal kubeconfig probe, which main.go serves outside the protected routes, refuses a field it does not read
// as the console's routes do, and asks for the kubeconfig as before.
func TestTheKubeconfigProbeRefusesAFieldItDoesNotRead(t *testing.T) {
	h := &Handler{}
	for _, c := range []struct {
		body, want string
	}{
		{`{"kubeconfig":"apiVersion: v1","mode":"external"}`, `{"detail":"invalid request body: unknown field \"mode\""}` + "\n"},
		{`{"kubeconfig":"apiVersion: v1"} {}`, `{"detail":"invalid request body: the body holds more than one JSON value"}` + "\n"},
		{`{"kubeconfig":" "}`, `{"detail":"kubeconfig required"}` + "\n"},
		{`not json`, `{"detail":"kubeconfig required"}` + "\n"},
	} {
		w := httptest.NewRecorder()
		h.ValidateKubeconfig(w, hygieneRequest(http.MethodPost, "/internal/clusters/validate", []byte(c.body), auth.PermClustersCreate))
		if w.Code != http.StatusBadRequest || w.Body.String() != c.want {
			t.Errorf("%s: %d %s", c.body, w.Code, w.Body)
		}
	}
}
