// The run before of a container that restarted, with the whole-log read of its run now (pod_log_whole.go): HolmesGPT reads
// both runs of a container and k8sgpt the run before of one with restarts, since a container that restarted mostly says
// why at the end of the run before. When the runs read say the container read ran before, a read of its run now — not of
// a time range, a search, around_line or head_lines, nor of every container — reads the run before's last
// wholeLogBeforeLines lines once more (kubectl logs --previous --tail, wholeLogBeforeWait at most), also when the run now
// holds no line yet. The answer gives them after its head, within wholeLogBeforeChars: the run before's last
// wholeLogBeforeLast lines first — their room is kept before anything else, and the newest always shows —, then in what is
// left its error and warning shapes in the order they first came; the first line says how many of each it shows. A line's
// stack lines go to it as in the run now (pod_log_stack.go), so a last line is a line with its stack, not a frame. Each
// line is masked whole before it is cut, and one with personal data is shown whole only up to wholeLogBeforePersonal
// characters. A read that ended before the run's end (its time, or kubectl's failure) says how much came, and gives the
// shapes of what came but no last lines, which would not be the run's; previous=true reads it whole.

package main

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

const (
	wholeLogBeforeLines  = 300
	wholeLogBeforeShapes = 3
	wholeLogBeforeLast   = 2
	wholeLogBeforeChars  = 800
	// wholeLogBeforeLineChars of each of its lines are shown, wholeLogBeforeStackChars of a stack's last line, and a line
	// with personal data, which is never cut, whole up to wholeLogBeforePersonal characters.
	wholeLogBeforeLineChars  = 160
	wholeLogBeforeStackChars = 100
	wholeLogBeforePersonal   = 320
	// wholeLogBeforeShapesHeld shapes of error and warning lines are counted at most.
	wholeLogBeforeShapesHeld = 50
)

// wholeLogBeforeWait is how long the run before is read; tests shorten it.
var wholeLogBeforeWait = 5 * time.Second

// beforeRecord is a line of the run before with the stack lines after it.
type beforeRecord struct {
	line  logLineOut
	stack int
	last  logLineOut // the last of them, a "... N more" line aside
}

// beforeRun is what was read of the run before.
type beforeRun struct {
	lines     int // with a time
	unstamped int
	note      string // the first line without a time, masked: the kubelet's words in place of a log
	stacked   int
	shapes    map[string]*wholeLogShape
	order     []*wholeLogShape
	records   []beforeRecord // the last wholeLogBeforeLast, the newest last
	head      *stackHead     // the line the next stack lines go to, nil after one that is none
	cut       string         // why the read ended before the run's end
	failed    string         // why nothing was read
	keys      logKeys        // the private key blocks open in the run before (masked_reads.go)
}

// runNowWhole: the call reads the run now of one container and asks for no part of it.
func (a wholeLogAsk) runNowWhole() bool {
	return !a.previous && !a.allContainers && !a.windowed() && len(a.needles) == 0 && a.aroundLine == 0 && a.head == 0
}

// wantsBefore: the read is of the run now of one container that ran before, and asks for no part of it.
func (r *wholeLogRead) wantsBefore() bool {
	if !r.ask.runNowWhole() || r.readContainer == "" {
		return false
	}
	runs := r.runsOf("")
	return len(runs) > 1 && !runs[1].started.IsZero()
}

// readBefore reads the last lines of the run before.
func (r *wholeLogRead) readBefore(ctx context.Context) {
	b := &beforeRun{shapes: map[string]*wholeLogShape{}, keys: logKeys{}}
	r.before = b
	args := []string{"logs", r.ask.pod, "-n", r.ask.namespace, "-c", r.readContainer, "--previous", "--tail", fmt.Sprint(wholeLogBeforeLines), "--timestamps"}
	readCtx, cancel := context.WithTimeout(ctx, wholeLogBeforeWait)
	defer cancel()
	_, err := runKubectlLines(readCtx, args, func(line []byte, size int) bool {
		b.take(r, line)
		return true
	})
	if err == nil {
		return
	}
	masked, _ := redact.Text(strings.TrimPrefix(err.Error(), "kubectl failed: "), r.creds)
	why := cutRunes(strings.TrimSpace(masked), 200)
	if b.lines == 0 && b.unstamped == 0 {
		b.failed = why
		return
	}
	b.cut = "kubectl's failure: " + why
	if readCtx.Err() != nil && ctx.Err() == nil {
		b.cut = "the read's " + shortSpan(wholeLogBeforeWait) + " ran out"
	}
}

