package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// podLogsOffFile holds k8s_get_pod_logs' answers and kubectl runs as they were before the whole-log read
// (AI_LOG_READ_WHOLE), written by this test at the commit before it with UPDATE_POD_LOGS_OFF=1. With the switch off every
// answer is those bytes and every run those arguments. The test uses only what that commit has.
const podLogsOffFile = "testdata/pod_logs_off.json"

type podLogsOffCase struct {
	Name   string            `json:"name"`
	Args   map[string]any    `json:"args"`
	Env    map[string]string `json:"env,omitempty"`
	Cap    int               `json:"cap,omitempty"`
	Answer string            `json:"answer"`
	Error  string            `json:"error,omitempty"`
	Runs   [][]string        `json:"runs"`
}

var offDay = time.Date(2026, 11, 30, 6, 0, 0, 0, time.UTC)

// offPod answers kubectl of one pod as kubectl does, stderr and stdout in one: its containers' logs now and before, with
// --tail, --since, --timestamps and --limit-bytes applied, and the pod's containers.
func offPod(containers []string, now, before map[string][]string, missing bool) func([]string) (string, error) {
	return func(a []string) (string, error) {
		v := verb(a)
		if missing {
			if has(v, "--no-headers") { // the list of names to compare with: it answers, and holds none
				return "", nil
			}
			return kubectlErr(`Error from server (NotFound): pods "web-1" not found`)
		}
		if v[0] == "get" {
			var b strings.Builder
			for _, c := range containers {
				b.WriteString("container/" + c + "\nlogged/" + c + "/containerd://0123456789abcdef\n")
			}
			return b.String(), nil
		}
		read, said := containers, ""
		switch i := slices.Index(v, "-c"); {
		case i >= 0:
			read = []string{v[i+1]}
		case !has(v, "--all-containers=true"):
			read = containers[:1]
			if len(containers) > 1 {
				said = fmt.Sprintf("Defaulted container %q out of: %s\n", containers[0], strings.Join(containers, ", "))
			}
		}
		logs := now
		if has(v, "--previous") {
			logs = before
			if logs == nil {
				return kubectlErr(fmt.Sprintf(`Error from server (BadRequest): previous terminated container %q in pod "web-1" not found`, read[0]))
			}
		}
		tail, limit := -1, -1
		for i, x := range v {
			switch x {
			case "--tail":
				tail, _ = strconv.Atoi(v[i+1])
			case "--limit-bytes":
				limit, _ = strconv.Atoi(v[i+1])
			}
		}
		var out strings.Builder
		out.WriteString(said)
		for _, c := range read {
			lines := logs[c]
			if slices.ContainsFunc(v, func(x string) bool { return strings.HasPrefix(x, "--since=") }) {
				lines = lines[len(lines)/2:]
			}
			if tail >= 0 && tail < len(lines) {
				lines = lines[len(lines)-tail:]
			}
			var b strings.Builder
			for i, l := range lines {
				if has(v, "--timestamps") {
					b.WriteString(offDay.Add(time.Duration(i)*time.Second).Format(time.RFC3339Nano) + " ")
				}
				if has(v, "--prefix") {
					b.WriteString("[pod/web-1/" + c + "] ")
				}
				b.WriteString(l + "\n")
			}
			text := b.String()
			if limit >= 0 && limit < len(text) {
				text = text[:limit]
			}
			out.WriteString(text)
		}
		return out.String(), nil
	}
}

func offLines(n int, write func(i int) string) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = write(i)
	}
	return out
}

func offLine(i int) string {
	if i%37 == 0 {
		return fmt.Sprintf("ERROR payment: dial tcp 10.0.3.%d:8443: connection refused", i%250)
	}
	return fmt.Sprintf("INFO GET /api/v1/orders/%d 200 %dms password=hunter%d", 100000+i, i%97, i)
}

