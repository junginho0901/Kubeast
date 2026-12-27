package main

import (
	"encoding/json"
	"testing"
)

// A count or a check the report did not read is told as null, not 0; one that was read keeps its 0.
func TestHygieneNotReadIsNotZero(t *testing.T) {
	var report map[string]interface{}
	if err := json.Unmarshal([]byte(`{"counts":{"critical":0,"warning":2,"info":0,"exempt":0,"not_read":["critical","warning"]},
		"checks":[{"id":"a","findings":0,"exempt":0,"not_read":true},{"id":"b","findings":0,"exempt":0}],"findings":[]}`), &report); err != nil {
		t.Fatal(err)
	}
	signedOff := countsOf(report["counts"])
	cutHygieneReport(report, map[string]interface{}{})
	got, _ := json.Marshal(map[string]interface{}{"report": report, "signed_off": signedOff})
	want := `{"report":{"checks":[{"exempt":null,"findings":null,"id":"a","not_read":true},{"exempt":0,"findings":0,"id":"b"}],` +
		`"counts":{"critical":null,"exempt":0,"info":0,"not_read":["critical","warning"],"warning":2},"findings":[],"findings_total":0},` +
		`"signed_off":{"critical":null,"exempt":0,"info":0,"not_read":["critical","warning"],"warning":2}}`
	if string(got) != want {
		t.Errorf("got %s", got)
	}
}
