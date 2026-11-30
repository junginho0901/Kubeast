package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"testing"
)

// The issues answers and what each asks k8s-service, recorded at the commit before the cause-mode shape
// (UPDATE_ISSUES_OFF=1 writes testdata/issues_off.json there): without the shape — AI_CAUSE_MODE off, or a call that does
// not say result_chars — each is the same bytes and asks the same.

const issuesOffFile = "testdata/issues_off.json"

// issuesOffCase is one call: its answer's SHA-256 and length (the answers are 380 KB together) and what it asked.
type issuesOffCase struct {
	Name   string `json:"name"`
	Answer string `json:"answer_sha256"`
	Chars  int    `json:"answer_chars"`
	Asked  string `json:"asked"`
}

// issuesOffSwitches are the switches each fixture's calls run under: the 0.8.1 defaults, discovery, and all the issue
// check's switches on.
var issuesOffSwitches = []struct {
	name string
	env  map[string]string
}{
	{"defaults", map[string]string{}},
	{"discovery", map[string]string{"AI_CAUSE_DISCOVERY": "true"}},
	{"all", map[string]string{"AI_CAUSE_DISCOVERY": "true", "AI_QUIET_CHANGES": "true", "AI_FAULT_ONSET": "true", "AI_PAST_HINTS": "true", "AI_TOOL_RESULT_DETAILS": "true"}},
}

// issuesOffRun runs every fixture's calls with extra arguments added, under causeMode as AI_CAUSE_MODE.
func issuesOffRun(t *testing.T, causeMode string, extra map[string]interface{}) []issuesOffCase {
	t.Helper()
	var out []issuesOffCase
	var current issuesFixture
	seen := fakeK8sService(t, func(r *http.Request) (int, string) { return 200, current.answer(r.URL.Query()) })
	for _, sw := range issuesOffSwitches {
		for _, f := range issuesFixtures() {
			calls := []struct {
				name string
				ctx  context.Context
				args map[string]interface{}
			}{
				{"cluster", ctxFor("c1"), map[string]interface{}{}},
				{"namespace", ctxFor("c1"), map[string]interface{}{"namespace": firstNamespace(f)}},
				{"critical", ctxFor("c1"), map[string]interface{}{"severity": "critical"}},
				{"grant", ctxFor("c1", "tills", "ledger", "data"), map[string]interface{}{}},
			}
			for _, c := range calls {
				for k, v := range sw.env {
					t.Setenv(k, v)
				}
				t.Setenv("AI_CAUSE_MODE", causeMode)
				current = f
				args := map[string]interface{}{}
				for k, v := range c.args {
					args[k] = v
				}
				for k, v := range extra {
					args[k] = v
				}
				answer, err := handleIssues(c.ctx, args, bearer())
				if err != nil {
					t.Fatal(err)
				}
				for k := range sw.env {
					t.Setenv(k, "")
				}
				sum := sha256.Sum256([]byte(answer))
				out = append(out, issuesOffCase{Name: sw.name + "/" + f.name + "/" + c.name, Answer: hex.EncodeToString(sum[:]), Chars: len(answer),
					Asked: (*seen)[len(*seen)-1].URL.RawQuery})
			}
		}
	}
	return out
}

func firstNamespace(f issuesFixture) string {
	if f.namespace != "" {
		return f.namespace
	}
	ns, _ := f.rows[0].row["namespace"].(string)
	if ns == "" {
		ns, _ = f.rows[1].row["namespace"].(string)
	}
	return ns
}

func TestIssuesOff_TheAnswersAreTheBytesTheyWere(t *testing.T) {
	if os.Getenv("UPDATE_ISSUES_OFF") == "1" {
		got := issuesOffRun(t, "", nil)
		raw, err := json.MarshalIndent(got, "", " ")
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(issuesOffFile, append(raw, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	raw, err := os.ReadFile(issuesOffFile)
	if err != nil {
		t.Fatal(err)
	}
	var want []issuesOffCase
	if err := json.Unmarshal(raw, &want); err != nil {
		t.Fatal(err)
	}
	for _, run := range []struct {
		causeMode string
		extra     map[string]interface{}
	}{
		{"", nil}, {"false", nil}, {"0", map[string]interface{}{"result_chars": 12000}}, {"off", map[string]interface{}{"result_chars": 6000}},
		{"true", nil}, {"true", map[string]interface{}{"result_chars": 0}},
	} {
		got := issuesOffRun(t, run.causeMode, run.extra)
		if len(got) != len(want) {
			t.Fatalf("%q %v: %d cases, recorded %d", run.causeMode, run.extra, len(got), len(want))
		}
		for i := range want {
			if got[i] != want[i] {
				t.Errorf("%q %v %s:\nasked %s\nwant  %s\nanswer %s (%d bytes), recorded %s (%d)", run.causeMode, run.extra, want[i].Name, got[i].Asked, want[i].Asked,
					got[i].Answer, got[i].Chars, want[i].Answer, want[i].Chars)
			}
		}
	}
	if !strings.Contains(string(raw), "with_discovery=true") {
		t.Fatal("the recorded calls never asked for the wiring")
	}
}
