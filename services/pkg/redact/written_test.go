package redact

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

// The same cases run in ai-service (test_redact_written.py).
func TestWrittenForms(t *testing.T) {
	raw, err := os.ReadFile("../../ai-service/tests/fixtures/redact_written_cases.json")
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
}

func TestWrittenFormsTimeGrowsWithLength(t *testing.T) {
	units := []string{
		"password: ", "**password**: ", "비밀번호: ", ":", "a", " ", "| password ", "| password | x |\n", "curl -u ", "curl ",
		"curl -u a", "-u a:", "mysql -p", " --password ", "--a-", "Authorization: ", "password:\n", "`token`: `", "\\\n",
	}
	for _, unit := range units {
		text := "curl mysql " + strings.Repeat(unit, 200_000/len(unit))
		started := time.Now()
		Text(text, Options{Enabled: true})
		took := time.Since(started)
		t.Logf("%q: %s", unit, took)
		if took > 10*time.Second {
			t.Errorf("%q: %s", unit, took)
		}
	}
}
