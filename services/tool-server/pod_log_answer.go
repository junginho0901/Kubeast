// The answer of a whole-log read (pod_log_whole.go), within the characters the model reads of a result: first what was
// read, then what decides the most — the matches of a search, or the line shapes, errors first — and then lines.
// The shapes read as a sequence: errors, then warnings, each in the order they first came, then the rare ones in the
// log's order, each with its first and last line's number and the numbers its first and last line differ in, a rare one's
// line shown to its end; the earliest error comes with the lines around it; a log stamped within seconds says so and
// counts its error and warning lines by their place; around_line gives the lines around one line alone.

package main

import (
	"context"
	"fmt"
	"math"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// wholeLogText is an answer within its length, in characters.
type wholeLogText struct {
	lines      []string
	used, room int
}

func runes(s string) int { return utf8.RuneCountInString(s) }

// must puts line in the answer whatever its length.
func (t *wholeLogText) must(line string) {
	t.lines = append(t.lines, line)
	t.used += runes(line) + 1
}

func (t *wholeLogText) left() int { return t.room - t.used }

func (t *wholeLogText) String() string { return strings.Join(t.lines, "\n") + "\n" }

// wholeLogStill: a shape with a line in this last part of what was read still comes.
const wholeLogStill = logShapeStill

func (r *wholeLogRead) oneDay() bool {
	return !r.first.IsZero() && r.first.Format("2006-01-02") == r.last.Format("2006-01-02")
}

func (r *wholeLogRead) clock(t time.Time) string {
	if r.oneDay() {
		return t.UTC().Format("15:04:05")
	}
	return t.UTC().Format(time.RFC3339)
}

func (r *wholeLogRead) place(n int) string {
	if n > wholeLogEndBase {
		return fmt.Sprintf("end-%d", r.endLines-(n-wholeLogEndBase))
	}
	return fmt.Sprintf("L%d", n)
}

// shown is a held line as the answer shows it: personal data is never cut in two, so a line that holds some is shown
// whole up to wholeLogPersonalChars, as traces_get's table does.
func shown(l logLineOut, limit int) string { return shownUpTo(l, limit, wholeLogPersonalChars) }

// shownUpTo is shown with a line that holds personal data shown whole up to personal characters, and past them only said.
func shownUpTo(l logLineOut, limit, personal int) string {
	text := strings.TrimRight(l.text, " \t")
	if runes(text) <= limit {
		return text
	}
	if redactOpts.PII {
		if _, found := redact.Text(text, redactOpts); found.Count > 0 {
			if runes(text) > personal {
				return fmt.Sprintf("(more than %d characters, personal data)", personal)
			}
			return text
		}
	}
	return cutRunes(text, limit-1) + "…"
}

// shownRare is a rare shape's line: up to wholeLogRareChars whole, and of a longer one its start and its end, where the
// end of a message often says why; a line with personal data is shown as shown shows it.
func shownRare(l logLineOut) string {
	text := strings.TrimRight(l.text, " \t")
	if l.end == "" && runes(text) <= wholeLogRareChars {
		return text
	}
	if redactOpts.PII {
		if _, personal := redact.Text(text+" "+l.end, redactOpts); personal.Count > 0 {
			return shown(l, wholeLogRareChars)
		}
	}
	end := strings.TrimRight(l.end, " \t")
	if end == "" {
		end = lastRunes(text, wholeLogRareChars-wholeLogRareHead-3)
	} else {
		end = lastRunes(end, wholeLogRareChars-wholeLogRareHead-3)
	}
	return cutRunes(text, wholeLogRareHead) + " … " + end
}

// logNumber is a number in a line, for the values a shape's lines differ in.
var logNumber = regexp.MustCompile(`\d+(?:\.\d+)?`)

// logWordEnd is a word or number a cut can split, at the end of the part read.
var logWordEnd = regexp.MustCompile(`[\p{L}\p{N}_.]+$`)

// valuePart is the first n characters of a masked line, without a word or a number the cut split.
func valuePart(text string, n int) string {
	if runes(text) <= n {
		return text
	}
	return logWordEnd.ReplaceAllString(cutRunes(text, n), "")
}

// shapeValues is the numbers the first and the last line of a shape differ in, first→last, wholeLogValuesMax at most:
// each line masked whole as a held line is (creds), then as the answer masks it (personal data too), then each cut to
// wholeLogValueChars without a word or number the cut splits, so a number is never read across a cut. One shape's
// lines hold their numbers in the same order, so the numbers of two cut lines pair up to the fewer of them; two
// uncut lines with different counts say nothing. "" when they have no number to tell apart.
func (r *wholeLogRead) shapeValues(s *wholeLogShape) string {
	if s.count < 2 || s.lastN == 0 || s.lastN == s.example.n {
		return ""
	}
	s.lastLine.mask(r.creds)
	first, _ := redact.Text(s.example.text, redactOpts)
	last, _ := redact.Text(s.lastLine.text, redactOpts)
	cut := runes(first) > wholeLogValueChars || runes(last) > wholeLogValueChars || s.example.end != "" || s.lastLine.end != ""
	a := logNumber.FindAllString(valuePart(first, wholeLogValueChars), -1)
	b := logNumber.FindAllString(valuePart(last, wholeLogValueChars), -1)
	if len(a) != len(b) {
		if !cut {
			return ""
		}
		a, b = a[:min(len(a), len(b))], b[:min(len(a), len(b))]
	}
	var pairs []string
	for i := range a {
		if a[i] != b[i] && len(pairs) < wholeLogValuesMax {
			pairs = append(pairs, a[i]+"→"+b[i])
		}
	}
	return strings.Join(pairs, ", ")
}

// written counts what was masked in the lines the answer shows (the call's audit row says it).
func written(ctx context.Context, lines ...logLineOut) {
	for _, l := range lines {
		if l.masks != nil {
			countReadStats(ctx, *l.masks)
		}
	}
}

func (r *wholeLogRead) lineText(l logLineOut) string {
	line := r.place(l.n) + " " + r.clock(l.at) + " "
	if r.ask.allContainers && l.container != "" {
		line += "[" + l.container + "] "
	}
	return line + shown(l, wholeLogLineChars)
}

func levelLetter(level int) string {
	switch level {
	case levelError:
		return "E"
	case levelWarn:
		return "W"
	}
	return "-"
}

// shapeLine is one shape: level, count, first line, first and last time, the seconds after its container started,
// whether it still comes, and its first line.
func (r *wholeLogRead) shapeLine(s *wholeLogShape) string {
	place := r.place(s.example.n)
	if s.count > 1 && s.lastN != 0 && s.lastN != s.example.n {
		place += "→" + r.place(s.lastN)
	}
	line := fmt.Sprintf("%s ×%d %s %s", levelLetter(s.level), s.count, place, r.clock(s.first))
	if s.count > 1 && !s.last.Equal(s.first) {
		line += "→" + r.clock(s.last)
	}
	still := !s.last.Before(r.last.Add(-wholeLogStill))
	if start := startOf(r.runsOf(s.container), s.first); !start.IsZero() {
		line += fmt.Sprintf(" +%ds", int64(s.first.Sub(start)/time.Second))
		if !still && s.first.Sub(start) <= logAtStartWithin && s.last.Sub(start) <= logAtStartEnded {
			line += " start-up"
		}
	}
	if still {
		line += " still"
	} else {
		line += " ended"
	}
	values := r.shapeValues(s)
	if kinds := valuesText(s); kinds != "" && values != "" {
		values += "; " + kinds
	} else if kinds != "" {
		values = kinds
	}
	if values != "" {
		line += " [" + values + "]"
	}
	line += ": "
	if r.ask.allContainers && s.container != "" {
		line += "[" + s.container + "] "
	}
	if s.count <= wholeLogRare {
		return line + shownRare(s.example) + r.stackText(s)
	}
	return line + shown(s.example, wholeLogLineChars) + r.stackText(s)
}

// ranked is shapes errors first, then warnings, each in the order they first came; then the rare ones (wholeLogRare
// lines at most) in the order they first came; then the rest, the most lines first, then the earliest.
func ranked(shapes []*wholeLogShape) []*wholeLogShape {
	out := slices.Clone(shapes)
	group := func(s *wholeLogShape) int {
		if s.level != levelOther {
			return s.level
		}
		if s.count <= wholeLogRare {
			return levelOther
		}
		return levelOther + 1
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if ga, gb := group(a), group(b); ga != gb {
			return ga < gb
		}
		if group(a) == levelOther+1 && a.count != b.count {
			return a.count > b.count
		}
		if a.example.n != b.example.n {
			return a.example.n < b.example.n
		}
		return a.first.Before(b.first)
	})
	return out
}

