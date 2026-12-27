package main

import (
	"encoding/json"
	"strings"
	"testing"
)

const listValue = "Qz7demo-pw"

// containersEnding is the answers whose last container carries listValue in args or command, as kubectl writes them,
// each with where that container is closed.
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
		"compact": {string(compact), `"db"}`}, "indented": {string(indented), "\n            }"},
		"in a string": {string(quoted), `]}}"`}, "in two strings": {string(twice), `]}}\"`},
		"yaml":               {"spec:\n  containers:\n  - args:\n    - -uroot\n    - -p" + listValue + "\n    - db1\n    command:\n    - mysql\n    name: db\n  dnsPolicy: x\n", "\n  d"},
		"yaml command first": {"spec:\n  containers:\n  - command: [\"sh\", \"-c\", \"x\"]\n    args:\n    - --password\n    - " + listValue + "\n    name: db\n  dnsPolicy: x\n", "\n  d"},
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

func TestAClosedContainerBeforeACutStays(t *testing.T) {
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
