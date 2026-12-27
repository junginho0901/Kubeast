package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// fixLine is one line a container wrote.
type fixLine struct {
	at   time.Time
	text string
}

// aLoggedPod answers kubectl as the kubelet and kubectl do of one pod: each container's log of the run now and of the run
// before, a time in front of each line with --timestamps, --since, --since-time and --tail applied per container, the
// [pod/…/container] prefix, kubectl's line of the container it picked on stderr, and get pods' JSON of the runs.
type aLoggedPod struct {
	namespace, pod string
	containers     []string
	now, before    map[string][]fixLine
	started        time.Time // the run now
	beforeStarted  time.Time
	beforeEnded    time.Time
	beforeEnd      map[string]interface{} // the run before's reason, exitCode and message, as the API gives them
	missing        bool                   // the pod is not there
}

func (p *aLoggedPod) printed(v []string) (lines []string, stderr string, err error) {
	if p.missing {
		return nil, fmt.Sprintf("Error from server (NotFound): pods %q not found", p.pod), errors.New("exit status 1")
	}
	containers := p.containers
	switch i := slices.Index(v, "-c"); {
	case i >= 0:
		containers = []string{v[i+1]}
	case !has(v, "--all-containers=true"):
		containers = p.containers[:1]
		if len(p.containers) > 1 {
			stderr = fmt.Sprintf("Defaulted container %q out of: %s\n", p.containers[0], strings.Join(p.containers, ", "))
		}
	}
	runs := p.now
	if has(v, "--previous") {
		runs = p.before
		if runs == nil {
			return nil, fmt.Sprintf("Error from server (BadRequest): previous terminated container %q in pod %q not found", containers[0], p.pod), errors.New("exit status 1")
		}
	}
	var since time.Time
	tail := -1
	for i, a := range v {
		switch {
		case strings.HasPrefix(a, "--since-time="):
			since, _ = time.Parse(time.RFC3339, strings.TrimPrefix(a, "--since-time="))
		case strings.HasPrefix(a, "--since="):
			d, _ := time.ParseDuration(strings.TrimPrefix(a, "--since="))
			since = time.Now().Add(-d)
		case a == "--tail":
			tail, _ = strconv.Atoi(v[i+1])
		}
	}
	for _, c := range containers {
		var window []fixLine
		for _, l := range runs[c] {
			if since.IsZero() || !l.at.Before(since) {
				window = append(window, l)
			}
		}
		if tail >= 0 && tail < len(window) {
			window = window[len(window)-tail:]
		}
		for _, l := range window {
			s := l.text
			if has(v, "--timestamps") {
				s = l.at.UTC().Format("2006-01-02T15:04:05.000000000Z07:00") + " " + s
			}
			if has(v, "--prefix") {
				s = "[pod/" + p.pod + "/" + c + "] " + s
			}
			lines = append(lines, s)
		}
	}
	return lines, stderr, nil
}

func (p *aLoggedPod) podsJSON() string {
	type state struct {
		Running    map[string]string      `json:"running,omitempty"`
		Terminated map[string]interface{} `json:"terminated,omitempty"`
	}
	var statuses []map[string]interface{}
	for _, c := range p.containers {
		st := map[string]interface{}{"name": c, "state": state{Running: map[string]string{"startedAt": p.started.Format(time.RFC3339)}}}
		if !p.beforeStarted.IsZero() {
			ended := map[string]interface{}{"startedAt": p.beforeStarted.Format(time.RFC3339), "finishedAt": p.beforeEnded.Format(time.RFC3339)}
			for k, v := range p.beforeEnd {
				ended[k] = v
			}
			st["lastState"] = state{Terminated: ended}
		}
		statuses = append(statuses, st)
	}
	out, _ := json.Marshal(map[string]interface{}{"items": []interface{}{map[string]interface{}{
		"metadata": map[string]string{"name": p.pod}, "status": map[string]interface{}{"containerStatuses": statuses}}}})
	return string(out)
}

