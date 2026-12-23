package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

const k8sServiceDown = "http://127.0.0.1:1/health"

// The setup wizard's connection step names why k8s-service did not answer, not where it is.
func TestRolloutStatusLeavesOutWhereK8sServiceIs(t *testing.T) {
	h := NewSetupHandler(config.Config{K8sServiceHealthURL: k8sServiceDown}, nil, nil, &memAuditStore{})
	w := httptest.NewRecorder()
	h.RolloutStatus(w, reviewRequest(http.MethodGet, "/auth/setup/rollout-status", auth.PermissionMatrix{"*": {auth.PermClustersCreate}}))
	body := w.Body.String()
	if w.Code != http.StatusOK || !strings.Contains(body, "server unreachable (connection refused)") {
		t.Fatalf("%d %s", w.Code, body)
	}
	for _, leak := range []string{"127.0.0.1", "dial", "/health"} {
		if strings.Contains(body, leak) {
			t.Errorf("answer holds %q: %s", leak, body)
		}
	}
}

// A cluster Test or the wizard's probe goes through k8s-service; its failure to answer does not name its address, and
// the cluster's own answer that k8s-service relays stays whole for the registrar.
func TestProbeFailureLeavesOutWhereK8sServiceIs(t *testing.T) {
	r := httptest.NewRequest(http.MethodPost, "/api/v1/clusters/x/test", nil)
	_, err := probeCluster(r, config.Config{K8sServiceURL: "http://127.0.0.1:1"}, "x")
	if err == nil {
		t.Fatal("no error")
	}
	got := probeFailed(err).Message
	if got != "k8s-service unreachable: server unreachable (connection refused)" {
		t.Errorf("message = %q", got)
	}
}
