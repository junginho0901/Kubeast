package main

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

// The run before of a container that restarted (pod_log_before.go): a read of the run now gives the error and warning
// shapes and the last lines of the run before's end; reads of a part of the log, of every container and of the run before
// itself read nothing more.

func endedPod() *aLoggedPod {
	before := background(500, logDay, time.Second, serviceLine)
	before[480].text = "WARN store: 91% of /data used"
	before[497].text = "ERROR store: write failed: no space left on device"
	before[498].text = "ERROR store: write failed: no space left on device"
	before[499].text = "FATAL shutting down"
	return restartedPodWith(before)
}

func restartedPodWith(before []fixLine) *aLoggedPod {
	pod := onePod(background(100, logDay.Add(10*time.Minute), time.Second, serviceLine))
	pod.before = map[string][]fixLine{"app": before}
	pod.beforeStarted, pod.beforeEnded, pod.started = logDay.Add(-time.Second), logDay.Add(500*time.Second), logDay.Add(10*time.Minute-time.Second)
	return pod
}

func TestLogReadWhole_TheRunNowOfARestartedContainerGivesTheRunBeforesEnd(t *testing.T) {
	wholeOn(t)
	_, streams := endedPod().serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	if len(*streams) != 2 || !slices.Equal((*streams)[1], []string{"logs", "web-1", "-n", "shop", "-c", "app", "--previous", "--tail", "300", "--timestamps"}) {
		t.Fatalf("the run before's end is read once more: %v", *streams)
	}
	for _, want := range []string{
		"\n# The run before (previous=true), its last 300 lines read again: 3 error and warning shapes, the first 3 in the order they first came, then its last 2 lines.\n" +
			"# W ×1 06:08:00: WARN store: 91% of /data used\n" +
			"# E ×2 06:08:17→06:08:18: ERROR store: write failed: no space left on device\n" +
			"# E ×1 06:08:19: FATAL shutting down\n" +
			"# 06:08:18 ERROR store: write failed: no space left on device\n",
		"\n# 06:08:19 FATAL shutting down\n# Every line",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("want %q:\n%s", want, out)
		}
	}
	summary := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "summary": true})
	if !strings.Contains(summary, "\n# The run before (previous=true), its last 300 lines read again: ") {
		t.Fatalf("%s", summary)
	}
}

func TestLogReadWhole_AReadOfAPartOrOfTheRunBeforeReadsNothingMore(t *testing.T) {
	wholeOn(t)
	for _, extra := range []args{{"previous": true}, {"grep": "failed"}, {"head_lines": 5}, {"around_line": 50}, {"since": "1h"},
		{"since_time": "2026-11-30T06:10:00Z"}, {"all_containers": true}} {
		_, streams := endedPod().serve(t)
		a := args{"pod_name": "web-1", "namespace": "shop", "container": "app"}
		for k, v := range extra {
			a[k] = v
		}
		out := callLogs(t, a)
		if len(*streams) != 1 || strings.Contains(out, "# The run before (previous=true), its") {
			t.Fatalf("%v: %v\n%s", extra, *streams, out)
		}
	}
	_, streams := onePod(background(100, logDay, time.Second, serviceLine)).serve(t)
	if out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"}); len(*streams) != 1 || strings.Contains(out, "run before") {
		t.Fatalf("a container that did not restart: %v\n%s", *streams, out)
	}
}

func TestLogReadWhole_ARunBeforeThatCannotBeReadIsSaid(t *testing.T) {
	wholeOn(t)
	pod := endedPod()
	pod.before = nil
	pod.serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	if !strings.Contains(out, "\n# The run before (previous=true) could not be read: Error from server (BadRequest): previous terminated container") {
		t.Fatalf("%s", out)
	}
}

func TestLogReadWhole_TheRunBeforeTakesAPartOfTheAnswersLength(t *testing.T) {
	wholeOn(t)
	before := background(400, logDay, time.Second, func(i int) string {
		return fmt.Sprintf("ERROR shape-%d %s", i%50, strings.Repeat("x", 300))
	})
	restartedPodWith(before).serve(t)
	for _, limit := range []int{1000, 6000, 12000} {
		out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "result_chars": limit})
		if n := utf8.RuneCountInString(out); n > max(limit-max(300, limit/16), wholeLogCharsMin)+400 {
			t.Fatalf("%d: %d characters\n%s", limit, n, out)
		}
		part := out[strings.Index(out, "# The run before"):strings.Index(out, "# Every line")]
		if n := utf8.RuneCountInString(part); n > wholeLogBeforeChars+400 {
			t.Fatalf("%d: the run before took %d characters\n%s", limit, n, part)
		}
	}
}