func (r *wholeLogRead) which() string {
	if r.ask.previous {
		return "the run before (previous=true)"
	}
	return "the run now"
}

// header says what was read.
func (r *wholeLogRead) header(t *wholeLogText) {
	a := r.ask
	if r.lines == 0 {
		t.must(fmt.Sprintf("# No line was read: the log of %s/%s (%s) holds no line%s.%s", a.namespace, a.pod, r.which(), r.windowText(), r.afterUntilText()))
		if r.before != nil { // of a container that ran before (pod_log_before.go)
			r.runsLine(t)
			if r.said != "" {
				t.must("# kubectl: " + strings.ReplaceAll(r.said, "\n", "; "))
			}
		}
		return
	}
	what := fmt.Sprintf("# Pod log of %s/%s", a.namespace, a.pod)
	switch {
	case a.allContainers:
		what += ", every container one after another"
	case a.container != "":
		what += " container " + a.container
	case r.defaulted != "":
		what += " container " + r.defaulted
	}
	from := "read whole"
	switch {
	case !a.sinceTime.IsZero():
		from = "read from since_time " + a.sinceTime.Format(time.RFC3339) + " (older lines not read)"
	case a.since != "":
		from = "read from since=" + a.since + " (older lines not read)"
	}
	if !a.untilTime.IsZero() {
		from += " to until_time " + a.untilTime.Format(time.RFC3339) + " (later lines not read)"
	}
	read := fmt.Sprintf("%s, %d lines (%s), %s to %s", from, r.lines, sizeText(r.bytes), r.first.Format(time.RFC3339), r.lastRead().Format(time.RFC3339))
	if r.stopped != "" {
		read += fmt.Sprintf("; the read stopped at its budget of %s, so the lines after %s were not read", r.stopped, r.lastRead().Format(time.RFC3339))
		switch {
		case r.endLines > 0:
			read += fmt.Sprintf(" but for the newest %d (%s to %s, numbered end-N back from the last), which are counted below too",
				r.endLines, r.endFrom.Format(time.RFC3339), r.last.Format(time.RFC3339))
		case r.endFailed != "":
			read += "; " + r.endFailed
		}
	}
	day := ""
	if r.oneDay() {
		day = " on " + r.first.Format("2006-01-02")
	}
	t.must(fmt.Sprintf("%s (%s): %s. Read at %s; times are UTC%s.", what, r.which(), read, a.now.Format(time.RFC3339), day))
	if a.sinceLeftOut {
		t.must("# since was left out: since_time was given.")
	}
	if r.afterUntil > 0 {
		t.must(fmt.Sprintf("# %d lines after until_time were not counted.", r.afterUntil))
	}
	r.runsLine(t)
	r.rotatedLine(t)
	if r.said != "" {
		t.must("# kubectl: " + strings.ReplaceAll(r.said, "\n", "; "))
	}
	if r.unstamped > 0 {
		t.must(fmt.Sprintf("# %d lines without a time were not counted (kubectl's or the kubelet's words): %s", r.unstamped, strings.Join(r.notes, " | ")))
	}
	if r.failed != "" {
		t.must("# The read ended with kubectl's failure: " + r.failed)
	}
	if r.ungrouped > 0 {
		t.must(fmt.Sprintf("# %d lines past the %d shapes held were counted but not given a shape.", r.ungrouped, wholeLogShapesMax))
	}
	if line := r.errorsLine(); line != "" {
		t.must(line)
	} else if r.bunched() {
		when := "in the same second, " + r.first.Format(time.RFC3339)
		if span := r.last.Sub(r.first); span > 0 {
			when = "within " + shortSpan(time.Duration(math.Ceil(span.Seconds()))*time.Second) + " from " + r.first.Format(time.RFC3339)
		}
		t.must("# Every line read is stamped " + when + ": their line numbers give their order.")
		for _, spread := range []struct {
			what  string
			lines *lineSpread
		}{{"Error", &r.errSpread}, {"Warning", &r.warnSpread}} {
			if spread.lines.total > 0 {
				t.must(fmt.Sprintf("# %s lines (%d) in each tenth of the lines L1 to L%d: %s", spread.what, spread.lines.total, r.lines,
					tenthsText(spread.lines.tenths(r.lines))))
			}
		}
	}
	if line := r.spreadLine(); line != "" && len(a.needles) == 0 && a.aroundLine == 0 && a.head == 0 {
		t.must(line)
	}
}

