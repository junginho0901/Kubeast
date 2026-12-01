package main

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

// The run before of a container that restarted (pod_log_before.go): a read of the run now gives the run before's last
// lines, each with its stack, and in the room left its error and warning shapes, saying how many of each it shows; a read
// of a part of the log, of every container and of the run before itself reads nothing more; a run now without a line gets
// it too; a read that ended before the run's end gives no last lines.

func restartedPodWith(before []fixLine) *aLoggedPod {
	pod := onePod(background(100, logDay.Add(10*time.Minute), time.Second, serviceLine))
	pod.before = map[string][]fixLine{"app": before}
	pod.beforeStarted, pod.beforeEnded, pod.started = logDay.Add(-time.Second), logDay.Add(time.Duration(len(before))*time.Second), logDay.Add(10*time.Minute-time.Second)
	return pod
}

// endedBefore is a run before that ends with an error and its stack, then a last line.
func endedBefore() []fixLine {
	before := background(500, logDay, time.Second, serviceLine)
	before[480].text = "WARN store: 91% of /data used"
	before[495].text = "ERROR store: write failed"
	before[496].text = "\tat store.Writer.write(Writer.java:42)"
	before[497].text = "\tat store.Loop.run(Loop.java:7)"
	before[498].text = "\t... 3 more"
	before[499].text = "FATAL shutting down"
	return before
}

func TestLogReadWhole_TheRunNowOfARestartedContainerGivesTheRunBeforesEnd(t *testing.T) {
	wholeOn(t)
	_, streams := restartedPodWith(endedBefore()).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	if len(*streams) != 2 || !slices.Equal((*streams)[1], []string{"logs", "web-1", "-n", "shop", "-c", "app", "--previous", "--tail", "300", "--timestamps"}) {
		t.Fatalf("the run before's end is read once more: %v", *streams)
	}
	want := "(previous=true reads it).\n" +
		"# The run before (previous=true), its last 300 lines read again: 3 error and warning shapes, the first 3 in the order they first came, " +
		"then its last 2 lines, a line's stack lines counted with it.\n" +
		"# W ×1 06:08:00: WARN store: 91% of /data used\n" +
		"# E ×1 06:08:15: ERROR store: write failed | a stack of 3 lines follows it\n" +
		"# E ×1 06:08:19: FATAL shutting down\n" +
		"# 06:08:15 ERROR store: write failed | a stack of 3 lines follows it, its last line: at store.Loop.run(Loop.java:7)\n" +
		"# 06:08:19 FATAL shutting down\n" +
		"# Every line"
	if !strings.Contains(out, want) {
		t.Fatalf("want %q:\n%s", want, out)
	}
	summary := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "summary": true})
	if !strings.Contains(summary, "\n# The run before (previous=true), its last 300 lines read again: ") {
		t.Fatalf("%s", summary)
	}
}

func TestLogReadWhole_ARunBeforeOfFewLinesSaysSoAndOneWithoutAnErrorItsLastLines(t *testing.T) {
	wholeOn(t)
	restartedPodWith(background(31, logDay, time.Second, serviceLine)).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	want := "\n# The run before (previous=true), its 31 lines read again: no error or warning line; its last 2 lines.\n" +
		"# 06:00:29 INFO cache hit ratio=0.29 keys=87\n# 06:00:30 INFO POST /api/v1/carts/30/items 201 30ms\n# Every line"
	if !strings.Contains(out, want) {
		t.Fatalf("want %q:\n%s", want, out)
	}
}

