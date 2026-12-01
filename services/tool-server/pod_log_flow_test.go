package main

import (
	"fmt"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

// The whole-log answer read as a sequence: each shape's first and last line and the numbers that moved between them,
// errors and rare lines in the order they first came, a rare line's end kept, the earliest error with its neighbours, a
// log stamped in one second ordered by its line numbers, and around_line. Off, none of it (the tail read's answer).

func shapeLines(out string) []string {
	var lines []string
	for _, line := range strings.Split(out, "\n") {
		if strings.HasPrefix(line, "E ×") || strings.HasPrefix(line, "W ×") || strings.HasPrefix(line, "- ×") {
			lines = append(lines, line)
		}
	}
	return lines
}

func TestLogReadWhole_AShapeSaysItsLastLineAndTheNumbersThatMoved(t *testing.T) {
	wholeOn(t)
	onePod(background(3600, logDay, time.Second, serviceLine)).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "summary": true})
	want := "- ×900 L2→L3598 06:00:01→06:59:57 +3s still [0.01→0.97, 3→10791]: INFO cache hit ratio=0.01 keys=3"
	if got := logLineWith(out, "cache hit"); got != want {
		t.Fatalf("want %q, got %q\n%s", want, got, out)
	}
	if got := logLineWith(out, "picked job"); !strings.HasPrefix(got, "- ×900 L4→L3600 ") || strings.Contains(got, "[") {
		t.Fatalf("a shape whose numbers are all hex or alike says none: %q", got)
	}
}

func TestLogReadWhole_ErrorsAndRareLinesComeInTheOrderTheyFirstCame(t *testing.T) {
	wholeOn(t)
	lines := background(6000, logDay, time.Second, serviceLine)
	lines[1000].text = "ERROR db: migration 42 left the schema half applied"
	for i := 4000; i < 6000; i += 5 {
		lines[i].text = fmt.Sprintf("ERROR api: query failed after %dms", 100+i%50)
	}
	lines[900].text = "INFO config: feature flag new-pricing turned on by operator"
	onePod(lines).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "summary": true})
	shapes := shapeLines(out)
	if len(shapes) < 4 || !strings.HasPrefix(shapes[0], "E ×1 L1001 ") || !strings.HasPrefix(shapes[1], "E ×400 L4001→L5996 ") ||
		!strings.HasPrefix(shapes[2], "- ×1 L901 ") || !strings.HasPrefix(shapes[3], "- ×") {
		t.Fatalf("the earliest error first, then the later one, then the rare line before the frequent ones:\n%s", out)
	}
}

func TestLogReadWhole_ARareLongLineKeepsItsEnd(t *testing.T) {
	wholeOn(t)
	lines := background(2000, logDay, time.Second, serviceLine)
	lines[700].text = "ERROR export: job 7 stopped: " + strings.Repeat("context frame; ", 120) + "cause: the volume /data is full"
	onePod(lines).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "summary": true})
	line := logLineWith(out, "ERROR export")
	if !strings.Contains(line, " … ") || !strings.HasSuffix(line, "cause: the volume /data is full") {
		t.Fatalf("a rare line's start and end: %q", line)
	}
	if n := utf8.RuneCountInString(line[strings.Index(line, "ERROR export"):]); n > wholeLogRareChars {
		t.Fatalf("%d characters of the line, past %d", n, wholeLogRareChars)
	}
	busy := logLineWith(out, "cache hit")
	if strings.Contains(busy, " … ") {
		t.Fatalf("a frequent shape's line is cut as before: %q", busy)
	}
}