// bunched: the lines read are stamped within wholeLogBunched, too close for their times to order them.
func (r *wholeLogRead) bunched() bool {
	return r.lines >= wholeLogMinLine && r.last.Sub(r.first) < wholeLogBunched
}

func tenthsText(parts [10]int) string {
	words := make([]string, len(parts))
	for i, n := range parts {
		words[i] = fmt.Sprint(n)
	}
	return strings.Join(words, " ")
}

// lastRead is the newest line of the first read, before the newest lines read again.
func (r *wholeLogRead) lastRead() time.Time {
	last := time.Time{}
	for _, at := range r.lastOf {
		if at.After(last) {
			last = at
		}
	}
	return last
}

func (r *wholeLogRead) windowText() string {
	var parts []string
	if !r.ask.sinceTime.IsZero() {
		parts = append(parts, "since_time "+r.ask.sinceTime.Format(time.RFC3339))
	}
	if r.ask.since != "" {
		parts = append(parts, "since="+r.ask.since)
	}
	if !r.ask.untilTime.IsZero() {
		parts = append(parts, "until_time "+r.ask.untilTime.Format(time.RFC3339))
	}
	if len(parts) == 0 {
		return ""
	}
	return " within " + strings.Join(parts, " and ")
}

func (r *wholeLogRead) afterUntilText() string {
	if r.untilReached || r.afterUntil > 0 {
		return " Lines after until_time exist."
	}
	return ""
}

