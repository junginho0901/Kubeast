package main

import (
	"strings"
	"testing"
	"time"
)

// Log rotation (pod_log_rotated.go): a first line read long after the run started says earlier lines may have been
// rotated out; a read of a time range, or one whose first line came soon after the start, says nothing of it.

func TestLogReadWhole_AFirstLineLongAfterTheStartMayFollowRotatedLines(t *testing.T) {
	wholeOn(t)
	pod := onePod(background(100, logDay, time.Second, serviceLine))
	pod.started = logDay.Add(-2*time.Hour - 30*time.Second)
	pod.serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	want := "\n# The first line read came 2h0m30s after this run started (2026-11-30T03:59:30Z): kubectl gives only the newest of the kubelet's log files, " +
		"so earlier lines may have been rotated out (or none was written); first and earliest below mean within what was read.\n"
	if !strings.Contains(out, want) {
		t.Fatalf("want %q:\n%s", want, out)
	}
	for _, a := range []args{{"since_time": "2026-11-30T06:00:00Z"}, {"since": "100000h"}} {
		a["pod_name"], a["namespace"], a["container"] = "web-1", "shop", "app"
		if out := callLogs(t, a); strings.Contains(out, "rotated") {
			t.Fatalf("%v:\n%s", a, out)
		}
	}
	pod.started = logDay.Add(-4 * time.Minute)
	pod.serve(t)
	if out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"}); strings.Contains(out, "rotated") {
		t.Fatalf("%s", out)
	}
}

func TestLogReadWhole_AReadOfTheRunBeforeIsHeldToThatRunsStart(t *testing.T) {
	wholeOn(t)
	pod := restartedPodWith(background(100, logDay, time.Second, serviceLine))
	pod.beforeStarted = logDay.Add(-2*time.Hour - 30*time.Second)
	pod.serve(t)
	before := args{"pod_name": "web-1", "namespace": "shop", "container": "app", "previous": true}
	want := "\n# The first line read came 2h0m30s after this run started (2026-11-30T03:59:30Z): kubectl gives only the newest of the kubelet's log files, "
	if out := callLogs(t, before); !strings.Contains(out, want) {
		t.Fatalf("want %q:\n%s", want, out)
	}
	// the run now started a second before its first line: its read says nothing of it, and the run before's end it gives
	// is the last lines of a run, not its first
	if out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"}); strings.Contains(out, "rotated") ||
		!strings.Contains(out, "\n# The run before (previous=true), its 100 lines read again: ") {
		t.Fatalf("%s", out)
	}
	pod.beforeStarted = logDay.Add(-4 * time.Minute)
	pod.serve(t)
	if out := callLogs(t, before); strings.Contains(out, "rotated") {
		t.Fatalf("%s", out)
	}
}
