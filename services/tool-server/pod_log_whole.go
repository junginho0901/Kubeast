// k8s_get_pod_logs with AI_LOG_READ_WHOLE (chart ai.logReadWhole, off by default): the whole log of a container is read
// line by line as kubectl prints it, with times, and only what the answer needs is held — the line shapes with their
// counts and times, the matches of a search at both ends, the first or the newest lines — so a log of any length takes
// about the same memory. The read stops at a budget of bytes, lines and time; then the newest lines are read again and
// the answer says which part of the log was not read. Every answer starts with what was read. Off, or for a read with
// nothing to say of a log's lines (a failure, an empty log, the kubelet's words in place of one), the answer is the
// tail read's (handleGetPodLogs).

package main

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"os/exec"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/pkg/config"
	"github.com/junginho0901/kubeast/services/pkg/redact"
)

// logReadWhole is AI_LOG_READ_WHOLE by the one switch rule (config.SwitchOn), read at each answer.
func logReadWhole() bool { return config.EnvSwitch("AI_LOG_READ_WHOLE") }

// The read's budget. A kubelet keeps a container's log in files of 10 MiB by default and kubectl gives the newest of them
// (pod_log_rotated.go), so a whole log is mostly far below it; one past it is read from its start up to it, and its
// newest lines again.
var (
	wholeLogMaxBytes int64 = 64 << 20
	wholeLogMaxLines       = 1_000_000
	wholeLogWait           = 20 * time.Second
	wholeLogEndWait        = 5 * time.Second
)

const (
	// wholeLogChars is the answer's length when the call does not say what the model reads of a result: 6,000
	// characters by default, less room for the console links in front of it.
	wholeLogChars    = 5600
	wholeLogCharsMin = 1000
	wholeLogCharsMax = 60000
	// wholeLogLineKeep is how much of one line is read; the rest of a longer line is counted.
	wholeLogLineKeep = 64 << 10
	// wholeLogHeldChars is how much of a masked line is held for the answer: one more than it shows of a line with
	// personal data, so it knows a longer one. A line held before it is masked is at most wholeLogRawChars long.
	wholeLogHeldChars = wholeLogPersonalChars + 1
	wholeLogRawChars  = 4 << 10
	// wholeLogMinLine is the fewest characters a line takes in the answer, its number and time.
	wholeLogMinLine = 20
	// wholeLogShapeBytes of a line are read for its shape, which keeps logShapeChars.
	wholeLogShapeBytes = 2048
	// wholeLogShapesMax shapes are held; past them, an error's or a warning's shape is held up to wholeLogShapesMore more.
	wholeLogShapesMax  = 5000
	wholeLogShapesMore = 1000
	// wholeLogLineChars of a line are shown, wholeLogPersonalChars of one that holds personal data, which is not cut.
	wholeLogLineChars     = 240
	wholeLogPersonalChars = 1000
	wholeLogMatchesHeld   = 200
	wholeLogTailDefault   = 50
	wholeLogTailMax       = 2000
	// wholeLogHiddenCounted ends the count of lines with a hidden value: masking a line that holds one takes about 40µs,
	// which over a long log would spend the read's time (wholeLogWait) and leave its last lines unread.
	wholeLogHiddenCounted = 1000
	// wholeLogEndLines are read again of a log whose read a budget stopped.
	wholeLogEndLines = 200
	// wholeLogEndBase numbers the lines of that second read, whose place in the log is known from its end only.
	wholeLogEndBase = 1 << 40
	// wholeLogRare: a shape of at most this many lines is a rare one, listed in the log's order and shown up to
	// wholeLogRareChars, its start and its end where it is longer (wholeLogRareHead of the start); wholeLogEndChars of
	// the end of a long line are held for that.
	wholeLogRare      = 3
	wholeLogRareChars = 600
	wholeLogRareHead  = 200
	wholeLogEndChars  = 400
	// wholeLogValueChars of a shape's first and last line, both masked whole first, are read for the numbers they
	// differ in, of which wholeLogValuesMax are said.
	wholeLogValueChars = 512
	wholeLogValuesMax  = 3
	// around_line reads wholeLogAroundDefault lines before and after the line it names, at most wholeLogAroundMax.
	wholeLogAroundDefault = 10
	wholeLogAroundMax     = 100
	// wholeLogNearError lines before and after the earliest error line are held for the answer.
	wholeLogNearError = 2
	// wholeLogBunched: lines read within this span are stamped too close together for their times to order them.
	wholeLogBunched = 10 * time.Second
)