func TestLogReadWhole_TheEarliestErrorComesWithTheLinesAroundIt(t *testing.T) {
	wholeOn(t)
	lines := background(3000, logDay, time.Second, serviceLine)
	lines[1200].text = "ERROR cache: eviction storm, 90% of keys dropped"
	lines[2500].text = "ERROR cache: eviction storm, 91% of keys dropped"
	onePod(lines).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	want := "# The earliest error line, L1201, with the 5 lines around it (L1199 to L1203):\nL1199 06:19:58 " + serviceLine(1198) +
		"\nL1200 06:19:59 " + serviceLine(1199) + "\nL1201 06:20:00 " + lines[1200].text + "\nL1202 06:20:01 " + serviceLine(1201) +
		"\nL1203 06:20:02 " + serviceLine(1202) + "\n# The newest "
	if !strings.Contains(out, want) {
		t.Fatalf("want the earliest error's lines before the newest:\n%s", out)
	}
	if n := utf8.RuneCountInString(out); n > wholeLogChars {
		t.Fatalf("%d characters, past %d", n, wholeLogChars)
	}
	quiet := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "tail_lines": 2000})
	if strings.Contains(quiet, "# The earliest error line") && strings.Index(quiet, "\nL1201 ") != strings.LastIndex(quiet, "\nL1201 ") {
		t.Fatalf("lines the newest part shows are not shown twice:\n%s", quiet)
	}
}

func TestLogReadWhole_LinesStampedInOneSecondAreOrderedByTheirNumbers(t *testing.T) {
	wholeOn(t)
	lines := background(1000, logDay, 0, serviceLine)
	for i := 900; i < 1000; i += 4 {
		lines[i].text = fmt.Sprintf("ERROR worker: task %d failed", i)
	}
	for i := 0; i < 100; i += 10 {
		lines[i].text = fmt.Sprintf("WARN worker: slow start %d", i)
	}
	onePod(lines).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	for _, want := range []string{
		"\n# Every line read is stamped in the same second, 2026-11-30T06:00:00Z: their line numbers give their order.\n",
		"\n# Error lines (25) in each tenth of the lines L1 to L1000: 0 0 0 0 0 0 0 0 0 25\n",
		"\n# Warning lines (10) in each tenth of the lines L1 to L1000: 10 0 0 0 0 0 0 0 0 0\n",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("want %q:\n%s", want, out)
		}
	}
	spread := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "since_time": "2026-11-30T06:00:00Z"})
	if !strings.Contains(spread, "stamped in the same second") {
		t.Fatalf("a time range read says it too:\n%s", spread)
	}
}

func TestLogReadWhole_ALogWhoseTimesSpreadSaysNothingOfThem(t *testing.T) {
	wholeOn(t)
	onePod(background(1000, logDay, time.Second, serviceLine)).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	if strings.Contains(out, "stamped") || strings.Contains(out, "each tenth of the lines") {
		t.Fatalf("no line on the times of a log read over minutes:\n%s", out)
	}
	burst := background(100, logDay, 50*time.Millisecond, serviceLine)
	burst[60].text = "ERROR boot: listener failed"
	onePod(burst).serve(t)
	out = callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	if !strings.Contains(out, "\n# Every line read is stamped within 5s from 2026-11-30T06:00:00Z: their line numbers give their order.\n") ||
		!strings.Contains(out, "\n# Error lines (1) in each tenth of the lines L1 to L100: 0 0 0 0 0 0 1 0 0 0\n") {
		t.Fatalf("a log written within seconds:\n%s", out)
	}
}

func TestLogReadWhole_AroundALineReadsItsNeighbours(t *testing.T) {
	wholeOn(t)
	lines := background(5000, logDay, time.Second, serviceLine)
	lines[3000].text = "ERROR sync: peer rejected batch " + strings.Repeat("x", 900) + " reason: schema version 7 is not 8"
	onePod(lines).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "around_line": 3001, "around": 2})
	head, rest, _ := strings.Cut(out, "# The 5 lines around L3001 (L2999 to L3003):\n")
	if !strings.HasPrefix(head, "# Pod log of shop/web-1 container app (the run now): read whole, 5000 lines") || strings.Contains(head, "# Every line") {
		t.Fatalf("what was read, then the lines around it alone:\n%s", out)
	}
	want := []string{"L2999 06:49:58 " + serviceLine(2998), "L3000 06:49:59 " + serviceLine(2999)}
	got := strings.Split(strings.TrimSuffix(rest, "\n"), "\n")
	if len(got) != 5 || got[0] != want[0] || got[1] != want[1] || !strings.HasSuffix(got[2], "reason: schema version 7 is not 8") {
		t.Fatalf("the lines around L3001, its own whole to its end:\n%s", out)
	}
	past := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "around_line": 9000})
	if !strings.Contains(past, "# L9000 is past the 5000 lines read: around_line takes a line number of this read.\n") {
		t.Fatalf("a line past the read:\n%s", past)
	}
	wide := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "around_line": 2500, "around": 1000})
	if n := utf8.RuneCountInString(wide); n > wholeLogChars || !strings.Contains(wide, "lines around L2500 (L2400 to ") {
		t.Fatalf("%d characters; at most %d lines on each side, within the answer's length:\n%s", n, wholeLogAroundMax, wide)
	}
}

