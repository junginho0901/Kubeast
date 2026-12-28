package k8s

import (
	"testing"
	"time"
)

// A reporter that fills the namespace of an event about a cluster-scoped object must not make it another object: the row
// would not be found in the list read without one, and a node that is there would be said to be gone.
func TestMergeEvents_AClusterScopedObjectHasNoNamespace(t *testing.T) {
	now := time.Now().UTC()
	event := func(kind, name string) map[string]interface{} {
		return map[string]interface{}{"type": "Warning", "reason": "R", "message": "m", "count": 1, "last_timestamp": now.Add(-2 * time.Minute).Format(time.RFC3339),
			"involved_object": map[string]interface{}{"kind": kind, "namespace": "default", "name": name, "api_version": "v1"}}
	}
	issues := mergeEvents(nil, []map[string]interface{}{event("Node", "n1"), event("PersistentVolume", "pv1"), event("Pod", "p1")}, now, time.Hour)
	want := map[string]string{"Node/n1": "", "PersistentVolume/pv1": "", "Pod/default/p1": "default"}
	for _, is := range issues {
		if ns, ok := want[is.ID]; !ok || ns != is.Namespace {
			t.Errorf("row %q in namespace %q", is.ID, is.Namespace)
		}
	}
	listed := &listedObjects{}
	listed.add("Node", "", "n1")
	if !listed.has(issueID("Node", "default", "n1")) {
		t.Error("a node that is listed is not found by its event's ID")
	}
}