// wholeLogAsk is what a call asks of a log.
type wholeLogAsk struct {
	pod, namespace, container string
	previous, allContainers   bool
	since                     string
	sinceTime, untilTime      time.Time
	sinceLeftOut              bool // since was given beside since_time, which was read
	grep                      string
	needles                   []string
	head, tail                int
	aroundLine, around        int // around_line: the line whose neighbours are read, and how many on each side
	summary                   bool
	chars                     int
	now                       time.Time
}

func wholeLogAskOf(args map[string]interface{}, now time.Time) wholeLogAsk {
	a := wholeLogAsk{
		pod:           argString(args, "pod_name", ""),
		namespace:     argString(args, "namespace", "default"),
		container:     argString(args, "container", ""),
		previous:      argBool(args, "previous"),
		allContainers: argBool(args, "all_containers"),
		since:         argString(args, "since", ""),
		grep:          strings.TrimSpace(argString(args, "grep", "")),
		summary:       argBool(args, "summary"),
		now:           now,
	}
	if v := argString(args, "since_time", ""); v != "" {
		if t, err := parseFromTime(v, now); err == nil {
			a.sinceTime = t.UTC()
			a.sinceLeftOut = a.since != ""
			a.since = ""
		}
	}
	if v := argString(args, "until_time", ""); v != "" {
		if t, err := time.Parse(time.RFC3339, v); err == nil {
			a.untilTime = t.UTC()
		}
	}
	for _, part := range strings.Split(a.grep, "|") {
		if part = strings.ToLower(strings.TrimSpace(part)); part != "" {
			a.needles = append(a.needles, part)
		}
	}
	a.head = min(max(argInt(args, "head_lines", 0), 0), wholeLogTailMax)
	if a.aroundLine = max(argInt(args, "around_line", 0), 0); a.aroundLine > 0 {
		a.around = min(max(argInt(args, "around", wholeLogAroundDefault), 0), wholeLogAroundMax)
	}
	a.tail = argInt(args, "tail_lines", wholeLogTailDefault)
	if a.tail <= 0 {
		a.tail = wholeLogTailDefault
	}
	a.tail = min(a.tail, wholeLogTailMax)
	a.chars = wholeLogChars
	if limit := argInt(args, "result_chars", 0); limit > 0 {
		a.chars = min(max(limit-max(300, limit/16), wholeLogCharsMin), wholeLogCharsMax)
	}
	return a
}

// windowed: the call read a part of the log by time.
func (a wholeLogAsk) windowed() bool {
	return a.since != "" || !a.sinceTime.IsZero() || !a.untilTime.IsZero()
}

// kubectlArgs is the read with times, from the window's start; until_time is the reader's.
func (a wholeLogAsk) kubectlArgs(tail int) []string {
	args := []string{"logs", a.pod, "-n", a.namespace}
	if a.allContainers {
		args = append(args, "--all-containers=true", "--prefix", "--ignore-errors")
	} else if a.container != "" {
		args = append(args, "-c", a.container)
	}
	if a.previous {
		args = append(args, "--previous")
	}
	switch {
	case !a.sinceTime.IsZero():
		args = append(args, "--since-time="+a.sinceTime.Format(time.RFC3339))
	case a.since != "":
		args = append(args, "--since="+a.since)
	}
	if tail > 0 {
		args = append(args, "--tail", fmt.Sprintf("%d", tail))
	}
	return append(args, "--timestamps")
}