func TestLogReadWhole_AReadOfAPartOrOfTheRunBeforeReadsNothingMore(t *testing.T) {
	wholeOn(t)
	for _, extra := range []args{{"previous": true}, {"grep": "failed"}, {"head_lines": 5}, {"around_line": 50}, {"since": "1h"},
		{"since_time": "2026-11-30T06:10:00Z"}, {"until_time": "2026-11-30T06:11:00Z"}, {"all_containers": true}} {
		_, streams := restartedPodWith(endedBefore()).serve(t)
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
	pod := restartedPodWith(endedBefore())
	pod.before = nil
	pod.serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	if !strings.Contains(out, "\n# The run before (previous=true) could not be read: Error from server (BadRequest): previous terminated container") {
		t.Fatalf("%s", out)
	}
}

// cutBefore makes the read of the run before stop after its first lines: with kubectl's failure, or waiting past its time.
func cutBefore(t *testing.T, after int, fail bool) {
	t.Helper()
	served := kubectlLinesExec
	kubectlLinesExec = func(ctx context.Context, argv []string, line func([]byte, int) bool) ([]byte, error) {
		if !has(verb(argv), "--previous") {
			return served(ctx, argv, line)
		}
		n := 0
		stderr, err := served(ctx, argv, func(text []byte, size int) bool {
			n++
			return n <= after && line(text, size)
		})
		if err != nil {
			return stderr, err
		}
		if fail {
			return []byte("error: unexpected EOF"), errors.New("exit status 1")
		}
		<-ctx.Done()
		return nil, ctx.Err()
	}
	t.Cleanup(func() { kubectlLinesExec = served })
}

func TestLogReadWhole_ARunBeforeReadInPartSaysHowMuchCameAndGivesNoLastLines(t *testing.T) {
	wholeOn(t)
	was := wholeLogBeforeWait
	wholeLogBeforeWait = 50 * time.Millisecond
	t.Cleanup(func() { wholeLogBeforeWait = was })
	before := endedBefore()
	before[300].text = "ERROR store: slow fsync"
	for _, fail := range []bool{false, true} {
		restartedPodWith(before).serve(t)
		cutBefore(t, 120, fail)
		out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
		why := "the read's 50ms ran out"
		if fail {
			why = "kubectl's failure: error: unexpected EOF"
		}
		want := "\n# The run before (previous=true) was read in part: the first 120 lines of the last 300 asked came before " + why +
			", so its last lines are not here (previous=true reads it whole); in them 1 error or warning shape.\n" +
			"# E ×1 06:05:00: ERROR store: slow fsync\n# Every line"
		if !strings.Contains(out, want) {
			t.Fatalf("want %q:\n%s", want, out)
		}
	}
}

func TestLogReadWhole_ARunNowWithoutALineStillGivesTheRunBeforesEnd(t *testing.T) {
	wholeOn(t)
	pod := restartedPodWith(endedBefore())
	pod.now = map[string][]fixLine{"app": nil}
	pod.beforeEnd = map[string]interface{}{"exitCode": 137, "reason": "OOMKilled"}
	_, streams := pod.serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	want := "# No line was read: the log of shop/web-1 (the run now) holds no line.\n" +
		"# Container app started 2026-11-30T06:09:59Z; it ran before, and that run ended 2026-11-30T06:08:20Z (previous=true reads it). " +
		"That run ended with exit code 137, reason OOMKilled.\n" +
		"# The run before (previous=true), its last 300 lines read again: 3 error and warning shapes, the first 3 in the order they first came, " +
		"then its last 2 lines, a line's stack lines counted with it.\n" +
		"# W ×1 2026-11-30T06:08:00Z: WARN store: 91% of /data used\n"
	if !strings.HasPrefix(out, want) || len(*streams) != 2 || !strings.HasSuffix(out, "\n# 2026-11-30T06:08:19Z FATAL shutting down\n") {
		t.Fatalf("want %q: %v\n%s", want, *streams, out)
	}
	// a time range without a line, and a run before read itself, are answered as before
	for _, a := range []args{{"since": "1h"}, {"previous": true}} {
		a["pod_name"], a["namespace"], a["container"] = "web-1", "shop", "app"
		if out := callLogs(t, a); strings.Contains(out, "# The run before (previous=true), its") {
			t.Fatalf("%v:\n%s", a, out)
		}
	}
}

var (
	beforeShown = regexp.MustCompile(`# The run before \(previous=true\), its last 300 lines read again: (?:50 error and warning shapes, the first (\d+) in the order they first came|50 error and warning shapes, not shown here \(previous=true lists them\)), then its last (?:(\d+) lines|(line))`)
	beforeShape = regexp.MustCompile(`(?m)^# E ×\d+ \d\d:\d\d:\d\d`)
	beforeLast  = regexp.MustCompile(`(?m)^# \d\d:\d\d:\d\d ERROR shape-`)
)

func TestLogReadWhole_TheRunBeforesLastLinesComeFirstAndItsFirstLineSaysWhatIsShown(t *testing.T) {
	wholeOn(t)
	before := background(400, logDay, time.Second, func(i int) string { // 50 shapes: a number would be <_>
		return fmt.Sprintf("ERROR shape-%c%c %s", 'a'+i%50/26, 'a'+i%50%26, strings.Repeat("x", 300))
	})
	restartedPodWith(before).serve(t)
	for _, limit := range []int{1000, 2000, 6000, 12000} {
		out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "result_chars": limit})
		if n := utf8.RuneCountInString(out); n > max(limit-max(300, limit/16), wholeLogCharsMin)+400 {
			t.Fatalf("%d: %d characters\n%s", limit, n, out)
		}
		part := out[strings.Index(out, "# The run before"):strings.Index(out, "# Every line")]
		m := beforeShown.FindStringSubmatch(part)
		if m == nil {
			t.Fatalf("%d: %s", limit, part)
		}
		shapes, _ := strconv.Atoi(m[1])
		last, _ := strconv.Atoi(m[2])
		if m[3] != "" {
			last = 1
		}
		if len(beforeShape.FindAllString(part, -1)) != shapes || len(beforeLast.FindAllString(part, -1)) != last || last < 1 {
			t.Fatalf("%d: the first line says %d shapes and %d last lines:\n%s", limit, shapes, last, part)
		}
		if !strings.Contains(part, "\n# 06:06:39 ERROR shape-bx ") {
			t.Fatalf("%d: the newest line is not shown:\n%s", limit, part)
		}
		if limit >= 6000 && (last != wholeLogBeforeLast || shapes == 0 || utf8.RuneCountInString(part) > wholeLogBeforeChars) {
			t.Fatalf("%d: %d characters, %d shapes, %d last lines:\n%s", limit, utf8.RuneCountInString(part), shapes, last, part)
		}
	}
}
