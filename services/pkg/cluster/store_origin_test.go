package cluster

import (
	"encoding/json"
	"os"
	"testing"
)

// The screen and ai-service read the same table (frontend/src/utils/storeAddress.ts, model_config_policy.same_origin).
func TestSameStoreAddressAnswersTheSharedCases(t *testing.T) {
	raw, err := os.ReadFile("../../../frontend/src/utils/storeAddress.cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name string `json:"name"`
		Old  string `json:"old"`
		New  string `json:"new"`
		Same bool   `json:"same"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) == 0 {
		t.Fatal("no cases")
	}
	for _, c := range cases {
		if got := SameStoreOrigin(c.Old, c.New); got != c.Same {
			t.Errorf("%s: SameStoreOrigin(%q, %q) = %v, want %v", c.Name, c.Old, c.New, got, c.Same)
		}
	}
}