// logLineOut is one line held for the answer.
type logLineOut struct {
	n         int // its place among the lines read, from 1; past wholeLogEndBase, of the newest lines read again
	at        time.Time
	container string
	text      string // as written, or with masked its credentials masked and at most wholeLogHeldChars
	end       string // of a masked line longer than that, its last wholeLogEndChars
	masked    bool
	masks     *redact.Stats
}

// logRing holds the last lines put in it.
type logRing struct {
	items []logLineOut
	next  int
	full  bool
}

func newLogRing(n int) *logRing { return &logRing{items: make([]logLineOut, 0, n)} }

func (r *logRing) push(l logLineOut) {
	if cap(r.items) == 0 {
		return
	}
	if len(r.items) < cap(r.items) {
		r.items = append(r.items, l)
		return
	}
	r.items[r.next] = l
	r.next = (r.next + 1) % len(r.items)
	r.full = true
}

// inOrder is what the ring holds, oldest first.
func (r *logRing) inOrder() []logLineOut {
	if !r.full {
		return r.items
	}
	return append(slices.Clone(r.items[r.next:]), r.items[:r.next]...)
}

// wholeLogShape is the lines of one shape.
type wholeLogShape struct {
	container   string
	level       int
	count       int
	first, last time.Time
	example     logLineOut // its first line
	lastN       int        // its last line's place
	lastLine    logLineOut // its last line, masked as a held line is before any of it is cut (shapeValues)
	stacks      int        // its lines followed by stack lines (pod_log_stack.go)
	stackMax    int        // the most stack lines one of them had
	stackLast   logLineOut // the last stack line of the first of them

	values *slotValues // how many values its <_> took, of an error or a warning shape (pod_log_values.go)

	spread *lineSpread // its lines by their place, of one of the first error shapes (pod_log_spread.go)
}

// lineSpread counts lines by their place in the log, in 64 parts of equal width that double as the log grows.
type lineSpread struct {
	parts [64]int
	width int
	total int
}

func (s *lineSpread) add(n int) {
	if s.width == 0 {
		s.width = 1
	}
	for n > len(s.parts)*s.width {
		for i := 0; i < len(s.parts)/2; i++ {
			s.parts[i] = s.parts[2*i] + s.parts[2*i+1]
		}
		clear(s.parts[len(s.parts)/2:])
		s.width *= 2
	}
	s.parts[(n-1)/s.width]++
	s.total++
}

// tenths is the count in each tenth of lines 1 to lines, each part counted in the tenth that holds its middle.
func (s *lineSpread) tenths(lines int) [10]int {
	var out [10]int
	if lines <= 0 || s.width == 0 {
		return out
	}
	for i, n := range s.parts {
		if n > 0 {
			middle := i*s.width + (s.width+1)/2
			out[min(max((middle-1)*10/lines, 0), 9)] += n
		}
	}
	return out
}

