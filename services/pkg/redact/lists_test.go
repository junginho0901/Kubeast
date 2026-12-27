package redact

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

// The same cases run in ai-service (test_redact_lists.py).
func TestListForms(t *testing.T) {
	raw, err := os.ReadFile("../../ai-service/tests/fixtures/redact_list_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases struct {
		Masked []struct{ Name, Input, Want string } `json:"masked"`
		Kept   []string                             `json:"kept"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	o := Options{Enabled: true}
	for _, c := range cases.Masked {
		got, st := Text(c.Input, o)
		if got != c.Want || st.Count < 1 {
			t.Errorf("%s: got %q, want %q", c.Name, got, c.Want)
		}
		if again, _ := Text(got, o); again != got {
			t.Errorf("%s: a second pass gave %q", c.Name, again)
		}
	}
	for _, text := range cases.Kept {
		if got, _ := Text(text, o); got != text {
			t.Errorf("kept %q: got %q", text, got)
		}
	}
	sameAsCases(t, "redact_list_cases.json")
}

func TestListFormsTimeGrowsWithLength(t *testing.T) {
	for _, unit := range []string{"[", "[\"--a\",", "- --password\n", "- a\n", "- --x\n- y\n", "args: [", "[\"-", "\"-", "command: [\"mysql\"]\n"} {
		text := strings.Repeat(unit, 200_000/len(unit))
		started := time.Now()
		Text(text, Options{Enabled: true})
		if took := time.Since(started); took > 10*time.Second {
			t.Errorf("%q: %s", unit, took)
		}
	}
}