// take is one line of the run before as kubectl printed it.
func (b *beforeRun) take(r *wholeLogRead, line []byte) {
	_, at, raw, stamped := splitLogLine(line, false)
	if !stamped {
		b.unstamped++
		if b.note == "" {
			masked, _ := redact.Text(string(raw), r.creds)
			b.note = cutRunes(strings.TrimSpace(masked), 200)
		}
		return
	}
	b.lines++
	if b.keys == nil {
		b.keys = logKeys{}
	}
	raw, began := b.keys.line("", raw)
	if began {
		r.exitMasks = append(r.exitMasks, redact.Stats{Count: 1, Kinds: map[string]int{"private_key": 1}})
	}
	text := string(raw)
	shape := podLineShape(text[:min(len(text), wholeLogShapeBytes)], true)
	out := r.lineOut(b.lines, at, "", text, false) // a long line is masked whole before it is cut
	if h := b.head; h != nil && stackFolds(h.level, raw, shape) {
		h.fold(raw, out)
		b.stacked++
		rec := &b.records[len(b.records)-1]
		rec.stack++
		if !moreLine(raw) {
			rec.last = out
		}
		return
	}
	if len(b.records) == wholeLogBeforeLast {
		copy(b.records, b.records[1:])
		b.records = b.records[:len(b.records)-1]
	}
	b.records = append(b.records, beforeRecord{line: out})
	level := levelOf(shape)
	var s *wholeLogShape
	if level != levelOther {
		if s = b.shapes[shape]; s == nil && len(b.shapes) < wholeLogBeforeShapesHeld {
			s = &wholeLogShape{level: level, first: at, example: r.lineOut(b.lines, at, "", text, true)}
			b.shapes[shape] = s
			b.order = append(b.order, s)
		}
		if s != nil {
			s.count++
			s.last, s.lastN = at, b.lines
		}
	}
	b.head = nil
	if stackHeads(raw, shape) {
		b.head = &stackHead{shape: s, level: level}
	}
}

// beforeClock is a time of the run before: as the run now's times are written when it is on their day, else whole.
func (r *wholeLogRead) beforeClock(at time.Time) string {
	if r.oneDay() && at.Format("2006-01-02") == r.first.Format("2006-01-02") {
		return r.clock(at)
	}
	return at.UTC().Format(time.RFC3339)
}

// beforeLine is a line of the run before as the answer shows it, masked first.
func (r *wholeLogRead) beforeLine(l *logLineOut, limit int) string {
	l.mask(r.creds)
	return shownUpTo(*l, limit, wholeLogBeforePersonal)
}

// recordText is one of the run before's last lines: its time, its text and its stack.
func (r *wholeLogRead) recordText(rec *beforeRecord) string {
	text := "# " + r.beforeClock(rec.line.at) + " " + r.beforeLine(&rec.line, wholeLogBeforeLineChars)
	if rec.stack == 0 {
		return text
	}
	text += fmt.Sprintf(" | a stack of %d lines follows it", rec.stack)
	if rec.last.text == "" {
		return text
	}
	rec.last.mask(r.creds)
	last := rec.last
	last.text = strings.TrimLeft(last.text, " \t")
	return text + ", its last line: " + shownUpTo(last, wholeLogBeforeStackChars, wholeLogBeforePersonal)
}