// wholeLogRead is a read of a log and what it holds for the answer.
type wholeLogRead struct {
	ask   wholeLogAsk
	creds redact.Options

	lines        int
	bytes        int64
	first, last  time.Time
	lastOf       map[string]time.Time // the newest line read of each container
	stopped      string               // the budget that stopped the read, "" when it read to the end
	untilReached bool
	afterUntil   int
	unstamped    int
	notes        []string
	failed       string // kubectl's failure after lines were read
	said         string // kubectl's own line of the container it picked
	defaulted    string
	endLines     int // the newest lines read again after a stop
	endFrom      time.Time
	endFailed    string

	shapes     map[string]*wholeLogShape
	order      []*wholeLogShape
	ungrouped  int
	errLines   int
	errAt      map[int64]int // error lines per minute
	errSpread  lineSpread    // error lines by their place
	warnSpread lineSpread    // warning lines by their place
	recent     *logRing      // the last lines before the one being read
	nearError  []logLineOut  // the earliest error line with the lines around it
	errorAt    int           // that line's place, 0 before one
	afterErr   int           // lines after it still to hold
	near       []logLineOut  // the lines around around_line

	heads   map[string]*stackHead // each container's line its stack lines go to (pod_log_stack.go)
	stacked int                   // the lines read as stack lines

	matches       int
	hidden        int // lines with a value Kubeast hides, up to wholeLogHiddenCounted, counted while a search has no match
	matchFirst    logLineOut
	matchLast     logLineOut
	firstMatches  []logLineOut
	lastMatches   *logRing
	matchShapes   map[string]*wholeLogShape
	matchOrder    []*wholeLogShape
	head          []logLineOut
	tail          *logRing
	runs          map[string][]containerRun
	runsFailed    string
	readContainer string
	exitMasks     []redact.Stats // what was masked in the termination messages said (pod_log_exit.go)
	valueShapes   int            // shapes whose values are counted (pod_log_values.go)
	lineValues    []string       // the first values of the line being read, from its shape's pass
	keepValue     func(string)   // puts a value in lineValues
	spreadShapes  int            // shapes whose lines are counted by their place (pod_log_spread.go)
	before        *beforeRun     // the run before's end, read with the run now (pod_log_before.go)
	keys, endKeys logKeys        // the private key blocks open in the read and in the read of the end (masked_reads.go)
}

func newWholeLogRead(ask wholeLogAsk) *wholeLogRead {
	creds := redactOpts
	creds.PII = false // numbered over the whole answer, after this
	// no more lines are held than the answer can show, at least wholeLogMinLine characters each
	fit := ask.chars/wholeLogMinLine + 1
	ask.head = min(ask.head, fit)
	tail := 0
	if ask.head == 0 && !ask.summary && len(ask.needles) == 0 && ask.aroundLine == 0 {
		tail = min(max(ask.tail, 1), fit)
	}
	r := &wholeLogRead{
		ask: ask, creds: creds, lastOf: map[string]time.Time{}, shapes: map[string]*wholeLogShape{}, errAt: map[int64]int{},
		lastMatches: newLogRing(min(wholeLogMatchesHeld, fit)), matchShapes: map[string]*wholeLogShape{}, tail: newLogRing(tail),
		recent: newLogRing(wholeLogNearError), lineValues: make([]string, 0, wholeLogSlots),
		keys: logKeys{}, endKeys: logKeys{},
	}
	r.keepValue = func(v string) {
		if len(r.lineValues) < wholeLogSlots {
			r.lineValues = append(r.lineValues, v)
		}
	}
	return r
}

// lineOut is a line held for the answer. Its credentials are masked over the whole line before any of it is cut: at
// once for one past wholeLogRawChars, and for a shorter one, which is held as it is, only if the answer shows it
// (masking every line of a log would take most of the read's time).
func (r *wholeLogRead) lineOut(n int, at time.Time, container, text string, now bool) logLineOut {
	l := logLineOut{n: n, at: at, container: container, text: text}
	if now || len(text) > wholeLogRawChars {
		l.mask(r.creds)
	}
	return l
}

// mask masks the line's credentials, once, and holds the start of it.
func (l *logLineOut) mask(creds redact.Options) {
	if l.masked {
		return
	}
	masked, stats := redact.Text(l.text, creds)
	l.text, l.masked = cutRunes(masked, wholeLogHeldChars), true
	if len(l.text) < len(masked) { // held apart from the whole line, which is let go
		l.text, l.end = strings.Clone(l.text), strings.Clone(lastRunes(masked, wholeLogEndChars))
	}
	if stats.Count > 0 {
		l.masks = &stats
	}
}

// cutRunes is s cut to at most n characters, at a character's start.
func cutRunes(s string, n int) string {
	if len(s) <= n {
		return s
	}
	i := 0
	for count := 0; i < len(s) && count < n; count++ {
		_, size := utf8.DecodeRuneInString(s[i:])
		i += size
	}
	return s[:i]
}

