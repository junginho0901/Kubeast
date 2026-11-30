package main

import (
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

// The first default call of k8s_get_pod_logs on logs of failure shapes (testdata/pod_log_exposure_fixtures.json): does
// what the model reads of it (6,000 characters) hold the decisive line, and the time it first came? Before is the tail
// read the chat sends by default (tail_lines 50, the end kept when it is cut); after is the whole-log read. Two columns
// copy the default reads of other tools as their code does them, by rule only: the newest 100 lines with times
// (HolmesGPT's log tool without a filter) and the first line matching an error pattern among the last 100 (k8sgpt's pod
// analyzer). LOG_EXPOSURE_TABLE=<file> writes the table, LOG_EXPOSURE_SAMPLES=<dir> the answers.

type exposureFixture struct {
	Name       string `json:"name"`
	Lines      int    `json:"lines"`
	StepMS     int    `json:"step_ms"`
	Background string `json:"background"`
	Noise      *struct {
		Text  string `json:"text"`
		Every int    `json:"every"`
	} `json:"noise"`
	Decisive struct {
		Text  string   `json:"text"`
		At    []int    `json:"at"`
		From  int      `json:"from"`
		To    int      `json:"to"`
		Every int      `json:"every"`
		After []string `json:"after"`
	} `json:"decisive"`
}

func fill(text string, n int) string {
	i := 0
	return regexp.MustCompile(`\{n\}`).ReplaceAllStringFunc(text, func(string) string {
		i++
		return fmt.Sprint(n*7 + i*13 + 100)
	})
}

func backgroundLine(kind string, i int, at time.Time) string {
	switch kind {
	case "json":
		return fmt.Sprintf(`{"level":"info","ts":"%s","msg":"request done","path":"/api/v1/orders/%d","status":200,"ms":%d}`, at.Format(time.RFC3339Nano), 100000+i, i%97)
	case "java":
		return fmt.Sprintf("%s  INFO 1 --- [nio-8080-exec-%d] c.s.cart.CartController : GET /cart/%d 200 in %dms", at.Format("2006-01-02T15:04:05.000Z07:00"), i%10, 5000+i, i%61)
	}
	return serviceLine(i)
}

// build is the fixture's log and the first decisive line's index.
func (f exposureFixture) build() (lines []fixLine, first int) {
	step := time.Duration(f.StepMS) * time.Millisecond
	lines = background(f.Lines, logDay, step, func(i int) string { return backgroundLine(f.Background, i, logDay.Add(time.Duration(i)*step)) })
	if f.Noise != nil {
		for i := 0; i < f.Lines; i += f.Noise.Every {
			lines[i].text = fill(f.Noise.Text, i)
		}
	}
	at := f.Decisive.At
	for i := f.Decisive.From; f.Decisive.Every > 0 && i < f.Decisive.To; i += f.Decisive.Every {
		at = append(at, i)
	}
	for _, i := range at {
		lines[i].text = fill(f.Decisive.Text, i)
		for k, after := range f.Decisive.After {
			lines[i+1+k].text = fill(after, i+k)
		}
	}
	return lines, at[0]
}

// stable is the part of the decisive text every line of it holds.
func (f exposureFixture) stable() string {
	text, _, _ := strings.Cut(f.Decisive.Text, "{n}")
	return text
}

func keepEnd(s string, n int) string {
	if len(s) <= n {
		return s
	}
	end := s[len(s)-n:]
	if i := strings.IndexByte(end, '\n'); i >= 0 {
		end = end[i+1:]
	}
	return "... (earlier lines truncated for LLM) ...\n" + end
}

func keepStart(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

var exposureErrorPattern = regexp.MustCompile(`(?i)error|exception|fail|fatal|panic|timeout|refused`)

type exposureRow struct {
	name, position                                   string
	lines                                            int
	before, beforeOnset, holmes, holmesOnset, k8sgpt bool
	after, afterOnset                                bool
	chars                                            int
	mark                                             string
}

func yes(b bool) string {
	if b {
		return "yes"
	}
	return "no"
}

func TestPodLogExposure_TheFirstDefaultCallHoldsTheDecisiveLineAndWhenItBegan(t *testing.T) {
	raw, err := os.ReadFile("testdata/pod_log_exposure_fixtures.json")
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Fixtures []exposureFixture `json:"fixtures"`
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	if len(file.Fixtures) < 6 {
		t.Fatalf("%d fixtures", len(file.Fixtures))
	}
	var rows []exposureRow
	for _, f := range file.Fixtures {
		lines, first := f.build()
		pod := onePod(lines)
		stable := f.stable()
		onset := lines[first].at
		onsetIn := func(answer string, clocks ...string) bool {
			for _, line := range strings.Split(answer, "\n") {
				if strings.Contains(line, stable) {
					for _, c := range clocks {
						if strings.Contains(line, c) {
							return true
						}
					}
				}
			}
			return false
		}
		row := exposureRow{name: f.Name, lines: f.Lines, position: fmt.Sprintf("L%d (%d %%)", first+1, first*100/f.Lines)}

		t.Setenv("AI_LOG_READ_WHOLE", "")
		pod.serve(t)
		before := keepEnd(callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "tail_lines": 50}), 6000)
		row.before = strings.Contains(before, stable)
		row.beforeOnset = onsetIn(before, onset.Format(time.RFC3339Nano))

		newest := lines[max(len(lines)-100, 0):]
		for _, l := range newest {
			if strings.Contains(l.text, stable) {
				row.holmes = true
				row.holmesOnset = row.holmesOnset || l.at.Equal(onset)
			}
		}
		for _, l := range newest {
			if exposureErrorPattern.MatchString(l.text) {
				row.k8sgpt = strings.Contains(l.text, stable)
				break
			}
		}

		wholeOn(t)
		pod.serve(t)
		after := keepStart(callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "result_chars": 6000}), 6000)
		if dir := os.Getenv("LOG_EXPOSURE_SAMPLES"); dir != "" {
			sample := fmt.Sprintf("%s/%02d-before.txt", dir, len(rows)+1)
			_ = os.WriteFile(sample, []byte(before), 0o644)
			_ = os.WriteFile(strings.Replace(sample, "before", "after", 1), []byte(after), 0o644)
		}
		row.chars = utf8.RuneCountInString(after)
		row.after = strings.Contains(after, stable)
		row.afterOnset = onsetIn(after, onset.Format("15:04:05"), onset.Format(time.RFC3339))
		for _, mark := range []string{" start-up ", " still: ", " ended: "} {
			if strings.Contains(logLineWith(after, stable), mark) {
				row.mark = strings.Trim(mark, " :")
				break
			}
		}
		if !row.after || !row.afterOnset || row.chars > 6000 {
			t.Errorf("%s: after the change the first call does not hold the decisive line and its first time (%d characters):\n%s", f.Name, row.chars, after)
		}
		rows = append(rows, row)
	}
	var b strings.Builder
	b.WriteString("| fixture | lines | first decisive line | before: line | before: first time | newest 100 (HolmesGPT rule): line | : first time | first error of last 100 (k8sgpt rule) | after: line | after: first time | after: characters | after: mark |\n")
	b.WriteString("|---|---|---|---|---|---|---|---|---|---|---|---|\n")
	count := func(pick func(exposureRow) bool) int {
		n := 0
		for _, r := range rows {
			if pick(r) {
				n++
			}
		}
		return n
	}
	for _, r := range rows {
		fmt.Fprintf(&b, "| %s | %d | %s | %s | %s | %s | %s | %s | %s | %s | %d | %s |\n", r.name, r.lines, r.position, yes(r.before), yes(r.beforeOnset),
			yes(r.holmes), yes(r.holmesOnset), yes(r.k8sgpt), yes(r.after), yes(r.afterOnset), r.chars, r.mark)
	}
	fmt.Fprintf(&b, "| **total** | | | %d/%d | %d/%d | %d/%d | %d/%d | %d/%d | %d/%d | %d/%d | | |\n", count(func(r exposureRow) bool { return r.before }), len(rows),
		count(func(r exposureRow) bool { return r.beforeOnset }), len(rows), count(func(r exposureRow) bool { return r.holmes }), len(rows),
		count(func(r exposureRow) bool { return r.holmesOnset }), len(rows), count(func(r exposureRow) bool { return r.k8sgpt }), len(rows),
		count(func(r exposureRow) bool { return r.after }), len(rows), count(func(r exposureRow) bool { return r.afterOnset }), len(rows))
	t.Log("\n" + b.String())
	if path := os.Getenv("LOG_EXPOSURE_TABLE"); path != "" {
		if err := os.WriteFile(path, []byte(b.String()), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}
