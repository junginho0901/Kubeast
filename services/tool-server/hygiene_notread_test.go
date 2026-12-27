package main

import (
	"encoding/json"
	"testing"
)

// A count none of whose lists were read, and a check not read, are told as null, not 0; a count read in part keeps its number.
func TestHygieneNotReadIsNotZero(t *testing.T) {
	var report map[string]interface{}
	if err := json.Unmarshal([]byte(`{"counts":{"critical":0,"warning":0,"info":0,"exempt":0,"critical_not_read":2,"warning_not_read":1},
		"checks":[{"id":"a","findings":0,"exempt":0,"not_read":true},{"id":"b","findings":0,"exempt":0}],"findings":[]}`), &report); err != nil {
		t.Fatal(err)
	}
	signedOff := countsOf(report["counts"])
	cutHygieneReport(report, map[string]interface{}{})
	got, _ := json.Marshal(map[string]interface{}{"report": report, "signed_off": signedOff})
	want := `{"report":{"checks":[{"exempt":null,"findings":null,"id":"a","not_read":true},{"exempt":0,"findings":0,"id":"b"}],` +
		`"counts":{"critical":null,"critical_not_read":2,"exempt":0,"info":0,"warning":0,"warning_not_read":1},"findings":[],"findings_total":0},` +
		`"signed_off":{"critical":null,"critical_not_read":2,"exempt":0,"info":0,"warning":0,"warning_not_read":1}}`
	if string(got) != want {
		t.Errorf("got %s", got)
	}
}