// kubectl is what kubectlExec gives: stderr and stdout in one, as the tail read and get read it.
func (p *aLoggedPod) kubectl(a []string) (string, error) {
	v := verb(a)
	if v[0] == "get" {
		if p.missing {
			return "", nil
		}
		if has(v, "json") {
			return p.podsJSON(), nil
		}
		return namesRead(strings.Join(p.containers, " "), p.containers...), nil
	}
	lines, stderr, err := p.printed(v)
	if err != nil {
		return kubectlErr(stderr)
	}
	out := stderr + strings.Join(lines, "\n")
	if len(lines) > 0 {
		out += "\n"
	}
	return out, nil
}

// serve scripts both kubectl runners with the pod: the whole read's lines and every other run. It records the runs.
func (p *aLoggedPod) serve(t *testing.T) (runs, streams *[][]string) {
	t.Helper()
	runs = fakeKubectl(t, p.kubectl)
	orig := kubectlLinesExec
	var calls [][]string
	kubectlLinesExec = func(ctx context.Context, argv []string, line func([]byte, int) bool) ([]byte, error) {
		calls = append(calls, verb(argv))
		lines, stderr, err := p.printed(verb(argv))
		if err != nil {
			return []byte(stderr), err
		}
		for _, l := range lines {
			if ctx.Err() != nil {
				return []byte(stderr), ctx.Err()
			}
			if !line([]byte(l), len(l)+1) {
				return []byte(stderr), nil
			}
		}
		return []byte(stderr), nil
	}
	t.Cleanup(func() { kubectlLinesExec = orig })
	return runs, &calls
}

func wholeOn(t *testing.T) {
	t.Helper()
	t.Setenv("AI_LOG_READ_WHOLE", "true")
}

var logDay = time.Date(2026, 11, 30, 6, 0, 0, 0, time.UTC)

// background makes n lines of a working service, one every step from start, line i of them given by write.
func background(n int, start time.Time, step time.Duration, write func(i int) string) []fixLine {
	lines := make([]fixLine, n)
	for i := range lines {
		lines[i] = fixLine{at: start.Add(time.Duration(i) * step), text: write(i)}
	}
	return lines
}

func serviceLine(i int) string {
	switch i % 4 {
	case 0:
		return fmt.Sprintf("INFO GET /api/v1/orders/%d 200 %dms", 100000+i, i%97)
	case 1:
		return fmt.Sprintf("INFO cache hit ratio=0.%02d keys=%d", i%100, i*3)
	case 2:
		return fmt.Sprintf("INFO POST /api/v1/carts/%d/items 201 %dms", i, i%41)
	}
	return fmt.Sprintf("DEBUG worker %d picked job %08x", i%8, i*7919)
}

func onePod(lines []fixLine) *aLoggedPod {
	return &aLoggedPod{namespace: "shop", pod: "web-1", containers: []string{"app"}, now: map[string][]fixLine{"app": lines}, started: lines[0].at.Add(-2 * time.Second)}
}

