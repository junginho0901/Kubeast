package main

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"
)

// wholeLogCauseAnswersFile holds answers of the whole-log read with an error at a container's start, which ai-service's
// cause checks read as they come (test_cause_verify_log_answers.py): a shape line marked start-up and ended, one still
// logged, one numbered from the end after a read stopped at its budget, and the shapes of a search without a match; and
// of a container that restarted, the run before's end given whole, read in part, and given with a run now without a line
// (test_cause_verify_log_checks.py).
const wholeLogCauseAnswersFile = "../ai-service/tests/fixtures/whole_log_cause_answers.json"

func TestLogReadWhole_CauseAnswersFixture(t *testing.T) {
	wholeOn(t)
	was, maxLines := wholeLogNow, wholeLogMaxLines
	wholeLogNow = func() time.Time { return logDay.Add(3 * time.Hour) }
	t.Cleanup(func() { wholeLogNow, wholeLogMaxLines = was, maxLines })
	atStart := background(3600, logDay, time.Second, serviceLine)
	atStart[5].text = "ERROR config: the setting retry_limit could not be read"
	still := append([]fixLine(nil), atStart...)
	for i := 3400; i < 3600; i += 10 {
		still[i].text = fmt.Sprintf("ERROR store: dial tcp 10.0.5.20:6379: i/o timeout after %dms", 500+i%7)
	}
	read := func(lines []fixLine, a args) string {
		pod := &aLoggedPod{namespace: "ns-1", pod: "app-1-7d9f-x", containers: []string{"app"},
			now: map[string][]fixLine{"app": lines}, started: lines[0].at.Add(-2 * time.Second)}
		pod.serve(t)
		a["pod_name"], a["namespace"], a["container"] = "app-1-7d9f-x", "ns-1", "app"
		return callLogs(t, a)
	}
	got := map[string]string{}
	got["start-up error"] = read(atStart, args{})
	got["start-up error, one still"] = read(still, args{})
	got["search without a match"] = read(atStart, args{"grep": "no-such-text"})
	wholeLogMaxLines = 3000
	got["start-up error, one still, end"] = read(still, args{})
	wholeLogMaxLines = maxLines
	// a container that restarted: the run before's end given whole, read in part, and with a run now without a line
	restarted := func(now []fixLine, cut bool) string {
		pod := &aLoggedPod{namespace: "ns-1", pod: "app-1-7d9f-x", containers: []string{"app"}, now: map[string][]fixLine{"app": now},
			before:  map[string][]fixLine{"app": append(background(30, logDay.Add(50*time.Minute), time.Second, serviceLine), fixLine{at: logDay.Add(50*time.Minute + 30*time.Second), text: "FATAL store: the volume /data is full"})},
			started: logDay.Add(time.Hour - 2*time.Second), beforeStarted: logDay.Add(50*time.Minute - time.Second), beforeEnded: logDay.Add(50*time.Minute + 31*time.Second)}
		pod.serve(t)
		if cut {
			cutBefore(t, 10, true)
		}
		return callLogs(t, args{"pod_name": "app-1-7d9f-x", "namespace": "ns-1", "container": "app"})
	}
	got["restarted, run before given"] = restarted(background(40, logDay.Add(time.Hour), time.Second, serviceLine), false)
	got["restarted, run now without a line"] = restarted(nil, false)
	got["restarted, run before in part"] = restarted(background(40, logDay.Add(time.Hour), time.Second, serviceLine), true)
	for name, want := range map[string]string{
		"start-up error":                    "\nE ×1 L6 06:00:05 +7s start-up ended: ",
		"start-up error, one still":         "\nE ×20 L3401→L3591 06:56:40→06:59:50 +3402s still [505→506; values per <_>: 1, 7]: ",
		"search without a match":            "\n# E ×1 L6 06:00:05 +7s start-up ended: ",
		"start-up error, one still, end":    "\nE ×20 end-199→end-9 06:56:40→06:59:50 +3402s still [505→506; values per <_>: 1, 7]: ",
		"restarted, run before given":       "\n# The run before (previous=true), its 31 lines read again: 1 error or warning shape, then its last 2 lines.\n",
		"restarted, run before in part":     "\n# The run before (previous=true) was read in part: the first 10 lines of the last 300 asked came before kubectl's failure: ",
		"restarted, run now without a line": "# No line was read: the log of ns-1/app-1-7d9f-x (the run now) holds no line.\n# Container app started ",
	} {
		if !strings.Contains(got[name], want) {
			t.Fatalf("%s: no line %q in the answer:\n%s", name, want, got[name])
		}
	}
	if os.Getenv("UPDATE_WHOLE_LOG_CAUSE_ANSWERS") == "1" {
		raw, _ := json.MarshalIndent(got, "", "  ")
		if err := os.WriteFile(wholeLogCauseAnswersFile, append(raw, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	raw, err := os.ReadFile(wholeLogCauseAnswersFile)
	if err != nil {
		t.Fatal(err)
	}
	var want map[string]string
	if err := json.Unmarshal(raw, &want); err != nil {
		t.Fatal(err)
	}
	for name, answer := range got {
		if want[name] != answer {
			t.Fatalf("%s: the answer is not the one in %s (UPDATE_WHOLE_LOG_CAUSE_ANSWERS=1 writes it):\n%s", name, wholeLogCauseAnswersFile, answer)
		}
	}
}
