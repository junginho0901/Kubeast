package gatewayrow

import (
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

func condOf(kind, status string) interface{} {
	return map[string]interface{}{"type": kind, "status": status}
}

// The same cases as frontend/src/pages/gateway/gatewayBroken.test.ts: the list and a live update say the same.
func TestAConditionThatDoesNotHoldIsShown(t *testing.T) {
	route := func(parents ...[]interface{}) map[string]interface{} {
		ps := []interface{}{}
		for _, c := range parents {
			ps = append(ps, map[string]interface{}{"conditions": c})
		}
		return Route(&unstructured.Unstructured{Object: map[string]interface{}{"status": map[string]interface{}{"parents": ps}}})
	}
	ok := []interface{}{condOf("Accepted", "True"), condOf("ResolvedRefs", "True")}
	for name, c := range map[string]struct {
		row                map[string]interface{}
		status             string
		accepted, resolved bool
	}{
		"healthy":         {route(ok), "Accepted", true, true},
		"missing backend": {route([]interface{}{condOf("Accepted", "True"), condOf("ResolvedRefs", "False")}), "ResolvedRefs(False)", true, false},
		// Accepted=True beside PartiallyInvalid=True: some rules were dropped
		"partially invalid":  {route([]interface{}{condOf("Accepted", "True"), condOf("ResolvedRefs", "True"), condOf("PartiallyInvalid", "True")}), "PartiallyInvalid", true, true},
		"one parent drops":   {route(ok, []interface{}{condOf("Accepted", "True"), condOf("PartiallyInvalid", "True")}), "PartiallyInvalid", true, true},
		"not invalid":        {route([]interface{}{condOf("Accepted", "True"), condOf("PartiallyInvalid", "False")}), "Accepted", true, false},
		// the controller has not decided yet
		"accepted unknown": {route([]interface{}{condOf("Accepted", "Unknown"), condOf("ResolvedRefs", "True")}), "Unknown", false, true},
		"one parent refuses": {route(ok, []interface{}{condOf("Accepted", "False"), condOf("ResolvedRefs", "True")}), "Accepted(False)", false, true},
	} {
		if c.row["status"] != c.status || c.row["accepted"] != c.accepted || c.row["resolved_refs"] != c.resolved {
			t.Errorf("%s: status %v accepted %v resolved %v", name, c.row["status"], c.row["accepted"], c.row["resolved_refs"])
		}
	}
	gw := Gateway(&unstructured.Unstructured{Object: map[string]interface{}{"status": map[string]interface{}{
		"conditions": []interface{}{condOf("Accepted", "True"), condOf("Programmed", "False")},
	}}})
	if gw["status"] != "Programmed(False)" {
		t.Errorf("gateway not programmed: %v", gw["status"])
	}
}
