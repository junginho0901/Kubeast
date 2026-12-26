package main

import "testing"

// The block the report window draws from the object's annotations is for a person: the tools answer a report with it
// as they answer one without.
func TestInvestigationReportLeavesTheServiceContextOut(t *testing.T) {
	detail := map[string]interface{}{"id": "inv-1", "status": "done", "report": "## Summary", "tool_calls": []interface{}{}}
	without, err := marshalInvestigationReport(detail)
	if err != nil {
		t.Fatal(err)
	}
	detail["service_context"] = map[string]interface{}{"owner": map[string]interface{}{"value": "PLANTED-OWNER", "source": "annotation"}}
	with, err := marshalInvestigationReport(detail)
	if err != nil {
		t.Fatal(err)
	}
	if with != without {
		t.Fatalf("with the block:\n%s\nwithout:\n%s", with, without)
	}
}
