package redact

import (
	"encoding/json"
	"os"
	"reflect"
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

func TestWrittenFormsInDecodedMembers(t *testing.T) {
	sameAsCases(t, "redact_written_cases.json")
}

// sameAsCases runs a fixture's "objects" through Object.
func sameAsCases(t *testing.T, file string) {
	t.Helper()
	raw, err := os.ReadFile("../../ai-service/tests/fixtures/" + file)
	if err != nil {
		t.Fatal(err)
	}
	var cases struct {
		Objects []struct {
			Name        string
			Input, Want any
		} `json:"objects"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases.Objects {
		if got, _ := Object(c.Input, Options{Enabled: true}); !reflect.DeepEqual(got, c.Want) {
			t.Errorf("%s: got %v, want %v", c.Name, got, c.Want)
		}
	}
}

func TestWrittenFormsTimeGrowsWithLength(t *testing.T) {
	units := []string{
		"password: ", "**password**: ", "비밀번호: ", ":", "a", " ", "| password ", "| password | x |\n", "curl -u ", "curl ",
		"curl -u a", "-u a:", "mysql -p", " --password ", "--a-", "Authorization: ", "password:\n", "`token`: `", "\\\n",
		"Cookie: a=", "cookie: ;", "curl -u a:b ; ", "| \"", "-H x-token:", "sshpass -v ", "a-", "password: a-",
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

// A long run a rule reads to its end and then does not take.
func TestWrittenFormsTimeOnARunThatFailsAtItsEnd(t *testing.T) {
	heads := []string{
		"API key: ", "토큰: ", "**password**: ", "| password | ", "| token | ", "app --password ", "app --token ", "curl -u ",
		"curl -u a:", "mysql -p", "Cookie: ", "Cookie: a=", "Authorization: ", "curl -H x-token:", "password:\n  ",
		"token:\n  ", `["app","--token","`, "- --token\n- ",
		`app --password "$(`, "mysql -p'$(", `["app","--password","$(`,
	}
	for _, head := range heads {
		for _, unit := range []string{"a", "A", "Aa", "a-", "aA", "1", " ", "-", "_", "=", ":", ".", "\t", "(", "(a)", "$(", "((", "{{", "${a}"} {
			for _, size := range []int{40, 20_000} {
				text := head + strings.Repeat(unit, size/len(unit)) + "1!"
				started := time.Now()
				Text(text, Options{Enabled: true})
				if took := time.Since(started); took > 2*time.Second {
					t.Errorf("%q + %q x %d: %s", head, unit, size, took)
				}
			}
		}
	}
}