// beforeShapeText is one error or warning shape of the run before: level, count, first and last time, its first line and
// how many stack lines its lines had.
func (r *wholeLogRead) beforeShapeText(s *wholeLogShape) string {
	line := fmt.Sprintf("# %s ×%d %s", levelLetter(s.level), s.count, r.beforeClock(s.first))
	if s.count > 1 && !s.last.Equal(s.first) {
		line += "→" + r.beforeClock(s.last)
	}
	return line + ": " + r.beforeLine(&s.example, wholeLogBeforeLineChars) + stackCount(s)
}

// beforeTitle says what was read of the run before and how much of it follows: shapes of its shapes, then last of its
// last lines (none after a read that ended before the run's end).
func (b *beforeRun) beforeTitle(shapes, last int) string {
	stacks := ""
	if b.stacked > 0 {
		stacks = ", a line's stack lines counted with it"
	}
	which := fmt.Sprintf("its %d lines", b.lines)
	switch {
	case b.lines == 1 && b.unstamped == 0:
		which = "its 1 line"
	case b.lines+b.unstamped >= wholeLogBeforeLines:
		which = fmt.Sprintf("its last %d lines", b.lines)
	}
	shown := fmt.Sprintf("%d error and warning shapes, the first %d in the order they first came", len(b.order), shapes)
	switch {
	case len(b.order) == 0:
		shown = "no error or warning line"
	case shapes == 0:
		shown = fmt.Sprintf("%d error and warning shapes, not shown here (previous=true lists them)", len(b.order))
	case len(b.order) == 1:
		shown = "1 error or warning shape"
	}
	if b.cut != "" {
		return fmt.Sprintf("# The run before (previous=true) was read in part: the first %d lines of the last %d asked came before %s, so its last lines are not here "+
			"(previous=true reads it whole); in them %s%s.", b.lines, wholeLogBeforeLines, b.cut, shown, stacks)
	}
	lines := fmt.Sprintf("its last %d lines", last)
	if last == 1 {
		lines = "its last line"
	}
	if len(b.order) == 0 {
		return fmt.Sprintf("# The run before (previous=true), %s read again: %s; %s%s.", which, shown, lines, stacks)
	}
	return fmt.Sprintf("# The run before (previous=true), %s read again: %s, then %s%s.", which, shown, lines, stacks)
}

// beforePart is what the answer says of the run before, after the head: within wholeLogBeforeChars of the room left (a
// third of it after a run now with lines), its last lines first, the newest whatever its length, then its shapes.
func (r *wholeLogRead) beforePart(ctx context.Context, t *wholeLogText) {
	b := r.before
	if b == nil {
		return
	}
	switch {
	case b.failed != "":
		t.must("# The run before (previous=true) could not be read: " + b.failed)
		return
	case b.lines == 0 && b.note != "":
		t.must("# The run before (previous=true) holds no line with a time: " + b.note)
		return
	case b.lines == 0:
		t.must("# The run before (previous=true) holds no line.")
		return
	}
	room := min(wholeLogBeforeChars, t.left())
	if r.lines > 0 {
		room = min(wholeLogBeforeChars, t.left()/3)
	}
	var records []string
	if b.cut == "" {
		for i := range b.records {
			records = append(records, r.recordText(&b.records[i]))
		}
	}
	// the first line's room is that of its longer form: with all the shapes it may give, or with none
	used := max(runes(b.beforeTitle(min(len(b.order), wholeLogBeforeShapes), len(records))), runes(b.beforeTitle(0, len(records)))) + 1
	last := 0
	for last < len(records) {
		n := runes(records[len(records)-1-last]) + 1
		if last > 0 && used+n > room {
			break
		}
		used += n
		last++
	}
	var shapes []string
	var held []logLineOut
	for _, s := range b.order[:min(len(b.order), wholeLogBeforeShapes)] {
		line := r.beforeShapeText(s)
		if used+runes(line)+1 > room {
			break
		}
		used += runes(line) + 1
		shapes = append(shapes, line)
		held = append(held, s.example)
	}
	t.must(b.beforeTitle(len(shapes), last))
	for _, line := range shapes {
		t.must(line)
	}
	for i := len(records) - last; i < len(records); i++ {
		t.must(records[i])
		held = append(held, b.records[i].line, b.records[i].last)
	}
	written(ctx, held...)
}