// podLogsOffCases are the calls: what the chat and MCP send, and the new arguments, which the tail read leaves.
func podLogsOffCases() []podLogsOffCase {
	base := func(more map[string]any) map[string]any {
		a := map[string]any{"pod_name": "web-1", "namespace": "shop", "container": "app", "tail_lines": 50}
		for k, v := range more {
			if v == nil {
				delete(a, k)
				continue
			}
			a[k] = v
		}
		return a
	}
	details := map[string]string{"AI_TOOL_RESULT_DETAILS": "true", "AI_PAST_HINTS": "true"}
	return []podLogsOffCase{
		{Name: "the newest 50", Args: base(nil)},
		{Name: "no tail_lines (MCP)", Args: base(map[string]any{"tail_lines": nil})},
		{Name: "tail_lines 5", Args: base(map[string]any{"tail_lines": 5})},
		{Name: "a search", Args: base(map[string]any{"grep": "refused"})},
		{Name: "a search of two texts", Args: base(map[string]any{"grep": "refused|timeout"})},
		{Name: "a search without a match", Args: base(map[string]any{"grep": "no-such-text"}), Env: details},
		{Name: "previous", Args: base(map[string]any{"previous": true})},
		{Name: "no previous", Args: base(map[string]any{"previous": true, "container": "proxy"})},
		{Name: "since", Args: base(map[string]any{"since": "10m"})},
		{Name: "every container", Args: base(map[string]any{"container": nil, "all_containers": true})},
		{Name: "kubectl picks the container", Args: base(map[string]any{"container": nil})},
		{Name: "a log past the output cap", Args: base(map[string]any{"tail_lines": 2000}), Cap: 4096},
		{Name: "an empty log", Args: base(map[string]any{"container": "init"}), Env: details},
		{Name: "the new arguments", Args: base(map[string]any{"head_lines": 5, "summary": true, "since_time": "2026-11-30T06:00:00Z",
			"until_time": "2026-11-30T07:00:00Z", "result_chars": 20000})},
		{Name: "a missing pod", Args: base(map[string]any{"pod_name": "web-9"})},
	}
}

func runPodLogsOff(t *testing.T, c podLogsOffCase) podLogsOffCase {
	t.Helper()
	for _, k := range []string{"AI_TOOL_RESULT_DETAILS", "AI_PAST_HINTS", "AI_LOG_READ_WHOLE"} {
		t.Setenv(k, c.Env[k])
	}
	if c.Cap > 0 {
		saved := outputMaxBytes
		outputMaxBytes = c.Cap
		defer func() { outputMaxBytes = saved }()
	}
	now := map[string][]string{"app": offLines(300, offLine), "proxy": offLines(40, func(i int) string { return fmt.Sprintf("proxy %d ok", i) }), "init": nil}
	before := map[string][]string{"app": offLines(120, func(i int) string { return fmt.Sprintf("FATAL run before %d", i) })}
	runs := fakeKubectl(t, offPod([]string{"app", "proxy", "init"}, now, before, c.Args["pod_name"] == "web-9"))
	args := map[string]interface{}{}
	for k, v := range c.Args {
		args[k] = v
	}
	out, err := handleGetPodLogs(context.Background(), args, http.Header{})
	got := c
	got.Answer, got.Error, got.Runs = out, "", [][]string{}
	if err != nil {
		got.Error = err.Error()
	}
	for _, run := range *runs {
		got.Runs = append(got.Runs, verb(run))
	}
	return got
}

func TestPodLogs_OffTheAnswersAndTheRunsAreAsBefore(t *testing.T) {
	cases := podLogsOffCases()
	if os.Getenv("UPDATE_POD_LOGS_OFF") == "1" {
		var got []podLogsOffCase
		for _, c := range cases {
			got = append(got, runPodLogsOff(t, c))
		}
		raw, _ := json.MarshalIndent(got, "", "  ")
		if err := os.WriteFile(podLogsOffFile, append(raw, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	raw, err := os.ReadFile(podLogsOffFile)
	if err != nil {
		t.Fatal(err)
	}
	var want []podLogsOffCase
	if err := json.Unmarshal(raw, &want); err != nil {
		t.Fatal(err)
	}
	if len(want) != len(cases) {
		t.Fatalf("%d cases, %d in %s", len(cases), len(want), podLogsOffFile)
	}
	for i, c := range cases {
		for _, off := range []string{"", "false"} {
			c.Env = mergeEnv(c.Env, "AI_LOG_READ_WHOLE", off)
			got := runPodLogsOff(t, c)
			if got.Answer != want[i].Answer || got.Error != want[i].Error {
				t.Fatalf("%s (%q): the answer changed:\n%q\nwas\n%q", c.Name, off, got.Answer, want[i].Answer)
			}
			if !slices.EqualFunc(got.Runs, want[i].Runs, slices.Equal[[]string]) {
				t.Fatalf("%s (%q): the runs changed:\n%v\nwere\n%v", c.Name, off, got.Runs, want[i].Runs)
			}
		}
	}
}

func mergeEnv(env map[string]string, k, v string) map[string]string {
	out := map[string]string{k: v}
	for key, value := range env {
		if key != k {
			out[key] = value
		}
	}
	return out
}