func callLogs(t *testing.T, a args) string {
	t.Helper()
	out, err := handleGetPodLogs(context.Background(), a, http.Header{})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func logLineWith(answer, text string) string {
	for _, line := range strings.Split(answer, "\n") {
		if strings.Contains(line, text) {
			return line
		}
	}
	return ""
}

const decisive = `ERROR payment: dial tcp 10.0.3.14:8443: connect: connection refused (order 81723)`

func TestLogReadWhole_TheDecisiveLineInTheMiddleOfAHundredThousandLinesIsInTheAnswer(t *testing.T) {
	wholeOn(t)
	lines := background(100000, logDay, 50*time.Millisecond, serviceLine)
	lines[50000].text = decisive
	pod := onePod(lines)
	_, streams := pod.serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	if n := utf8.RuneCountInString(out); n > wholeLogChars {
		t.Fatalf("%d characters, past %d:\n%s", n, wholeLogChars, out)
	}
	if !strings.HasPrefix(out, "# Pod log of shop/web-1 container app (the run now): read whole, 100000 lines (") {
		t.Fatalf("the answer does not start with what was read:\n%s", out)
	}
	line := logLineWith(out, "connection refused")
	if !strings.HasPrefix(line, "E ×1 L50001 06:41:40 +") || !strings.Contains(line, "ended: "+decisive) {
		t.Fatalf("the decisive line's shape: %q\n%s", line, out)
	}
	if !strings.Contains(out, "# The newest ") || !strings.HasSuffix(strings.TrimSpace(out), serviceLine(99999)) {
		t.Fatalf("the newest lines are not last:\n%s", out)
	}
	if len(*streams) != 1 || has((*streams)[0], "--tail") || !has((*streams)[0], "--timestamps") {
		t.Fatalf("the read: %v", *streams)
	}
}

func TestLogReadWhole_ASearchCountsTheWholeLogAndShowsBothEnds(t *testing.T) {
	wholeOn(t)
	lines := background(100000, logDay, 50*time.Millisecond, serviceLine)
	var at []int
	for i := 10; i < 100000; i += 997 {
		lines[i].text = fmt.Sprintf("WARN upstream timeout after %dms calling inventory", 3000+i%500)
		at = append(at, i)
	}
	pod := onePod(lines)
	pod.serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "grep": "TIMEOUT|no-such-word"})
	first, last := lines[at[0]].at.Format(time.RFC3339), lines[at[len(at)-1]].at.Format(time.RFC3339)
	want := fmt.Sprintf(`# grep "TIMEOUT|no-such-word": %d of 100000 lines matched, the first at L11 %s, the last at L%d %s`, len(at), first, at[len(at)-1]+1, last)
	if !strings.HasPrefix(out, want) {
		t.Fatalf("want the first line %q:\n%s", want, out)
	}
	if !strings.Contains(out, "\n# The first ") || !strings.Contains(out, "\n# The last ") || !strings.Contains(out, "matches between them not shown") {
		t.Fatalf("both ends:\n%s", out)
	}
	if !strings.Contains(out, "\nL11 06:00:00 WARN upstream timeout") || !strings.Contains(out, fmt.Sprintf("\nL%d ", at[len(at)-1]+1)) {
		t.Fatalf("the first and the last match with their numbers:\n%s", out)
	}
	if utf8.RuneCountInString(out) > wholeLogChars {
		t.Fatalf("too long: %d", utf8.RuneCountInString(out))
	}
}

func TestLogReadWhole_ASearchWithoutAMatchIsCommentLinesAlone(t *testing.T) {
	wholeOn(t)
	lines := background(3000, logDay, time.Second, serviceLine)
	lines[100].text = "ERROR db: too many connections"
	onePod(lines).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "grep": "refused"})
	if !strings.HasPrefix(out, `# grep "refused": 0 of 3000 lines matched`) {
		t.Fatalf("%s", out)
	}
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		if !strings.HasPrefix(line, "# ") {
			t.Fatalf("a line that is no comment, which a search without a match must not have (investigation answers.empty): %q", line)
		}
	}
	if !strings.Contains(out, "too many connections") {
		t.Fatalf("the error shapes are named:\n%s", out)
	}
}

func TestLogReadWhole_ATimeRangeIsReadAndSaid(t *testing.T) {
	wholeOn(t)
	lines := background(7200, logDay, time.Second, serviceLine)
	lines[3700].text = decisive
	pod := onePod(lines)
	_, streams := pod.serve(t)
	from, until := logDay.Add(time.Hour), logDay.Add(70*time.Minute)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app",
		"since_time": from.Format(time.RFC3339), "until_time": until.Format(time.RFC3339), "since": "5m"})
	if !has((*streams)[0], "--since-time=2026-11-30T07:00:00Z") || slices.ContainsFunc((*streams)[0], func(a string) bool { return strings.HasPrefix(a, "--since=") }) {
		t.Fatalf("the read: %v", (*streams)[0])
	}
	for _, want := range []string{"read from since_time 2026-11-30T07:00:00Z (older lines not read) to until_time 2026-11-30T07:10:00Z (later lines not read), 601 lines",
		"# since was left out: since_time was given.", "E ×1 L101 07:01:40"} {
		if !strings.Contains(out, want) {
			t.Fatalf("want %q:\n%s", want, out)
		}
	}
	none := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "since_time": "2026-11-30T09:00:00Z"})
	if none != "# No line was read: the log of shop/web-1 (the run now) holds no line within since_time 2026-11-30T09:00:00Z.\n" {
		t.Fatalf("%q", none)
	}
}