// lastRunes is the last n characters of s.
func lastRunes(s string, n int) string {
	i := len(s)
	for count := 0; i > 0 && count < n; count++ {
		_, size := utf8.DecodeLastRuneInString(s[:i])
		i -= size
	}
	return s[i:]
}

// splitLogLine reads a line kubectl printed with --timestamps (and --prefix): the container, the time and the text.
func splitLogLine(line []byte, prefixed bool) (container string, at time.Time, text []byte, ok bool) {
	if prefixed && bytes.HasPrefix(line, []byte("[pod/")) {
		if end := bytes.Index(line, []byte("] ")); end > 0 {
			ref := line[len("[pod/"):end]
			if slash := bytes.LastIndexByte(ref, '/'); slash >= 0 {
				container = string(ref[slash+1:])
			}
			line = line[end+2:]
		}
	}
	sp := bytes.IndexByte(line, ' ')
	stamp := line
	if sp >= 0 {
		stamp, text = line[:sp], line[sp+1:]
	}
	if len(stamp) < 20 || stamp[4] != '-' || stamp[10] != 'T' {
		return container, time.Time{}, line, false
	}
	t, err := time.Parse(time.RFC3339Nano, string(stamp))
	if err != nil {
		return container, time.Time{}, line, false
	}
	return container, t.UTC(), text, true
}

func (r *wholeLogRead) wanted(text string) bool {
	if len(r.ask.needles) == 0 {
		return false
	}
	lower := strings.ToLower(text)
	for _, needle := range r.ask.needles {
		if strings.Contains(lower, needle) {
			return true
		}
	}
	return false
}

// take is one line kubectl printed; false stops the read.
func (r *wholeLogRead) take(line []byte, size int, start time.Time, fromEnd bool) bool {
	container, at, raw, stamped := splitLogLine(line, r.ask.allContainers)
	if !stamped {
		r.unstamped++
		if len(r.notes) < 3 {
			masked, _ := redact.Text(string(raw), r.creds)
			note := cutRunes(strings.TrimSpace(masked), 200)
			if container != "" {
				note = container + ": " + note
			}
			r.notes = append(r.notes, note)
		}
		return true
	}
	if !r.ask.untilTime.IsZero() && at.After(r.ask.untilTime) {
		if !r.ask.allContainers && !fromEnd {
			r.untilReached = true
			return false
		}
		r.afterUntil++
		return true
	}
	if fromEnd {
		if !at.After(r.lastOf[container]) {
			return true // read in the first part
		}
		r.endLines++
		if r.endFrom.IsZero() {
			r.endFrom = at
		}
	} else {
		switch {
		case r.lines >= wholeLogMaxLines:
			r.stopped = fmt.Sprintf("%d lines", wholeLogMaxLines)
		case r.bytes+int64(size) > wholeLogMaxBytes:
			r.stopped = sizeText(wholeLogMaxBytes)
		case r.lines > 0 && r.lines%256 == 0 && time.Since(start) > wholeLogWait:
			r.stopped = fmt.Sprintf("%s of reading", wholeLogWait)
		}
		if r.stopped != "" {
			return false
		}
		r.lines++
		r.bytes += int64(size)
	}
	n := r.lines
	if fromEnd {
		n = wholeLogEndBase + r.endLines
	}
	if r.first.IsZero() || at.Before(r.first) {
		r.first = at
	}
	if at.After(r.last) {
		r.last = at
	}
	if at.After(r.lastOf[container]) && !fromEnd {
		r.lastOf[container] = at
	}
	keys := r.keys
	if fromEnd {
		keys = r.endKeys
	}
	raw, began := keys.line(container, raw)
	if began {
		r.exitMasks = append(r.exitMasks, redact.Stats{Count: 1, Kinds: map[string]int{"private_key": 1}})
	}
	text := string(raw)
	r.countHidden(text)
	out := r.lineOut(n, at, container, text, false)
	r.lineValues = r.lineValues[:0]
	shape := podLineShapeValues(text[:min(len(text), wholeLogShapeBytes)], true, r.keepValue) // its values for counted
	key := container + "\x00" + shape
	if r.folded(container, raw, shape, out) {
		r.after(n, key, text, out, nil, fromEnd)
		return true
	}
	s := r.shapes[key]
	if s == nil {
		level := levelOf(shape)
		if len(r.shapes) < wholeLogShapesMax || level != levelOther && len(r.shapes) < wholeLogShapesMax+wholeLogShapesMore {
			s = &wholeLogShape{container: container, level: level, first: at, last: at, example: r.lineOut(n, at, container, text, true)}
			r.shapes[key] = s
			r.order = append(r.order, s)
			r.valuesOf(s)
			r.spreadOf(s)
		} else {
			r.ungrouped++
			r.leveled(level, n, at, out, fromEnd)
		}
	}
	if s != nil {
		s.count++
		if at.Before(s.first) {
			s.first = at
		}
		if at.After(s.last) {
			s.last = at
		}
		s.lastN, s.lastLine = n, out
		r.leveled(s.level, n, at, out, fromEnd)
		r.counted(s)
		if s.spread != nil && !fromEnd {
			s.spread.add(n)
		}
	}
	r.headed(container, raw, shape, s)
	r.after(n, key, text, out, s, fromEnd)
	return true
}

