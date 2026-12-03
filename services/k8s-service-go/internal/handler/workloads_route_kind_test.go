package handler_test

import (
	"net/http"
	"slices"
	"strings"
	"testing"
)

// A StatefulSet's revisions and rollback in a namespace named like another kind's plural read and change the
// StatefulSet's ControllerRevisions, not a Deployment's ReplicaSets, and the row names the StatefulSet.
func TestRevisionsAndRollbackReadTheKindFromTheRoute(t *testing.T) {
	rig := newScopeRig(t, payloadFor(), nil)
	if w := rig.do(http.MethodGet, "/api/v1/namespaces/deployments/statefulsets/web/revisions", ""); w.Code != http.StatusOK {
		t.Fatalf("revisions: %d %s", w.Code, w.Body.String())
	}
	rig.do(http.MethodPost, "/api/v1/namespaces/deployments/statefulsets/web/rollback", `{"revision":1}`)
	rig.api.mu.Lock()
	var paths []string
	for _, c := range rig.api.calls {
		paths = append(paths, c.path)
	}
	rig.api.mu.Unlock()
	if !slices.Contains(paths, "/apis/apps/v1/namespaces/deployments/controllerrevisions") {
		t.Errorf("no ControllerRevisions read: %v", paths)
	}
	for _, p := range paths {
		if strings.HasSuffix(p, "/replicasets") {
			t.Errorf("a Deployment's ReplicaSets were read: %v", paths)
		}
	}
	actions := rig.audit.actions()
	if !slices.Contains(actions, "k8s.statefulset.rollback") || slices.Contains(actions, "k8s.deployment.rollback") {
		t.Errorf("rows %v, want the StatefulSet's rollback", actions)
	}
}
