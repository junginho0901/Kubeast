package main

import (
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// Each part of the whole-log read that cuts a line masks the whole line first (shown and shownRare, pod_log_answer.go; a
// run's message, pod_log_exit.go; the run before's lines, pod_log_before.go; a stack's last line, pod_log_stack.go): a
// credential that starts before a cut and ends after it is never shown in part. Each case puts a JWT across its cut, and
// the test first shows that a cut made before the mask would leave the JWT's start in the answer.

const maskOrderJWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEyMzQ1Njc4OTAifQ.c2lnbmF0dXJlLXNpZ25hdHVyZS1zaWduYXR1cmU"

// across is prefix, x's and a JWT that starts 20 characters before the cut-th character and ends far after it.
func across(prefix string, cut int) string {
	return prefix + strings.Repeat("x", cut-20-len(prefix)-1) + " " + maskOrderJWT + " end"
}

func TestLogReadWhole_EachCutMasksTheWholeLineFirst(t *testing.T) {
	wholeOn(t)
	prev := redactOpts
	t.Cleanup(func() { redactOpts = prev })
	redactOpts = redact.Options{Enabled: true, Disabled: map[string]bool{}}
	cases := []struct {
		what, line, shownAs string // the line written, and the start of the answer's line that shows it
		cut                 int
	}{
		{"a run's message", across("panic: ", wholeLogExitChars), "That run ended with exit code 1, reason Error, message: panic: x", wholeLogExitChars},
		{"a shape of the run before", across("ERROR store: ", wholeLogBeforeLineChars), "# E ×1 06:00:30: ERROR store: x", wholeLogBeforeLineChars},
		{"a last line of the run before", across("FATAL store: ", wholeLogBeforeLineChars), "# 06:00:38 FATAL store: x", wholeLogBeforeLineChars},
		{"its stack's last line", across("at before ", wholeLogBeforeStackChars), ", its last line: at before x", wholeLogBeforeStackChars},
		{"a stack's last line of the run now", across("at now ", wholeLogStackChars), ", its last line: at now x", wholeLogStackChars},
		{"a rare line's start", across("ERROR rare: ", wholeLogRareHead) + " " + strings.Repeat("y", wholeLogRareChars), "E ×1 L61 06:11:00 ", wholeLogRareHead},
		{"a newest line", across("WARN slow: ", wholeLogLineChars), "L100 06:11:39 WARN slow: x", wholeLogLineChars},
	}
	for _, c := range cases {
		if cut := cutRunes(c.line, c.cut-1); !strings.Contains(cut, maskOrderJWT[:12]) || strings.Contains(cut, maskOrderJWT) {
			t.Fatalf("%s: the JWT does not cross the cut at %d", c.what, c.cut)
		}
	}
	before := background(40, logDay, time.Second, serviceLine)
	before[30].text = cases[1].line
	before[38].text = cases[2].line
	before[39].text = "\t" + cases[3].line
	now := background(100, logDay.Add(10*time.Minute), time.Second, serviceLine)
	now[50].text = "ERROR request failed"
	now[51].text = "\t" + cases[4].line
	now[60].text = cases[5].line
	now[99].text = cases[6].line
	pod := restartedPodWith(before)
	pod.now = map[string][]fixLine{"app": now}
	pod.beforeEnd = map[string]interface{}{"exitCode": 1, "reason": "Error", "message": cases[0].line}
	pod.serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "result_chars": 12000})
	if strings.Contains(out, maskOrderJWT[:12]) {
		t.Fatalf("the JWT's start is in the answer:\n%s", out)
	}
	for _, c := range cases {
		if line := logLineWith(out, c.shownAs); line == "" || !strings.Contains(line, "<REDACTED:jwt>") {
			t.Fatalf("%s: %q\n%s", c.what, line, out)
		}
	}
}