// countHidden counts a line of a search that has found nothing yet, where hiddenLinesNote may be said.
func (r *wholeLogRead) countHidden(text string) {
	if len(r.ask.needles) > 0 && r.matches == 0 && r.hidden < wholeLogHiddenCounted {
		if masked, _ := redact.Text(text, r.creds); strings.Contains(masked, "<REDACTED:") {
			r.hidden++
		}
	}
}

// after holds a line read, of the shape s or of none, where the answer may show it.
func (r *wholeLogRead) after(n int, key, text string, out logLineOut, s *wholeLogShape, fromEnd bool) {
	if !fromEnd {
		r.nearby(n, out)
	}
	if r.wanted(text) {
		// a needle counts only where the masked line holds it, so it cannot ask what a value is
		if masked, _ := redact.Text(text, r.creds); r.wanted(masked) {
			r.matched(key, out, s)
		}
	}
	if r.ask.head > 0 && len(r.head) < r.ask.head && !fromEnd {
		out.mask(r.creds)
		r.head = append(r.head, out)
	}
	r.tail.push(out)
}

func (r *wholeLogRead) errorLine(at time.Time) {
	r.errLines++
	r.errAt[at.Unix()/60]++
}

// leveled counts an error or a warning line by its time and place, and holds the earliest error line with the lines
// before it.
func (r *wholeLogRead) leveled(level, n int, at time.Time, out logLineOut, fromEnd bool) {
	switch level {
	case levelError:
		r.errorLine(at)
		if fromEnd {
			return
		}
		r.errSpread.add(n)
		if r.errorAt == 0 {
			r.errorAt, r.afterErr = n, wholeLogNearError+1 // nearby holds it and the lines after it
			for _, l := range r.recent.inOrder() {
				l.mask(r.creds)
				r.nearError = append(r.nearError, l)
			}
		}
	case levelWarn:
		if !fromEnd {
			r.warnSpread.add(n)
		}
	}
}

// nearby holds a line read in order where the answer may show it: after the earliest error, around around_line, and
// as one of the last lines before the next.
func (r *wholeLogRead) nearby(n int, out logLineOut) {
	if r.afterErr > 0 {
		r.afterErr--
		out.mask(r.creds)
		r.nearError = append(r.nearError, out)
	}
	if a := r.ask; a.aroundLine > 0 && n >= a.aroundLine-a.around && n <= a.aroundLine+a.around {
		out.mask(r.creds)
		r.near = append(r.near, out)
	}
	if r.errorAt == 0 {
		r.recent.push(out)
	}
}

