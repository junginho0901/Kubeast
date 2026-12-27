package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"unicode/utf8"
)

const listValue = "Qz7demo-pw"

// containersEnding is the answers whose last container carries listValue in args or command, as kubectl writes them,
// each with where its command lists are closed.
func containersEnding(t *testing.T) map[string]struct {
	text   string
	closed int
} {
	t.Helper()
	pod := map[string]any{"spec": map[string]any{"containers": []any{
		map[string]any{"args": []string{"-uroot", "-p" + listValue, "db1"}, "command": []string{"mysql"}, "name": "db"}}}}
	compact, _ := json.Marshal(pod)
	indented, _ := json.MarshalIndent(pod, "", "    ")
	quoted, _ := json.Marshal(map[string]any{"metadata": map[string]any{"annotations": map[string]string{"last": string(compact)}}})
	twice, _ := json.Marshal(map[string]string{"said": string(quoted)})
	texts := map[string][2]string{
		"compact": {string(compact), `"mysql"]`}, "indented": {string(indented), "\"mysql\"\n                ]"},
		"in a string": {string(quoted), `]}}"`}, "in two strings": {string(twice), `]}}\"`},
		"yaml":               {"spec:\n  containers:\n  - args:\n    - -uroot\n    - -p" + listValue + "\n    - db1\n    command:\n    - mysql\n    name: db\n  dnsPolicy: x\n", "\n    n"},
		"yaml command first": {"spec:\n  containers:\n  - command: [\"sh\", \"-c\", \"x\"]\n    args:\n    - --password\n    - " + listValue + "\n    name: db\n  dnsPolicy: x\n", "\n    n"},
	}
	out := map[string]struct {
		text   string
		closed int
	}{}
	for name, v := range texts {
		closed := strings.Index(v[0], v[1])
		if closed < 0 {
			t.Fatalf("%s: %q", name, v[0])
		}
		out[name] = struct {
			text   string
			closed int
		}{v[0], closed + len(v[1])}
	}
	return out
}

func TestACutInsideACommandListLeavesTheListOut(t *testing.T) {
	for name, c := range containersEnding(t) {
		for at := strings.Index(c.text, listValue) + 1; at < c.closed; at++ {
			pad := strings.Repeat("e", outputMaxBytes-at-1) + "\n"
			answer := []byte(pad + c.text)
			for path, got := range map[string]string{
				"answer": capAnswer(answer)[len(pad):],
				"raw":    capOutput(answer)[len(pad):],
				"head":   maskedHead(c.text[:at]+"…", maskedHeadBytes, nil),
			} {
				if strings.Contains(got, listValue[:6]) {
					t.Fatalf("%s, %s, cut at %d: %q", name, path, at, got)
				}
			}
		}
	}
}

func TestClosedListsBeforeACutStay(t *testing.T) {
	for name, c := range containersEnding(t) {
		text := c.text[:c.closed] + "\nand more"
		if got := beforeOpenList(text); got != text {
			t.Fatalf("%s: %q", name, got)
		}
	}
}

func TestACommandListFurtherBackThanTheLookStays(t *testing.T) {
	text := `{"args": ["a", ` + strings.Repeat(`"b", `, openListBytes/4)
	if got := beforeOpenList(text); got != text {
		t.Fatal(len(got))
	}
	for _, words := range []string{"the args: none\nrun the command: now {", "no list here"} {
		if got := beforeOpenList(words); got != words {
			t.Fatalf("%q", got)
		}
	}
}

func TestAKeyAtTheStartOfTheLookIsFound(t *testing.T) {
	list := "args: [" + strings.Repeat("y", openListBytes-len("args: ["))
	for _, before := range []string{"a ", "a\n", ""} {
		if got := beforeOpenList(before + list); got != before {
			t.Fatalf("%q: %d", before, len(got))
		}
	}
}

func TestWhatStandsBehindAClosedListStays(t *testing.T) {
	for _, text := range []string{
		`{"args":["serve"],"error":"connect db: timeout`,
		`{"args":["serve"],"image":"web","command":["app"],"na`,
		"error: unable to run command: [sh -c x] in the pod: connection refused",
		"  - args:\n    - serve\n    image: web:1\n    na",
		`{"args":["serve"]}`,
	} {
		if got := beforeOpenList(text); got != text {
			t.Fatalf("%q: %q", text, got)
		}
	}
}

func TestAnArgsListWhoseCommandIsToComeIsLeftOut(t *testing.T) {
	for _, behind := range []string{``, `,`, `,"comm`, `,"command"`, `,"command":`, `,"command":["mys`, "\n    command:\n    - mys", "\n    command:\n    - mysql\n", "\n  "} {
		args := `{"args":["-p` + listValue + `"]`
		if strings.HasPrefix(behind, "\n") {
			args = "- args:\n    - -p" + listValue
		}
		if got := beforeOpenList(args + behind); strings.Contains(got, listValue) {
			t.Fatalf("%q: %q", behind, got)
		}
	}
	for _, text := range []string{`{"args":["a[0]","-p` + listValue + `"],"x":1`, `{"args":["x]","-p` + listValue + `"`, `{"args":[` + strings.Repeat(`"b",`, longestCommandList/4) + `"c"],"x":1`} {
		if got := beforeOpenList(text); got != "{\"" {
			t.Fatalf("%q", got[:min(len(got), 80)])
		}
	}
}

func TestAnUnendedPrivateKeyIsLeftOutWhereTextIsCut(t *testing.T) {
	said := "key -----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49\nAgEGCCqGSM49AwEHBG0w"
	for path, got := range map[string]string{"head": maskedHead(said+" mo…", maskedHeadBytes, nil),
		"answer": capAnswer([]byte(strings.Repeat("e", outputMaxBytes-len(said)-2) + " " + said + " more"))} {
		if strings.Contains(got, "MIGH") {
			t.Fatalf("%s: %q", path, got[max(0, len(got)-200):])
		}
	}
}