// runsLine says when the container read started, and of a restarted one when the run before ended.
func (r *wholeLogRead) runsLine(t *wholeLogText) {
	if r.ask.allContainers {
		return
	}
	runs := r.runsOf("")
	if len(runs) == 0 || runs[0].started.IsZero() {
		return
	}
	name := r.readContainer
	now, before := runs[0], containerRun{}
	if len(runs) > 1 {
		before = runs[1]
	}
	at := func(t time.Time) string { return t.UTC().Format(time.RFC3339) }
	switch {
	case r.ask.previous && !before.started.IsZero():
		t.must(fmt.Sprintf("# Container %s: the run before started %s and ended %s; the run now started %s.", name, at(before.started), at(before.finished), at(now.started)) +
			r.endText(before, "The run before"))
	case before.started.IsZero():
		t.must(fmt.Sprintf("# Container %s started %s.", name, at(now.started)) + r.endText(now, "It"))
	default:
		t.must(fmt.Sprintf("# Container %s started %s; it ran before, and that run ended %s (previous=true reads it).", name, at(now.started), at(before.finished)) +
			r.endText(before, "That run"))
	}
}

// errorsLine counts the lines of error shapes in ten equal parts of what was read, the oldest first.
func (r *wholeLogRead) errorsLine() string {
	if r.errLines == 0 || r.last.Sub(r.first) < 10*time.Second {
		return ""
	}
	var parts [10]int
	from := r.first.Unix() / 60
	minutes := r.last.Unix()/60 - from + 1
	for minute, n := range r.errAt {
		i := int((minute - from) * 10 / minutes)
		parts[min(max(i, 0), 9)] += n
	}
	words := make([]string, len(parts))
	for i, n := range parts {
		words[i] = fmt.Sprint(n)
	}
	return fmt.Sprintf("# Error lines (%d) in each tenth of %s to %s: %s", r.errLines, r.clock(r.first), r.clock(r.last), strings.Join(words, " "))
}