func (r *wholeLogRead) matched(key string, out logLineOut, of *wholeLogShape) {
	r.matches++
	if r.matches == 1 {
		r.matchFirst = out
	}
	r.matchLast = out
	r.lastMatches.push(out)
	if len(r.firstMatches) < wholeLogMatchesHeld {
		out.mask(r.creds)
		r.firstMatches = append(r.firstMatches, out)
	}
	m := r.matchShapes[key]
	if m == nil && len(r.matchShapes) < wholeLogShapesMax {
		level := levelOther
		if of != nil {
			level = of.level
		}
		out.mask(r.creds)
		m = &wholeLogShape{container: out.container, level: level, first: out.at, last: out.at, example: out}
		r.matchShapes[key] = m
		r.matchOrder = append(r.matchOrder, m)
	}
	if m != nil {
		m.count++
		if out.at.Before(m.first) {
			m.first = out.at
		}
		if out.at.After(m.last) {
			m.last = out.at
		}
	}
}

// kubectlLinesExec runs kubectl and hands each line it prints on stdout to line with its size in bytes (the first
// wholeLogLineKeep of a longer one), until line says to stop; it gives back what kubectl wrote on stderr. Tests replace it.
var kubectlLinesExec = func(ctx context.Context, argv []string, line func(text []byte, size int) bool) ([]byte, error) {
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	cmd := exec.CommandContext(ctx, "kubectl", argv...)
	errs := newEndBuffer(64 << 10)
	cmd.Stderr = errs
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	stopped := eachLogLine(out, line)
	if stopped {
		stop()
	}
	err = cmd.Wait()
	if stopped {
		return errs.bytes(), nil
	}
	return errs.bytes(), err
}

// eachLogLine reads r a line at a time; true when line stopped it.
func eachLogLine(r io.Reader, line func(text []byte, size int) bool) bool {
	br := bufio.NewReaderSize(r, wholeLogLineKeep)
	var long []byte
	size := 0
	for {
		chunk, err := br.ReadSlice('\n')
		size += len(chunk)
		if err == bufio.ErrBufferFull {
			if room := wholeLogLineKeep - len(long); room > 0 {
				long = append(long, chunk[:min(len(chunk), room)]...)
			}
			continue
		}
		text := chunk
		if long != nil {
			if room := wholeLogLineKeep - len(long); room > 0 {
				long = append(long, chunk[:min(len(chunk), room)]...)
			}
			text = long
		}
		if size > 0 {
			text = bytes.TrimSuffix(bytes.TrimSuffix(text, []byte("\n")), []byte("\r"))
			if !line(text, size) {
				return true
			}
		}
		if err != nil {
			return false
		}
		long, size = nil, 0
	}
}

// runKubectlLines is runKubectl for a read whose lines are taken as they come.
func runKubectlLines(ctx context.Context, args []string, line func(text []byte, size int) bool) (string, error) {
	argv, done, err := kubectlCommand(ctx, args)
	if err != nil {
		return "", err
	}
	defer done()
	release, err := kubectlSlots.Take(ctx)
	if err != nil {
		return "", fmt.Errorf("%d kubectl runs were under way until this call's time ran out: %w", kubectlSlots.Cap(), err)
	}
	defer release()
	stderr, err := kubectlLinesExec(ctx, argv, line)
	if err != nil {
		text := strings.TrimSpace(capOutput(stderr))
		if text == "" {
			text = err.Error()
		}
		return string(stderr), kubectlFailed(text)
	}
	return string(stderr), nil
}

// wholeLogNow is the time a read says it was made at; tests set it.
var wholeLogNow = time.Now

