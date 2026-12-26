package k8s

import (
	"encoding/json"
	"os"
	"testing"
)

// ai-service refuses the same addresses before it stores one: its test reads the same file.
func TestValidRunbook_AQueryThatReadsAsACredential(t *testing.T) {
	raw, err := os.ReadFile("../../../ai-service/tests/fixtures/runbook_query_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases struct{ Refused, Kept []string }
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases.Refused) == 0 || len(cases.Kept) == 0 {
		t.Fatal("no cases")
	}
	for _, v := range cases.Refused {
		if validRunbook(v) {
			t.Errorf("taken: %s", v)
		}
	}
	for _, v := range cases.Kept {
		if !validRunbook(v) {
			t.Errorf("refused: %s", v)
		}
	}
}