func TestLogReadWhole_ThePreviousRunIsReadAndItsTimesSaid(t *testing.T) {
	wholeOn(t)
	before := background(500, logDay, time.Second, serviceLine)
	before = append(before, fixLine{at: logDay.Add(500 * time.Second), text: "FATAL could not write /data/wal/000000010000000000000042: No space left on device"})
	pod := onePod(background(20, logDay.Add(10*time.Minute), time.Second, serviceLine))
	pod.before = map[string][]fixLine{"app": before}
	pod.beforeStarted, pod.beforeEnded, pod.started = logDay.Add(-time.Second), logDay.Add(501*time.Second), logDay.Add(10*time.Minute-time.Second)
	_, streams := pod.serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "previous": true})
	if !has((*streams)[0], "--previous") {
		t.Fatalf("%v", *streams)
	}
	for _, want := range []string{"container app (the run before (previous=true)): read whole, 501 lines",
		"# Container app: the run before started 2026-11-30T05:59:59Z and ended 2026-11-30T06:08:21Z; the run now started 2026-11-30T06:09:59Z.",
		"E ×1 L501 06:08:20 +501s still: FATAL could not write"} {
		if !strings.Contains(out, want) {
			t.Fatalf("want %q:\n%s", want, out)
		}
	}
	now := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	if !strings.Contains(now, "# Container app started 2026-11-30T06:09:59Z; it ran before, and that run ended 2026-11-30T06:08:21Z (previous=true reads it).") {
		t.Fatalf("%s", now)
	}
}

func TestLogReadWhole_ABudgetStopsTheReadAndTheAnswerSaysWhatWasLeftOut(t *testing.T) {
	wholeOn(t)
	lines := background(20000, logDay, time.Second, serviceLine)
	lines[19990].text = decisive
	for name, set := range map[string]func(){
		"bytes": func() { wholeLogMaxBytes = 400 << 10 },
		"lines": func() { wholeLogMaxLines = 5000 },
		"time":  func() { wholeLogWait = time.Nanosecond },
	} {
		t.Run(name, func(t *testing.T) {
			b, l, w := wholeLogMaxBytes, wholeLogMaxLines, wholeLogWait
			t.Cleanup(func() { wholeLogMaxBytes, wholeLogMaxLines, wholeLogWait = b, l, w })
			set()
			_, streams := onePod(lines).serve(t)
			out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
			if len(*streams) != 2 || !has((*streams)[1], "--tail") || (*streams)[1][slices.Index((*streams)[1], "--tail")+1] != "200" {
				t.Fatalf("the newest lines are read again: %v", *streams)
			}
			if !strings.Contains(out, "; the read stopped at its budget of ") || !strings.Contains(out, " were not read but for the newest 200 (") {
				t.Fatalf("the header says what was not read:\n%s", out)
			}
			if line := logLineWith(out, "connection refused"); !strings.HasPrefix(line, "E ×1 end-9 ") {
				t.Fatalf("the newest lines are counted, numbered from the end: %q\n%s", line, out)
			}
			if !strings.HasSuffix(strings.TrimSpace(out), serviceLine(19999)) || !strings.Contains(out, "\nend-0 ") {
				t.Fatalf("the newest line ends the answer:\n%s", out)
			}
		})
	}
}

