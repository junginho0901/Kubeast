package main

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

// Stack lines (pod_log_stack.go): the lines that start with a space or a tab after a line that does not go to that line's
// shape, which says how many there were and the last of the first stack; they stay lines read.

func withStacks(lines []fixLine, at int, head string, frames ...string) []fixLine {
	out := append([]fixLine(nil), lines[:at]...)
	t := lines[at].at
	out = append(out, fixLine{at: t, text: head})
	for _, f := range frames {
		out = append(out, fixLine{at: t, text: f})
	}
	for _, l := range lines[at:] {
		out = append(out, fixLine{at: l.at.Add(time.Second), text: l.text})
	}
	return out
}

func TestLogReadWhole_StackLinesGoToTheLineTheyFollow(t *testing.T) {
	wholeOn(t)
	var frames []string
	for i := 0; i < 20; i++ {
		frames = append(frames, fmt.Sprintf("\tat com.example.pool.Pool.take%d(Pool.java:%d)", i, 100+i))
	}
	frames = append(frames, "\t... 12 more")
	lines := withStacks(background(3000, logDay, time.Second, serviceLine), 1000,
		"ERROR handler failed: java.lang.IllegalStateException: pool closed", frames...)
	lines = withStacks(lines, 2000, "Traceback (most recent call last):",
		`  File "/app/worker.py", line 3, in <module>`, "    connect()")
	lines = append(lines[:2003], append([]fixLine{{at: lines[2002].at, text: "ConnectionRefusedError: [Errno 111] Connection refused"}}, lines[2003:]...)...)
	onePod(lines).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "summary": true})
	java := logLineWith(out, "pool closed")
	if !strings.HasPrefix(java, "E ×1 L1001 ") || !strings.HasSuffix(java, "| a stack of 21 lines follows it, its last line: at com.example.pool.Pool.take19(Pool.java:119)") {
		t.Fatalf("the Java stack: %q\n%s", java, out)
	}
	python := logLineWith(out, "Traceback")
	if !strings.HasPrefix(python, "E ×1 L2001 ") || !strings.HasSuffix(python, "| a stack of 2 lines follows it, its last line: connect()") {
		t.Fatalf("the Python stack: %q\n%s", python, out)
	}
	if !strings.HasPrefix(logLineWith(out, "ConnectionRefusedError"), "E ×1 L2004 ") {
		t.Fatalf("the exception's own line keeps its shape:\n%s", out)
	}
	for _, frame := range []string{"Pool.take", "worker.py", "... 12 more"} {
		for _, line := range shapeLines(out) {
			if strings.Contains(line, frame) && !strings.Contains(line, "| a stack of") {
				t.Fatalf("a stack line got a shape of its own: %q\n%s", line, out)
			}
		}
	}
	if !strings.Contains(out, "read whole, 3026 lines") {
		t.Fatalf("stack lines are lines read:\n%s", out)
	}
	if !strings.Contains(out, "\n# Every line but 23 stack lines, counted with the line they follow — ") || !strings.Contains(out, " shapes of 3003 lines (") {
		t.Fatalf("the shapes' lines leave the stack lines out and say so:\n%s", out)
	}
}

func TestLogReadWhole_StackLinesStayLinesReadAndSeveralStacksAreCounted(t *testing.T) {
	wholeOn(t)
	lines := background(400, logDay, time.Second, serviceLine)
	for _, at := range []int{300, 200, 100} {
		lines = withStacks(lines, at, fmt.Sprintf("ERROR job %d failed", at), "    at step one", "    at step two")
	}
	lines = withStacks(lines, len(lines)-1, "ERROR job 900 failed", "    at step three")
	onePod(lines).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	if got := logLineWith(out, "ERROR job"); !strings.HasSuffix(got, "| stacks of up to 2 lines follow 4 of its lines, the first one's last line: at step two") {
		t.Fatalf("%q\n%s", got, out)
	}
	if !strings.Contains(out, "    at step three\n") {
		t.Fatalf("the newest lines keep the stack lines:\n%s", out)
	}
}

func TestLogReadWhole_ALogWhoseLinesAllStartWithASpaceIsNotFolded(t *testing.T) {
	wholeOn(t)
	lines := background(300, logDay, time.Second, func(i int) string { return "  " + serviceLine(i) })
	onePod(lines).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "summary": true})
	if strings.Contains(out, "| a stack") || strings.Contains(out, "| stacks") || !strings.Contains(out, "- ×75 ") {
		t.Fatalf("every line is a line of its own:\n%s", out)
	}
}