func TestAQuotedValueCutInTwoIsLeftOut(t *testing.T) {
	for _, before := range []string{`password="`, `msg password='`, `{"a":"b","password": "`, `{"said":"{\"password\":\"`, "x\n  password: \"", `token="say \"`} {
		text := before + listValue + " and more words"
		pad := strings.Repeat("e", outputMaxBytes-len(text)-1) + "\n"
		for path, got := range map[string]string{"answer": capAnswer([]byte(pad + text + " tail")), "head": maskedHead(text+" ta…", maskedHeadBytes, nil)} {
			if strings.Contains(got, listValue) {
				t.Fatalf("%s %q: %q", path, before, got[max(0, len(got)-200):])
			}
		}
	}
	for _, whole := range []string{`password="a b" said `, `{"a":"b: ","c":"d e"} `, "don't stop ", "a \"b\" 'c' \"\" ", "a='x\ny z "} {
		if got := openQuotes(whole); got != "" {
			t.Fatalf("%q: %q", whole, got)
		}
	}
	for text, closing := range map[string]string{`{"said":"{\"password\":\"a b `: `\""`, `msg="say 'a b `: `'"`, `it's the '90s job password='a b `: `'`, `'x: 'y' z='a b `: `'`, `{"a":"b: ","c":'d' `: ``, `{"msg":"the '90s "x`: ``, `{"msg":"login password=\"it's a b `: `\""`} {
		if got := openQuotes(text); got != closing {
			t.Fatalf("%q: %q", text, got)
		}
	}
}

// what differs between two errors stays apart, also where the cut falls inside a quoted text
func TestAQuotedTextCutInTwoKeepsItsWords(t *testing.T) {
	tail := strings.Repeat(" more", 2000)
	for _, before := range []string{`{"level":"error","msg":"`, `level=error msg="`, `{"args":["serve"],"error":"`,
		`Loki answered 400: {"status":"error","errorType":"bad_data","error":"`, "job failed in the '90s style runner: ", `{"said":"{\"msg\":\"`} {
		said := before + "disk is full" + tail
		for path, got := range map[string]string{
			"shape": lineShape(said),
			"store": strings.Join(capStoreLines([]string{said[:len(before)+40] + "…"}, nil), ""),
			"head":  maskedHead(said, maskedHeadBytes, nil),
		} {
			if !strings.Contains(got, "disk is full") {
				t.Fatalf("%s %q: %q", path, before, got)
			}
		}
		// the quotes put behind the text for the masking are taken off again
		if got := maskedHead(said, maskedHeadBytes, nil); !strings.HasSuffix(got, "more …") {
			t.Fatalf("head %q ends %q", before, got[len(got)-40:])
		}
		if got := maskOpenQuote(before + "disk is full more"); got != before+"disk is full more" {
			t.Fatalf("open quote %q: %q", before, got)
		}
		if got := capAnswer([]byte(strings.Repeat("e", outputMaxBytes-len(before)-40) + "\n" + said)); !strings.Contains(got, before+"disk is full more") || strings.Contains(got, `more"`) {
			t.Fatalf("answer %q: %q", before, got[len(got)-200:])
		}
	}
}

func TestAnOpenFlagListOrSubstitutionIsLeftOutWhereTextIsCut(t *testing.T) {
	raw, err := os.ReadFile("../ai-service/tests/fixtures/cut_list_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var table struct {
		Cases []struct{ Name, Text, Kept string }
		Cut   []struct{ Name, Text, Secret string }
	}
	if err := json.Unmarshal(raw, &table); err != nil || len(table.Cases) == 0 {
		t.Fatal(err)
	}
	for _, c := range table.Cases {
		if got := beforeOpenList(c.Text); got != c.Kept {
			t.Errorf("%s: %q", c.Name, got)
		}
	}
	limit := outputMaxBytes
	defer func() { outputMaxBytes = limit }()
	for _, c := range table.Cut {
		if got := maskedHead(c.Text+"…", maskedHeadBytes, nil); strings.Contains(got, c.Secret) {
			t.Errorf("%s: head %q", c.Name, got)
		}
		outputMaxBytes = len(c.Text)
		if got := capAnswer([]byte(c.Text + "x")); strings.Contains(got, c.Secret) {
			t.Errorf("%s: answer %q", c.Name, got)
		}
	}
	outputMaxBytes = limit
	said := `run ["app", "--password", "Qz7demo-pw",` + strings.Repeat(` "more",`, 2000)
	if got := maskedHead(said, maskedHeadBytes, nil); got != "run …" {
		t.Errorf("head %q", got)
	}
	if got := capAnswer([]byte(strings.Repeat("e", outputMaxBytes-200) + "\n" + said)); strings.Contains(got, "Qz7demo") || !strings.Contains(got, "run \n… [output truncated") {
		t.Errorf("answer %q", got[len(got)-200:])
	}
}

func TestALongLineKeepsItsCharactersWhereItIsMaskedForACut(t *testing.T) {
	limit := outputMaxBytes
	defer func() { outputMaxBytes = limit }()
	outputMaxBytes = 70000
	for pad := range 4 {
		line := []byte(strings.Repeat("a", pad) + strings.Repeat("한글 로그 ", 8000))
		if got := capAnswer(line); !utf8.ValidString(got) {
			t.Errorf("answer, pad %d", pad)
		}
		if got := maskOpenQuote(string(line) + `password="a `); !utf8.ValidString(got) {
			t.Errorf("open quote, pad %d", pad)
		}
	}
}
