package redact

import (
	"encoding/json"
	"fmt"
	"math/rand"
	"os"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"
)

// Python twin: services/ai-service/tests/test_redact_floor.py.

func floorText(s string) string {
	out, _ := Text(s, Options{Enabled: true, reading: readFloor})
	return out
}

func TestSharedFloorTexts(t *testing.T) {
	raw, err := os.ReadFile("../../ai-service/tests/fixtures/redact_floor_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct{ Name, Input, Floor, Want string }
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		// Floor is what 0.9.1 answers, taken from its tag and not written again
		if got := floorText(c.Input); got != c.Floor {
			t.Errorf("%s: 0.9.1's reading\n got %q\nwant %q", c.Name, got, c.Floor)
		}
		if got, _ := Text(c.Input, Options{Enabled: true}); got != c.Want {
			t.Errorf("%s:\n got %q\nwant %q", c.Name, got, c.Want)
		}
	}
}

func TestSharedFloorDocuments(t *testing.T) {
	raw, err := os.ReadFile("../../ai-service/tests/fixtures/redact_floor_doc_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name, Input, Hidden string
		Want                any
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		// Want is a document's answer, read as JSON; Hidden is what the answer to a text does not show
		if c.Want == nil {
			if got, _ := Text(c.Input, Options{Enabled: true}); strings.Contains(got, c.Hidden) {
				t.Errorf("%s: %q is shown", c.Name, c.Hidden)
			}
			continue
		}
		out, _, ok := JSON(c.Input, Options{Enabled: true})
		var got any
		if err := json.Unmarshal([]byte(out), &got); !ok || err != nil || !reflect.DeepEqual(got, c.Want) {
			t.Errorf("%s:\n got %s", c.Name, out)
		}
	}
}

var floorPieces = []string{
	"password", "token", "DB_PASSWORD", "api_key", "host", "name", "value", "--password", " -p", `"`, `\"`, "'", ":", "=", " ", " ", ",", "{", "}", "[", "]",
	"\n", "\n  ", "\r\n", `\n`, `\`, "password: ", "password=", `"password":"`, "- name: ", "\n  value: ", "<REDACTED:", "<REDACTED:password>", "<EMAIL_1>",
	">", " x ", ".", "|", "**", "`", "비밀번호", ": ", "é", "é", "😀", "!@#", "://", "user:", "@", "mysql -u a -p", "curl -u ", "Authorization: Bearer ",
	`\u0041`, `\x41`, "%", "\xff", "\xc3", "\x00", `\'`, `\/`,
}

func TestAWordTheOlderRulesDoNotShowIsNotShown(t *testing.T) {
	words := regexp.MustCompile(`Zq[0-9]+k`)
	for _, few := range []bool{false, true} {
		r := rand.New(rand.NewSource(1))
		for n := 0; n < 3000; n++ {
			var b strings.Builder
			for i, k := 0, 3+r.Intn(28); i < k; i++ {
				switch {
				case r.Intn(4) != 0:
					b.WriteString(floorPieces[r.Intn(len(floorPieces))])
				case few:
					fmt.Fprintf(&b, "Zq%dk", r.Intn(3))
				default:
					fmt.Fprintf(&b, "Zq%dk", i)
				}
			}
			s := b.String()
			shown := map[string]bool{}
			for _, w := range words.FindAllString(floorText(s), -1) {
				shown[w] = true
			}
			out, _ := Text(s, Options{Enabled: true})
			for _, w := range words.FindAllString(out, -1) {
				if !shown[w] {
					t.Fatalf("%q is shown: %q -> %q", w, s, out)
				}
			}
		}
	}
}

// The two languages read an escaped apostrophe each as its YAML library does, so these answers are Go's alone.
func TestAnEscapedApostropheInADoubleQuotedValue(t *testing.T) {
	s := "log: \"user\\'s config:\\n  client_secret: Zq7demoLm8demo\\n  host: db\""
	want := "log: \"user's config:\\n  client_secret: <REDACTED:client_secret>\\n  host: db\""
	if got := floorText(s); got != want {
		t.Errorf("0.9.1's reading\n got %q\nwant %q", got, want)
	}
	if got, _ := Text(s, Options{Enabled: true}); got != want {
		t.Errorf("got %q\nwant %q", got, want)
	}
}

// Go's YAML library refuses an escaped slash, so such a value is read as written: these answers are Go's alone.
func TestAnEscapedSlashInADoubleQuotedValue(t *testing.T) {
	s := `log: "authtoken=ab12\"cd34\tef56gh\nzone=a\/b"`
	want := `log: "authtoken=<REDACTED:authtoken>"`
	if got, _ := Text(s, Options{Enabled: true}); got != want {
		t.Errorf("got %q\nwant %q", got, want)
	}
}

func TestTheLetterAnEscapeSpells(t *testing.T) {
	for in, want := range map[string]rune{`\n`: 0, `\x41`: 'A', `\u00e9`: 'é', `\uffff`: 0xffff, `\U0001F600`: 0, `\Uffffffff`: 0} {
		if end, got := escapeEnd(in, 0); end != len(in) || got != want {
			t.Errorf("%s: got %d, %q", in, end, got)
		}
	}
}

func TestDecodedAndJSONValuesAreHeldToBothReadings(t *testing.T) {
	s, want := `,PASSWORD:"aaaa1111\\\"`, `,PASSWORD:"<REDACTED:PASSWORD>"`
	got, _ := Object(map[string]any{"note": s}, Options{Enabled: true})
	if v := got.(map[string]any)["note"]; v != want {
		t.Errorf("Object: got %q, want %q", v, want)
	}
	// a member of a JSON answer, in a document held as a string
	doc, _ := json.Marshal(map[string]any{"metadata": map[string]any{"annotations": map[string]string{
		"kubectl.kubernetes.io/last-applied-configuration": `{"data": {"a": "https://u:=aa1111\nbb@h/p\n- --DB_PASSWORD\n- x"}}`,
	}}})
	out, _, ok := JSON(string(doc), Options{Enabled: true})
	if !ok || strings.Contains(out, "aa1111") {
		t.Errorf("JSON: got %q", out)
	}
}

func TestTimeWithManyNames(t *testing.T) {
	var text, now strings.Builder
	for i := 0; i < 30000; i++ {
		n := strings.Map(func(r rune) rune { return r - '0' + 'a' }, fmt.Sprint(i))
		fmt.Fprintf(&text, "%s_password Zq%dk\n", n, i)
		fmt.Fprintf(&now, "%s_password <REDACTED:%s_password>\n", n, n)
	}
	floor := strings.Replace(text.String(), "Zq0k", "<REDACTED:password>", 1)
	start := time.Now()
	keepHidden(text.String(), now.String(), floor)
	if d := time.Since(start); d > 5*time.Second {
		t.Errorf("took %v", d)
	}
}