// shapesPart lists shapes within room characters of the answer.
func (r *wholeLogRead) shapesPart(ctx context.Context, t *wholeLogText, shapes []*wholeLogShape, lines int, title string, room int, comment bool) {
	if len(shapes) == 0 {
		return
	}
	limit := min(t.room, t.used+room)
	prefix := ""
	if comment {
		prefix = "# "
	}
	t.must(fmt.Sprintf("# %s — %d shapes of %d lines (numbers, IDs, addresses, hex and quoted values as <_>): errors (E), then warnings (W), "+
		"in the order they first came; then lines seen at most %d times, in order; then by count. Each: level ×count, first→last line number, "+
		"first→last time, +s after its container started, still (a line in the last %s read) or ended, start-up (only in the container's first "+
		"2m), [numbers that differ, first line→last; of an error or a warning, how many different values each <_> took], its first line.",
		title, len(shapes), lines, wholeLogRare, shortSpan(wholeLogStill)))
	shownShapes, linesShown := 0, 0
	for _, s := range ranked(shapes) {
		line := prefix + r.shapeLine(s)
		rare := s.level == levelOther && s.count <= wholeLogRare
		// a rare line that does not fit, or would take the last third of the room the busier shapes after it need, is
		// passed over; any other ends the list
		if rare && t.used+runes(line)+1 > limit-room/3 {
			continue
		}
		if t.used+runes(line)+1 > limit {
			break
		}
		t.must(line)
		written(ctx, s.example, s.stackLast)
		shownShapes++
		linesShown += s.count
	}
	if rest := len(shapes) - shownShapes; rest > 0 {
		t.must(fmt.Sprintf("# … %d more shapes (%d lines) not shown: summary=true lists more, grep finds one.", rest, lines-linesShown))
	}
}

// fromStart is how many of texts, from the first, fit in room; fromEnd how many from the last, not before index floor.
func fromStart(texts []string, room int) int {
	k := 0
	for k < len(texts) && room-runes(texts[k])-1 >= 0 {
		room -= runes(texts[k]) + 1
		k++
	}
	return k
}

func fromEnd(texts []string, room, floor int) int {
	k := 0
	for len(texts)-k-1 >= floor && room-runes(texts[len(texts)-k-1])-1 >= 0 {
		room -= runes(texts[len(texts)-k-1]) + 1
		k++
	}
	return k
}

// texts are lines as the answer would show them, each masked first.
func (r *wholeLogRead) texts(lines []logLineOut) []string {
	out := make([]string, len(lines))
	for i := range lines {
		lines[i].mask(r.creds)
		out[i] = r.lineText(lines[i])
	}
	return out
}

// partTitle is room for a part's title.
const partTitle = 80

// writeLines puts a part's title and lines in the answer.
func (r *wholeLogRead) writeLines(ctx context.Context, t *wholeLogText, title string, lines []logLineOut, texts []string) {
	if len(lines) == 0 {
		return
	}
	t.must(fmt.Sprintf(title, len(lines), r.place(lines[0].n), r.place(lines[len(lines)-1].n)))
	for _, text := range texts {
		t.must(text)
	}
	written(ctx, lines...)
}

// bothEnds shows the first and the last of total lines, half of the room each: first holds the first of them, last
// the last; of total that are all in first, last is left out.
func (r *wholeLogRead) bothEnds(ctx context.Context, t *wholeLogText, first, last []logLineOut, total int, noun string) {
	whole := total <= len(first)
	if whole {
		last = first
	}
	firstTexts, lastTexts := r.texts(first), r.texts(last)
	k := fromStart(firstTexts, t.left()/2-partTitle)
	floor := 0
	if whole {
		floor = k
	}
	j := fromEnd(lastTexts, t.left()-partTitle*3-sumRunes(firstTexts[:k]), floor)
	between := total - k - j
	r.writeLines(ctx, t, "# The first %d "+noun+" (%s to %s):", first[:k], firstTexts[:k])
	if between > 0 && k > 0 && j > 0 {
		t.must(fmt.Sprintf("# … %d %s between them not shown.", between, noun))
	}
	title := "# The last %d " + noun + " (%s to %s):"
	if k == 0 {
		title = "# The newest %d " + noun + " (%s to %s):"
	}
	r.writeLines(ctx, t, title, last[len(last)-j:], lastTexts[len(lastTexts)-j:])
}

func sumRunes(texts []string) int {
	n := 0
	for _, s := range texts {
		n += runes(s) + 1
	}
	return n
}