// readWholeLog answers a pod log call by reading the whole log. ok is false where the tail read answers instead: a read
// that failed before a line, or that holds no line of a log and was not narrowed by time.
func readWholeLog(ctx context.Context, args map[string]interface{}, headers http.Header) (answer string, ok bool) {
	r := newWholeLogRead(wholeLogAskOf(args, wholeLogNow().UTC()))
	start := time.Now()
	readCtx, cancel := context.WithTimeout(ctx, wholeLogWait+2*time.Second)
	stderr, err := runKubectlLines(readCtx, r.ask.kubectlArgs(0), func(text []byte, size int) bool {
		return r.take(text, size, start, false)
	})
	cancel()
	if err != nil && ctx.Err() == nil && readCtx.Err() != nil && r.stopped == "" && r.lines > 0 {
		r.stopped, err = fmt.Sprintf("%s of reading", wholeLogWait), nil
	}
	if ctx.Err() != nil {
		return "", false
	}
	if m := reDefaulted.FindStringSubmatch(stderr); m != nil && m[0] != "" {
		r.said, r.defaulted = strings.TrimSpace(m[0]), m[1]
	}
	if err != nil {
		if r.lines == 0 {
			return "", false
		}
		masked, _ := redact.Text(strings.TrimPrefix(err.Error(), "kubectl failed: "), r.creds)
		r.failed = cutRunes(strings.TrimSpace(masked), 300)
	}
	// a run now without a line is answered here only for a container that ran before, with the run before's end
	empty := r.lines == 0 && !r.ask.windowed()
	if empty && (r.unstamped > 0 || !r.ask.runNowWhole()) {
		return "", false
	}
	if r.stopped != "" && r.ask.untilTime.IsZero() {
		r.readEnd(ctx)
	}
	if r.lines > 0 || empty {
		r.readRuns(ctx, headers)
	}
	if r.wantsBefore() {
		r.readBefore(ctx)
	} else if empty {
		return "", false
	}
	answer = r.answer(ctx)
	r.exitMasksWritten(ctx)
	return answer, true
}

// readEnd reads the newest lines of a log whose read a budget stopped.
func (r *wholeLogRead) readEnd(ctx context.Context) {
	endCtx, cancel := context.WithTimeout(ctx, wholeLogEndWait)
	defer cancel()
	r.heads = nil // the newest lines start apart from the line the first read ended on
	if _, err := runKubectlLines(endCtx, r.ask.kubectlArgs(max(wholeLogEndLines, cap(r.tail.items))), func(text []byte, size int) bool {
		return r.take(text, size, time.Now(), true)
	}); err != nil {
		r.endFailed = "the newest lines could not be read"
	}
}

// readRuns reads when the pod's containers started, as the caller.
func (r *wholeLogRead) readRuns(ctx context.Context, headers http.Header) {
	defaults := map[string]string{}
	r.runs, r.runsFailed = containerRuns(ctx, headers, map[string][]string{r.ask.namespace: {r.ask.pod}}, defaults)
	switch {
	case r.ask.container != "":
		r.readContainer = r.ask.container
	case r.defaulted != "":
		r.readContainer = r.defaulted
	// with the annotation kubectl reads that container and says nothing of it
	case !r.ask.allContainers && r.runs[r.ask.namespace+"/"+r.ask.pod+"/"+defaults[r.ask.namespace+"/"+r.ask.pod]] != nil:
		r.readContainer = defaults[r.ask.namespace+"/"+r.ask.pod]
	case !r.ask.allContainers:
		prefix := r.ask.namespace + "/" + r.ask.pod + "/"
		var only []string
		for key := range r.runs {
			if strings.HasPrefix(key, prefix) {
				only = append(only, strings.TrimPrefix(key, prefix))
			}
		}
		if len(only) == 1 {
			r.readContainer = only[0]
		}
	}
}

func (r *wholeLogRead) runsOf(container string) []containerRun {
	if container == "" {
		container = r.readContainer
	}
	return r.runs[r.ask.namespace+"/"+r.ask.pod+"/"+container]
}

func sizeText(n int64) string {
	switch {
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MiB", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.1f KiB", float64(n)/(1<<10))
	}
	return fmt.Sprintf("%d bytes", n)
}