// A level padded to its width (log4j's %5p, logback's %5level) starts " INFO" and " WARN": those lines are records of their
// own after an ERROR or a DEBUG line, and only the frames after them fold.
func TestLogReadWhole_ALevelPaddedToItsWidthIsNoStackLine(t *testing.T) {
	wholeOn(t)
	var lines []fixLine
	for i := 0; i < 400; i++ {
		at := logDay.Add(time.Duration(i) * time.Second)
		switch i % 4 {
		case 0:
			lines = append(lines, fixLine{at: at, text: fmt.Sprintf("DEBUG [main] c.e.Worker - picked job %d", i)})
		case 1:
			lines = append(lines, fixLine{at: at, text: fmt.Sprintf(" INFO [main] c.e.Api - GET /orders/%d 200", i)})
		case 2:
			lines = append(lines, fixLine{at: at, text: fmt.Sprintf(" WARN [main] c.e.Pool - slow borrow %dms", i)})
		default:
			lines = append(lines, fixLine{at: at, text: fmt.Sprintf("ERROR [main] c.e.Api - order %d failed", i)},
				fixLine{at: at, text: "\tat c.e.Api.handle(Api.java:42)"}, fixLine{at: at, text: "\tat c.e.Server.run(Server.java:7)"})
		}
	}
	onePod(lines).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "summary": true})
	for text, want := range map[string]string{
		"c.e.Api - GET": "- ×100 ",
		"slow borrow":   "W ×100 ",
		"picked job":    "- ×100 ",
	} {
		if got := logLineWith(out, text); !strings.HasPrefix(got, want) || strings.Contains(got, "| a stack") || strings.Contains(got, "| stacks") {
			t.Fatalf("%s: want %q first, got %q\n%s", text, want, got, out)
		}
	}
	if got := logLineWith(out, "failed"); !strings.HasPrefix(got, "E ×100 ") || !strings.HasSuffix(got, "| stacks of up to 2 lines follow 100 of its lines, the first one's last line: at c.e.Server.run(Server.java:7)") {
		t.Fatalf("the frames after the ERROR lines still fold: %q\n%s", got, out)
	}
}

// A line padded to its level's width is a line of its own, so the lines after it that write no level are its stack: a
// multi-line message after " WARN" takes no shapes of its own, in the run now and in the run before.
func TestLogReadWhole_ALevelPaddedToItsWidthIsTheHeadOfTheLinesAfterIt(t *testing.T) {
	wholeOn(t)
	run := func(start time.Time) []fixLine {
		lines := background(300, start, time.Second, serviceLine)
		for i := 100; i < 300; i += 50 {
			lines[i].text = " WARN [main] c.e.Config - the settings could not all be read:"
			lines[i+1].text = "    retry_limit: not a number"
			lines[i+2].text = "    timeout: missing"
		}
		return lines
	}
	pod := restartedPodWith(run(logDay))
	pod.now = map[string][]fixLine{"app": run(logDay.Add(10 * time.Minute))}
	pod.serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "summary": true})
	want := "WARN [main] c.e.Config - the settings could not all be read: | stacks of up to 2 lines follow 4 of its lines, the first one's last line: timeout: missing"
	if got := logLineWith(out, "W ×4 L101→L251 "); !strings.HasPrefix(got, "W ×4 L101→L251 ") || !strings.HasSuffix(got, want) || logLineWith(out, "retry_limit") != "" {
		t.Fatalf("the lines after each padded WARN line are its stack: %q\n%s", got, out)
	}
	if got := logLineWith(out, "# W ×4 "); !strings.HasSuffix(got, "WARN [main] c.e.Config - the settings could not all be read: | stacks of up to 2 lines follow 4 of its lines") {
		t.Fatalf("the run before's shape: %q\n%s", got, out)
	}
}

func TestLogReadWhole_ABlankLineIsNoStackHead(t *testing.T) {
	wholeOn(t)
	lines := background(300, logDay, time.Second, serviceLine)
	lines = withStacks(lines, 100, "", "  indented after a blank line", "  and another")
	onePod(lines).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "summary": true})
	if strings.Contains(out, "| a stack") || !strings.HasPrefix(logLineWith(out, "indented after a blank line"), "- ×1 L102 ") ||
		!strings.HasPrefix(logLineWith(out, "and another"), "- ×1 L103 ") {
		t.Fatalf("the lines after a blank line are lines of their own:\n%s", out)
	}
}

func TestLogReadWhole_AStackPastTwoHundredLinesStaysOneStack(t *testing.T) {
	wholeOn(t)
	var frames []string
	for i := 0; i < 450; i++ {
		frames = append(frames, fmt.Sprintf("\tat c.e.Deep.call%d(Deep.java:%d)", i, i))
	}
	lines := withStacks(background(300, logDay, time.Second, serviceLine), 100, "ERROR deep recursion", frames...)
	onePod(lines).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "summary": true})
	if got := logLineWith(out, "deep recursion"); !strings.HasSuffix(got, "| a stack of 200+ lines follows it, its last line: at c.e.Deep.call449(Deep.java:449)") {
		t.Fatalf("%q\n%s", got, out)
	}
	if strings.Contains(out, "Deep.call2") && !strings.Contains(logLineWith(out, "Deep.call2"), "deep recursion") {
		t.Fatalf("a frame past 200 got a shape of its own:\n%s", out)
	}
}

func TestLogReadWhole_AnErrorUnderALineThatIsNoneIsNoStackLine(t *testing.T) {
	wholeOn(t)
	lines := withStacks(background(300, logDay, time.Second, serviceLine), 100, "INFO starting nightly batch",
		"  connection refused by db-0:5432", "  retrying in 5s")
	onePod(lines).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "summary": true})
	if got := logLineWith(out, "connection refused"); !strings.HasPrefix(got, "E ×1 L102 ") {
		t.Fatalf("the error under an INFO line keeps its own shape: %q\n%s", got, out)
	}
	if got := logLineWith(out, "nightly batch"); strings.Contains(got, "| a stack") {
		t.Fatalf("%q", got)
	}
}

func TestMoreLine(t *testing.T) {
	for text, want := range map[string]bool{"\t... 12 more": true, "    ... 3 more": true, "\t... more": false, "\t...  more": false, "\t... x more": false, "\tat x": false, "... more": false} {
		if got := moreLine([]byte(text)); got != want {
			t.Errorf("%q: %v", text, got)
		}
	}
}