// answer is what was read, within the call's characters.
func (r *wholeLogRead) answer(ctx context.Context) string {
	t := &wholeLogText{room: r.ask.chars}
	if len(r.ask.needles) > 0 {
		r.grepAnswer(ctx, t)
		return t.String()
	}
	r.header(t)
	r.beforePart(ctx, t)
	if r.lines == 0 {
		return t.String()
	}
	read := r.lines + r.endLines
	switch {
	case r.ask.aroundLine > 0:
		r.aroundPart(ctx, t)
	case r.ask.summary:
		title, lines := r.everyLine(read)
		r.shapesPart(ctx, t, r.order, lines, title, t.left(), false)
	case r.ask.head > 0:
		texts := r.texts(r.head)
		k := fromStart(texts, t.left()-partTitle)
		r.writeLines(ctx, t, "# The first %d lines read (%s to %s):", r.head[:k], texts[:k])
	default:
		tail := r.tail.inOrder()
		tail = tail[max(len(tail)-r.ask.tail, 0):]
		texts := r.texts(tail)
		var near []logLineOut
		if len(r.nearError) > 0 && (len(tail) == 0 || r.errorAt < tail[0].n) {
			near = r.nearError
		}
		nearTexts := r.texts(near)
		need := sumRunes(texts) + partTitle
		if len(near) > 0 {
			need += sumRunes(nearTexts) + partTitle
		}
		title, lines := r.everyLine(read)
		r.shapesPart(ctx, t, r.order, lines, title, t.left()-min(need, t.left()*55/100), false)
		if len(near) > 0 && sumRunes(nearTexts)+partTitle <= t.left()/2 {
			r.writeLines(ctx, t, fmt.Sprintf("# The earliest error line, L%d, with the %%d lines around it (%%s to %%s):", r.errorAt), near, nearTexts)
		}
		j := fromEnd(texts, t.left()-partTitle, 0)
		r.writeLines(ctx, t, fmt.Sprintf("# The newest %%d of the %d lines read (%%s to %%s):", read), tail[len(tail)-j:], texts[len(texts)-j:])
	}
	return t.String()
}

// aroundPart is the lines around around_line, each shown up to wholeLogRareChars as a rare shape's line is.
func (r *wholeLogRead) aroundPart(ctx context.Context, t *wholeLogText) {
	if len(r.near) == 0 {
		t.must(fmt.Sprintf("# L%d is past the %d lines read: around_line takes a line number of this read.", r.ask.aroundLine, r.lines))
		return
	}
	texts := make([]string, len(r.near))
	for i, l := range r.near {
		line := r.place(l.n) + " " + r.clock(l.at) + " "
		if r.ask.allContainers && l.container != "" {
			line += "[" + l.container + "] "
		}
		texts[i] = line + shownRare(l)
	}
	k := fromStart(texts, t.left()-partTitle)
	r.writeLines(ctx, t, fmt.Sprintf("# The %%d lines around L%d (%%s to %%s):", r.ask.aroundLine), r.near[:k], texts[:k])
}

// grepAnswer: the search's count first (an investigation reads a search without a match by that line), what was read,
// then the matches by shape and the first and the last of them.
func (r *wholeLogRead) grepAnswer(ctx context.Context, t *wholeLogText) {
	read := r.lines + r.endLines
	line := fmt.Sprintf("# grep %q: %d of %d lines matched", r.ask.grep, r.matches, read)
	switch {
	case r.matches == 1:
		line += fmt.Sprintf(", at %s %s", r.place(r.matchFirst.n), r.matchFirst.at.Format(time.RFC3339))
	case r.matches > 1:
		line += fmt.Sprintf(", the first at %s %s, the last at %s %s", r.place(r.matchFirst.n), r.matchFirst.at.Format(time.RFC3339),
			r.place(r.matchLast.n), r.matchLast.at.Format(time.RFC3339))
	}
	t.must(line + " (case-insensitive text; a|b matches either).")
	r.header(t) // right under the count, where ai-service looks for what was read
	if note := hiddenSearchNote(r.ask.grep, r.creds); note != "" && r.matches == 0 {
		t.must(strings.TrimPrefix(note, "\n"))
	}
	if note := hiddenLinesNote(r.hidden, r.hidden >= wholeLogHiddenCounted); note != "" && r.matches == 0 {
		t.must(strings.TrimPrefix(note, "\n"))
	}
	if r.lines == 0 {
		return
	}
	if r.matches == 0 {
		var noted []*wholeLogShape
		lines := 0
		for _, s := range r.order {
			if s.level != levelOther {
				noted = append(noted, s)
				lines += s.count
			}
		}
		r.shapesPart(ctx, t, noted, lines, "No line matched. The error and warning lines", t.left(), true)
		return
	}
	if len(r.matchOrder) > 1 && r.matches > 1 {
		r.shapesPart(ctx, t, r.matchOrder, r.matches, "The matches", t.left()*35/100, false)
	}
	r.bothEnds(ctx, t, r.firstMatches, r.lastMatches.inOrder(), r.matches, "matches")
}
