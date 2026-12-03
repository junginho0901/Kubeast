package main

import (
	"fmt"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// How a run ended (pod_log_exit.go): the kubelet's exit code, reason and message of the run before, in the line of the
// runs, the message masked before it is cut.

func restartedPod(end map[string]interface{}) *aLoggedPod {
	pod := onePod(background(20, logDay.Add(10*time.Minute), time.Second, serviceLine))
	pod.before = map[string][]fixLine{"app": background(30, logDay, time.Second, serviceLine)}
	pod.beforeStarted, pod.beforeEnded, pod.started = logDay.Add(-time.Second), logDay.Add(31*time.Second), logDay.Add(10*time.Minute-time.Second)
	pod.beforeEnd = end
	return pod
}

func TestLogReadWhole_TheRunBeforeSaysHowItEnded(t *testing.T) {
	wholeOn(t)
	restartedPod(map[string]interface{}{"exitCode": 137, "reason": "OOMKilled"}).serve(t)
	now := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	want := "# Container app started 2026-11-30T06:09:59Z; it ran before, and that run ended 2026-11-30T06:00:31Z (previous=true reads it). " +
		"That run ended with exit code 137, reason OOMKilled.\n"
	if !strings.Contains(now, want) {
		t.Fatalf("want %q:\n%s", want, now)
	}
	before := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "previous": true})
	if !strings.Contains(before, "; the run now started 2026-11-30T06:09:59Z. The run before ended with exit code 137, reason OOMKilled.\n") {
		t.Fatalf("%s", before)
	}
}

func TestLogReadWhole_ATerminationMessageIsMaskedBeforeItIsCut(t *testing.T) {
	wholeOn(t)
	prev := redactOpts
	t.Cleanup(func() { redactOpts = prev })
	redactOpts = redact.Options{Enabled: true, PII: true, Disabled: map[string]bool{}}
	restartedPod(map[string]interface{}{"exitCode": 1, "reason": "Error",
		"message": "panic: open db: password=hunter2-very-secret refused\ngoroutine 1 [running]:\n" + strings.Repeat("main.main() ", 40)}).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	line := logLineWith(out, "That run ended with exit code 1, reason Error, message: panic: open db: password=")
	if line == "" || strings.Contains(out, "hunter2") || !strings.Contains(line, " | goroutine 1 [running]: | main.main()") || !strings.HasSuffix(line, "….") {
		t.Fatalf("%q\n%s", line, out)
	}
}

func TestLogReadWhole_ALongReasonAndMessageKeepTheLineOfTheRunsShortInAShortAnswer(t *testing.T) {
	wholeOn(t)
	prev := redactOpts
	t.Cleanup(func() { redactOpts = prev })
	redactOpts = redact.Options{Enabled: true, PII: true, Disabled: map[string]bool{}}
	reason := strings.Repeat("Reason", 30)
	for _, personal := range []bool{false, true} {
		message := "store: " + strings.Repeat("m", 3000)
		if personal {
			message = "mail to ops@example.com failed: " + strings.Repeat("m", 3000)
		}
		restartedPod(map[string]interface{}{"exitCode": 1, "reason": reason, "message": message}).serve(t)
		for _, limit := range []int{1000, 2000, 6000} {
			out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "result_chars": limit})
			room := max(limit-max(300, limit/16), wholeLogCharsMin)
			chars := min(wholeLogExitChars, max(wholeLogExitMin, room/20))
			shown := "store: " + strings.Repeat("m", chars-len("store: ")-1) + "…"
			if personal {
				shown = fmt.Sprintf("(more than %d characters, personal data)", 2*chars)
			}
			want := " That run ended with exit code 1, reason " + strings.Repeat("Reason", 6) + "Rea…, message: " + shown + ".\n"
			if !strings.Contains(out, want) {
				t.Fatalf("%d, personal %v: want %q:\n%s", limit, personal, want, out)
			}
			if n := utf8.RuneCountInString(out); n > room+400 {
				t.Fatalf("%d: %d characters", limit, n)
			}
		}
	}
}

func TestLogReadWhole_ARunWithoutAnEndSaysNothingMore(t *testing.T) {
	wholeOn(t)
	restartedPod(nil).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	if !strings.Contains(out, "(previous=true reads it).\n") || strings.Contains(out, "exit code") {
		t.Fatalf("%s", out)
	}
}