func TestLogReadWhole_ShapesSayWhenTheyCameAndWhetherTheyStillCome(t *testing.T) {
	wholeOn(t)
	lines := background(3600, logDay, time.Second, serviceLine)
	for i := 1; i <= 30; i++ { // start-up: the first 30 seconds
		lines[i].text = fmt.Sprintf("WARN kafka: leader not available for partition %d, retrying", i%6)
	}
	lines[1800].text = "ERROR checkout: card processor returned 502 for order 4411"
	for i := 3400; i < 3600; i += 10 { // the last minutes
		lines[i].text = fmt.Sprintf("ERROR redis: dial tcp 10.0.5.20:6379: i/o timeout after %dms", 500+i%7)
	}
	pod := onePod(lines)
	pod.started = logDay
	pod.serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "summary": true})
	for text, want := range map[string]string{
		"redis":      "E ×20 L3401→L3591 06:56:40→06:59:50 +3400s still [505→506; values per <_>: 1, 7]: ERROR redis: dial tcp 10.0.5.20:6379: i/o timeout after 505ms",
		"card":       "E ×1 L1801 06:30:00 +1800s ended: ERROR checkout",
		"kafka":      "W ×30 L2→L31 06:00:01→06:00:30 +1s start-up ended [1→0; values per <_>: 6]: WARN kafka: leader not available for partition 1, retrying",
		"Error line": "# Error lines (21) in each tenth of 06:00:00 to 06:59:59: 0 0 0 0 0 1 0 0 0 20",
	} {
		if !strings.Contains(logLineWith(out, text), want) {
			t.Fatalf("%s: want %q, got %q\n%s", text, want, logLineWith(out, text), out)
		}
	}
	if strings.Contains(out, "# The newest") {
		t.Fatalf("summary gives the shapes alone:\n%s", out)
	}
}

func TestLogReadWhole_ARareErrorComesBeforeANoisyWarning(t *testing.T) {
	wholeOn(t)
	lines := background(60000, logDay, 100*time.Millisecond, func(i int) string {
		if i%2 == 0 {
			return fmt.Sprintf("WARN pool: connection to db-%d slow, took %dms", i%3, 1000+i%900)
		}
		return serviceLine(i)
	})
	lines[21001].text = "ERROR checkout: card processor returned 502 for order 81723"
	onePod(lines).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app"})
	shapes := strings.Split(out[strings.Index(out, "\n# Every line"):], "\n")[2:]
	if !strings.HasPrefix(shapes[0], "E ×1 L21002 ") || !strings.HasPrefix(shapes[1], "W ×") {
		t.Fatalf("errors first, then warnings:\n%s", out)
	}
}

func TestLogReadWhole_TheFirstLinesWithHeadLines(t *testing.T) {
	wholeOn(t)
	onePod(background(5000, logDay, time.Second, serviceLine)).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "head_lines": 3})
	if !strings.HasSuffix(out, "# The first 3 lines read (L1 to L3):\nL1 06:00:00 "+serviceLine(0)+"\nL2 06:00:01 "+serviceLine(1)+"\nL3 06:00:02 "+serviceLine(2)+"\n") {
		t.Fatalf("%s", out)
	}
}

func TestLogReadWhole_EveryContainerIsReadWithItsName(t *testing.T) {
	wholeOn(t)
	pod := onePod(background(100, logDay, time.Second, serviceLine))
	pod.containers = []string{"app", "proxy"}
	pod.now["proxy"] = []fixLine{{at: logDay.Add(5 * time.Second), text: "ERROR upstream connect error or disconnect/reset before headers. reset reason: connection failure"}}
	_, streams := pod.serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "all_containers": true})
	if !has((*streams)[0], "--all-containers=true") || !has((*streams)[0], "--prefix") || !has((*streams)[0], "--ignore-errors") {
		t.Fatalf("%v", *streams)
	}
	if !strings.Contains(out, "# Pod log of shop/web-1, every container one after another (the run now): read whole, 101 lines") ||
		!strings.Contains(out, "+7s still: [proxy] ERROR upstream connect error") {
		t.Fatalf("%s", out)
	}
}

func TestLogReadWhole_KubectlsPickedContainerIsSaid(t *testing.T) {
	wholeOn(t)
	pod := onePod(background(10, logDay, time.Second, serviceLine))
	pod.containers = []string{"app", "proxy"}
	pod.serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop"})
	if !strings.Contains(out, "# Pod log of shop/web-1 container app (the run now)") || !strings.Contains(out, `# kubectl: Defaulted container "app" out of: app, proxy`) {
		t.Fatalf("%s", out)
	}
}