func TestLogReadWhole_OffAroundLineChangesNothing(t *testing.T) {
	t.Setenv("AI_LOG_READ_WHOLE", "false")
	onePod(background(300, logDay, time.Second, serviceLine)).serve(t)
	base := args{"pod_name": "web-1", "namespace": "shop", "container": "app", "tail_lines": 20}
	plain := callLogs(t, base)
	with := args{"around_line": 100, "around": 5}
	for k, v := range base {
		with[k] = v
	}
	if got := callLogs(t, with); got != plain || strings.Contains(got, "# Pod log") {
		t.Fatalf("off, around_line is not read:\n%s\n---\n%s", got, plain)
	}
}

func TestLineSpread_CountsEachLineInItsTenth(t *testing.T) {
	for _, total := range []int{10, 64, 1000, 123457} {
		var s lineSpread
		for n := 1; n <= total; n++ {
			s.add(n)
		}
		parts := s.tenths(total)
		sum := 0
		for _, n := range parts {
			sum += n
			if n < total/10-s.width || n > total/10+s.width+1 {
				t.Fatalf("%d lines: tenths %v, each about a tenth (width %d)", total, parts, s.width)
			}
		}
		if sum != total || s.total != total {
			t.Fatalf("%d lines: %v add up to %d", total, parts, sum)
		}
	}
}

func TestShapeValues_EachLineIsMaskedWholeBeforeTheCutAndBothAreCutAlike(t *testing.T) {
	r := newWholeLogRead(wholeLogAskOf(args{}, logDay))
	values := func(first, last string) string {
		s := &wholeLogShape{count: 2, example: r.lineOut(1, logDay, "", first, true), lastN: 2, lastLine: r.lineOut(2, logDay, "", last, false)}
		return r.shapeValues(s)
	}
	pad := strings.Repeat("a", 495)
	// an access key that the cut at wholeLogValueChars would split, read whole it is masked: none of its digits is said
	got := values("INFO job=7 "+pad+" key=AKIA1111222233334444 took=10ms", "INFO job=9 "+pad+" key=AKIA5555666677778888 took=30ms")
	if got != "7→9" {
		t.Fatalf("want only the job's numbers, got %q", got)
	}
	// a line longer than wholeLogValueChars still says what moved before the cut, and nothing the cut split
	long := strings.Repeat("b", 600)
	if got := values("WARN queue depth=12 lag=3 "+long+" end=1", "WARN queue depth=480 lag=95 "+long+" end=2"); got != "12→480, 3→95" {
		t.Fatalf("a long line: %q", got)
	}
	if got := values("INFO n=1 "+strings.Repeat("c", 500)+" id=123456", "INFO n=2 "+strings.Repeat("c", 500)+" id=987654"); got != "1→2" {
		t.Fatalf("a number the cut splits is not read: %q", got)
	}
}

func TestLogReadWhole_LongRareLinesLeaveRoomForTheBusyShapes(t *testing.T) {
	wholeOn(t)
	lines := background(3000, logDay, time.Second, serviceLine)
	for i := 0; i < 30; i++ {
		lines[100+i*50].text = fmt.Sprintf("INFO audit %c: ", 'a'+rune(i%26)) + strings.Repeat(fmt.Sprintf("%c", 'k'+rune(i%10)), 700) + " done"
	}
	onePod(lines).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "summary": true})
	if logLineWith(out, "cache hit") == "" || logLineWith(out, "picked job") == "" || logLineWith(out, "INFO audit a: ") == "" {
		t.Fatalf("rare lines first, and the busy shapes still listed:\n%s", out)
	}
	if n := utf8.RuneCountInString(out); n > wholeLogChars {
		t.Fatalf("%d characters, past %d", n, wholeLogChars)
	}
}
