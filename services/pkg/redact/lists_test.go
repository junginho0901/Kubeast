package redact

import (
	"encoding/json"
	"fmt"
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
	for _, unit := range []string{"[", "[\\\"", "[\\\"-", "\\\"-", "[\"--a\",", "- --password\n", "- a\n", "- --x\n- y\n", "args: [", "[\"-", "\"-", "command: [\"mysql\"]\n"} {
		text := strings.Repeat(unit, 200_000/len(unit))
		started := time.Now()
		Text(text, Options{Enabled: true})
		if took := time.Since(started); took > 10*time.Second {
			t.Errorf("%q: %s", unit, took)
		}
	}
}

// A JSON answer is masked where a command's arguments or a header stand, and references stay.
func TestListFormsInJSONAnswers(t *testing.T) {
	const v, p = "Qz7demo-pw", "<REDACTED:password>"
	cases := []struct{ name, input, want string }{
		{"mysql args before command", `{"args":["-uroot","-p@","db1"],"command":["mysql"]}`, ""},
		{"indented flag", "{\n  \"args\": [\n    \"--password\",\n    \"@\"\n  ],\n  \"command\": [\n    \"app\"\n  ]\n}", ""},
		{"a list alone", "[\n  \"app\",\n  \"--password\",\n  \"@\"\n]", ""},
		{"a list under another key", `{"argv":["redis-cli","-a","@"],"n":3}`, ""},
		{"a list under items", `{"items":["app","--password","@"]}`, ""},
		{"a header under a Secret", `{"kind":"Secret","value":{"authorization":"Bearer @"}}`, `{"kind":"Secret","value":{"authorization":"Bearer <REDACTED:token>"}}`},
		{"a list in a string", `{"x":"{\"args\":[\"--password\",\"@\"]}"}`, ""},
		{"a cookie member", `{"headers":{"Cookie":"session=@"}}`, `{"headers":{"Cookie":"session=<REDACTED:cookie>"}}`},
		{"a header as name and value", `{"name":"Authorization","value":"Bearer @"}`, `{"name":"Authorization","value":"Bearer <REDACTED:token>"}`},
	}
	o := Options{Enabled: true}
	for _, c := range cases {
		in := strings.ReplaceAll(c.input, "@", v)
		want := c.want
		if want == "" {
			want = strings.ReplaceAll(c.input, "@", p)
		}
		got, st, ok := JSONNumbered(in, o, nil)
		if !ok || got != want || st.Count != 1 {
			t.Errorf("%s: ok %v count %d got %q, want %q", c.name, ok, st.Count, got, want)
		}
		var decoded any
		if err := json.Unmarshal([]byte(in), &decoded); err != nil {
			t.Fatal(err)
		}
		masked, _ := Object(decoded, o)
		if strings.Contains(fmt.Sprint(masked), v) {
			t.Errorf("%s: decoded %v", c.name, masked)
		}
	}
	for _, text := range []string{
		`{"command":["app"],"args":["--password","$(DB_PASSWORD)"]}`,
		`{"command":["mysql"],"args":["-p$(DB_PASSWORD)","db1"]}`,
		`["app","--password-file","/etc/pw"]`,
		`["app","--password","$(cat '/run/pw')"]`,
		`{"items":["a","b"],"args":["--no-password","db1"]}`,
		`{"headers":{"Cookie":"session=expired"}}`,
	} {
		if got, st, ok := JSONNumbered(text, o, nil); !ok || got != text || st.Count != 0 {
			t.Errorf("kept %q: got %q", text, got)
		}
	}
}

// An argument of a JSON answer goes through every rule, and a header given as a list is read item by item.
func TestListFormsInJSONAnswersWholeArguments(t *testing.T) {
	const v = "Qz7demo-pw12345"
	o := Options{Enabled: true}
	for _, input := range []string{
		`["curl","-H","Authorization: Bearer @ password=@","https://svc/x"]`,
		`{"command":["curl"],"args":["-H","Authorization: Bearer @\nX-Api-Key: @"]}`,
		`{"headers":{"Authorization":["Bearer @"]}}`,
		`{"headers":{"Cookie":["session=@"],"Set-Cookie":["sid=@; Path=/"]}}`,
		`{"Cookie":["session=@","-a",["x"]]}`,
		`{"authorization":["--password","x","Bearer @"]}`,
	} {
		in := strings.ReplaceAll(input, "@", v)
		got, _, ok := JSONNumbered(in, o, nil)
		if !ok || strings.Contains(got, v) || !json.Valid([]byte(got)) {
			t.Errorf("%s: got %q", input, got)
		}
	}
	for _, text := range []string{`{"authorization":["read","write"],"cookie":["RBAC"]}`, `{"headers":{"Authorization":["Bearer $(TOKEN)"]}}`} {
		if got, st, ok := JSONNumbered(text, o, nil); !ok || got != text || st.Count != 0 {
			t.Errorf("kept %q: got %q", text, got)
		}
	}
}