// What the whole read has nothing to say of is answered by the tail read, as with the switch off.
func TestLogReadWhole_WhatItLeavesIsTheTailReadsAnswer(t *testing.T) {
	cases := map[string]*aLoggedPod{
		"missing pod": {namespace: "shop", pod: "web-1", containers: []string{"app"}, missing: true},
		"empty log":   {namespace: "shop", pod: "web-1", containers: []string{"app"}, now: map[string][]fixLine{"app": nil}, started: logDay},
		"no previous": {namespace: "shop", pod: "web-1", containers: []string{"app"}, now: map[string][]fixLine{"app": background(3, logDay, time.Second, serviceLine)}, started: logDay},
	}
	for name, pod := range cases {
		a := args{"pod_name": "web-1", "namespace": "shop", "container": "app"}
		if name == "no previous" {
			a["previous"] = true
		}
		t.Setenv("AI_LOG_READ_WHOLE", "false")
		pod.serve(t)
		off := callLogs(t, a)
		wholeOn(t)
		_, streams := pod.serve(t)
		if on := callLogs(t, a); on != off || len(*streams) != 1 {
			t.Fatalf("%s: on %q, off %q, streams %v", name, on, off, *streams)
		}
	}
}

func TestLogReadWhole_OffTheLogIsNotReadWhole(t *testing.T) {
	for _, v := range []string{"", "false", "0", "no"} {
		t.Setenv("AI_LOG_READ_WHOLE", v)
		_, streams := onePod(background(100, logDay, time.Second, serviceLine)).serve(t)
		out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "summary": true, "head_lines": 5, "since_time": "2026-11-30T06:00:00Z"})
		if len(*streams) != 0 || strings.Contains(out, "# Pod log") || !strings.HasSuffix(out, serviceLine(99)+"\n") {
			t.Fatalf("%q: %v\n%s", v, *streams, out)
		}
	}
}

func TestLogReadWhole_TheAnswerFitsTheModelsLength(t *testing.T) {
	wholeOn(t)
	lines := background(50000, logDay, 100*time.Millisecond, func(i int) string {
		return fmt.Sprintf("ERROR shape-%d %s", i%400, strings.Repeat("x", i%300))
	})
	onePod(lines).serve(t)
	for _, limit := range []int{1000, 2000, 6000, 25000} {
		for _, extra := range []args{{}, {"summary": true}, {"grep": "shape-1"}, {"head_lines": 2000}} {
			a := args{"pod_name": "web-1", "namespace": "shop", "container": "app", "result_chars": limit}
			for k, v := range extra {
				a[k] = v
			}
			out := callLogs(t, a)
			if n := utf8.RuneCountInString(out); n > max(limit-max(300, limit/16), wholeLogCharsMin)+400 {
				t.Fatalf("%d %v: %d characters", limit, extra, n)
			}
		}
	}
}

