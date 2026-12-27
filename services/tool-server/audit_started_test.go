package main

import "testing"

// The two rows of one write reach the AI with their phase and the request id they share.
func TestAuditEntryOfAPhasedRowKeepsPhaseAndRequestID(t *testing.T) {
	for _, phase := range []string{"started", "finished"} {
		e := condenseAuditEntry(map[string]interface{}{"ID": float64(1), "Action": "helm.release.rollback", "RequestID": "abc123",
			"After": map[string]interface{}{"phase": phase, "toRevision": float64(2)}})
		if e["phase"] != phase || e["request_id"] != "abc123" {
			t.Errorf("%s: %v", phase, e)
		}
	}
	e := condenseAuditEntry(map[string]interface{}{"ID": float64(2), "Action": "k8s.pod.delete", "RequestID": "abc123"})
	if _, ok := e["request_id"]; ok || e["phase"] != nil {
		t.Errorf("a row with no phase: %v", e)
	}
}