func TestLogReadWhole_CredentialsAreMaskedBeforeALineIsCut(t *testing.T) {
	wholeOn(t)
	prevOpts, prevAuth := redactOpts, toolAuth
	t.Cleanup(func() { redactOpts, toolAuth = prevOpts, prevAuth })
	redactOpts = redact.Options{Enabled: true, PII: true, Disabled: map[string]bool{}}
	jwt := "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEyMzQ1Njc4OTAifQ.c2lnbmF0dXJlLXNpZ25hdHVyZS1zaWduYXR1cmU"
	lines := background(2000, logDay, time.Second, serviceLine)
	lines[10].text = "ERROR login failed: password=hunter2-very-secret for reader@example.com " + strings.Repeat("y", 400)
	lines[11].text = strings.Repeat("z", 230) + " Authorization: Bearer " + jwt
	lines[12].text = "ERROR s3 put failed with AKIAIOSFODNN7EXAMPLE"
	lines[13].text = "ERROR mail to writer@example.org failed: " + strings.Repeat("q", 1200)
	onePod(lines).serve(t)
	resetKubeconfigCache()
	_, restore := mockK8sService(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"kubeconfig":"","in_cluster":true}`))
	})
	t.Cleanup(restore)
	toolAuth = fakeValidator{payload: auth.TokenPayload{UserID: "u1", Email: "reader@example.com",
		Perms: auth.PermissionMatrix{"prod": {"ai.tool.*", "resource.pod.read"}}, Roles: map[string]string{"prod": "Read"}}}
	for _, a := range []args{{"summary": true}, {"grep": "failed|bearer"}, {"head_lines": 20}} {
		a["pod_name"], a["namespace"], a["container"], a["cluster"] = "web-1", "shop", "app", "prod"
		body, _ := json.Marshal(map[string]interface{}{"name": "k8s_get_pod_logs", "arguments": a})
		req := httptest.NewRequest(http.MethodPost, "/call", bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer t")
		rec := httptest.NewRecorder()
		handleCall(rec, req, buildToolRegistry())
		var resp ToolCallResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil || rec.Code != http.StatusOK {
			t.Fatalf("%d %v: %s", rec.Code, err, rec.Body.String())
		}
		for _, secret := range []string{"hunter2", "reader@example.com", "writer@example", jwt[:20], "AKIAIOSFODNN7EXAMPLE", "c2lnbmF0dXJl"} {
			if strings.Contains(resp.Content, secret) {
				t.Fatalf("%v: %q is in the answer:\n%s", a, secret, resp.Content)
			}
		}
		if _, head := a["head_lines"]; head && !strings.Contains(resp.Content, "L14 06:00:13 (more than 1000 characters, personal data)") {
			t.Fatalf("a long line with personal data is not cut:\n%s", resp.Content)
		}
		if resp.Redacted == nil || resp.Redacted.Count == 0 {
			t.Fatalf("%v: the masks are not counted: %+v", a, resp.Redacted)
		}
	}
}

func TestEachLogLine_TakesLongLinesAndALastLineWithoutAnEnd(t *testing.T) {
	long := strings.Repeat("a", wholeLogLineKeep+100)
	var got []string
	var sizes []int
	eachLogLine(strings.NewReader("one\r\n"+long+"\nlast"), func(text []byte, size int) bool {
		got = append(got, string(text))
		sizes = append(sizes, size)
		return true
	})
	if len(got) != 3 || got[0] != "one" || got[1] != long[:wholeLogLineKeep] || got[2] != "last" || !slices.Equal(sizes, []int{5, len(long) + 1, 4}) {
		t.Fatalf("%d lines, sizes %v", len(got), sizes)
	}
	n := 0
	if !eachLogLine(strings.NewReader("a\nb\nc\n"), func([]byte, int) bool { n++; return n < 2 }) || n != 2 {
		t.Fatalf("a stop: %d", n)
	}
}

func TestPodLineShape_IsLineShapeWithoutQuotesOrAddresses(t *testing.T) {
	words := []string{"GET", "/api/v1/orders/", "10.0.3.14", "10.0.3.14:8443", "1.2.3.4.5", "1234.5.6.7", "x1.2.3.4", "a1.2.3.4b",
		"deadbeef12", "0xDEADBEEF1", "abc12345", "12345678", "ab12", "123e4567-e89b-12d3-a456-426614174000", "123e4567-e89b-12d3-a456-426614174000x",
		"E1130", "I1130", "10:00:00.123456", "file.go:42]", "-", ":", "=", "_", "x_1", "  ", "\t", "é", "日本", "v2", "0x", "0x12ab34cd56", "200",
		"connection", "refused", "(", ")", "[", "]", ",", ".", "1.2.3.4:80x", "1.2.3.4:", "abcdef0123456789abcdef", "ABCDEF12", "_12ab34cd56"}
	seed := uint64(1)
	next := func(n int) int {
		seed = seed*6364136223846793005 + 1442695040888963407
		return int(seed>>33) % n
	}
	for i := 0; i < 20000; i++ {
		var b strings.Builder
		for k := next(12); k >= 0; k-- {
			b.WriteString(words[next(len(words))])
			if next(3) > 0 {
				b.WriteString([]string{" ", "", ".", "-", "/", ":"}[next(6)])
			}
		}
		line := b.String()
		if got, want := podLineShape(line, true), lineShape(line); got != want {
			t.Fatalf("%q: %q, lineShape %q", line, got, want)
		}
	}
	for line, want := range map[string]string{
		`user "alice" not found in group 'admins'`:              `user "<_>" not found in group '<_>'`,
		`{"level":"error","msg":"connection refused","id":"7"}`: `{"level":"error","msg":"connection refused","id":"<_>"}`,
		`msg="request failed" user="bob"`:                       `msg="request failed" user="bob"`,
		`login failed for bob.smith@example.com.`:               `login failed for <_>.`,
		`it can't be done`:                                      `it can't be done`,
	} {
		if got := podLineShape(line, true); got != want {
			t.Errorf("%q: %q, want %q", line, got, want)
		}
	}
}

func TestLevelOf_TheLevelALineWritesComesBeforeItsWords(t *testing.T) {
	for shape, want := range map[string]int{
		`{"level":"info","msg":"no error"}`:           levelOther,
		`level=warn msg="disk <_>% full"`:             levelWarn,
		`E<_> <_>:<_>:<_>.<_> <_> x.go:<_>]`:          levelError,
		`[ERROR] boom`:                                levelError,
		`INFO more info about errors`:                 levelOther,
		`connection refused`:                          levelError,
		`retrying in <_>s`:                            levelWarn,
		`GET /health <_>`:                             levelOther,
		`java.lang.OutOfMemoryError: Java heap space`: levelError,
		`Caused by: java.lang.NullPointerException`:   levelError,
		`the terror of <_>`:                           levelOther,
	} {
		if got := levelOf(shape); got != want {
			t.Errorf("%q: %d, want %d", shape, got, want)
		}
	}
}

func BenchmarkWholeLogRead(b *testing.B) {
	lines := background(100000, logDay, 50*time.Millisecond, serviceLine)
	var printed [][]byte
	for _, l := range lines {
		printed = append(printed, []byte(l.at.Format(time.RFC3339Nano)+" "+l.text))
	}
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		r := newWholeLogRead(wholeLogAskOf(args{"pod_name": "web-1", "namespace": "shop"}, logDay))
		start := time.Now()
		for _, p := range printed {
			r.take(p, len(p)+1, start, false)
		}
		_ = r.answer(context.Background())
	}
}

// wholeLogAnswersFile holds answers of the whole-log read that ai-service's tests read (test_log_read_whole.py): how they
// start, which the model's cut keeps, and the comment lines alone of a search without a match and of a read without a line.
const wholeLogAnswersFile = "../ai-service/tests/fixtures/whole_log_answers.json"

func TestLogReadWhole_AnswersFixture(t *testing.T) {
	wholeOn(t)
	was := wholeLogNow
	wholeLogNow = func() time.Time { return logDay.Add(3 * time.Hour) }
	t.Cleanup(func() { wholeLogNow = was })
	lines := background(4000, logDay, time.Second, serviceLine)
	lines[1500].text = decisive
	onePod(lines).serve(t)
	got := map[string]string{}
	for name, a := range map[string]args{
		"lines":          {},
		"summary":        {"summary": true},
		"search":         {"grep": "refused"},
		"search no line": {"grep": "no-such-text"},
		"window no line": {"since_time": "2026-11-30T08:00:00Z"},
	} {
		a["pod_name"], a["namespace"], a["container"] = "web-1", "shop", "app"
		got[name] = callLogs(t, a)
	}
	lines[7].text = "INFO connect password=hunter2secret"
	onePod(lines).serve(t)
	got["search no line, one hidden"] = callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "grep": "no-such-text"})
	if os.Getenv("UPDATE_WHOLE_LOG_ANSWERS") == "1" {
		raw, _ := json.MarshalIndent(got, "", "  ")
		if err := os.WriteFile(wholeLogAnswersFile, append(raw, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	raw, err := os.ReadFile(wholeLogAnswersFile)
	if err != nil {
		t.Fatal(err)
	}
	var want map[string]string
	if err := json.Unmarshal(raw, &want); err != nil {
		t.Fatal(err)
	}
	for name, answer := range got {
		if want[name] != answer {
			t.Fatalf("%s: the answer is not the one in %s (UPDATE_WHOLE_LOG_ANSWERS=1 writes it):\n%s", name, wholeLogAnswersFile, answer)
		}
	}
}
