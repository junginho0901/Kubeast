// Stack lines of the whole-log read (pod_log_whole.go): a line that starts with a space or a tab, after a line of the same
// container that does not, continues that line — a stack trace's frames, a multi-line message — as Datadog's Agent folds
// a line without a time in front into the log before it (auto multi-line detection, on by default from Agent 7.82;
// kubectl puts a time in front of every line, so here the text's own start tells). It is a line read, kept among the
// newest lines and those around the earliest error, but it gets no shape of its own: the shape of the line it continues
// counts how many stack lines one of its lines had at most and holds the last of the first such stack, which its shape
// line ends with, past wholeLogStackMax as "200+". So the frames of one trace do not take the places of the rare shapes.
// After a line that itself starts with a space and writes no level a line is taken as a line of its own. A line that
// writes its own level is a line of its own whatever it starts with, and the line the stack lines after it continue (a
// level padded to its width starts " INFO").

package main

import (
	"bytes"
	"fmt"
	"strings"
)

const (
	// wholeLogStackMax stack lines in a row are counted; past it a stack says "200+" and its lines still go to it.
	wholeLogStackMax = 200
	// wholeLogStackChars of a stack's last line are shown.
	wholeLogStackChars = 200
)

// stackHead is the line a container's stack lines go to, and how many it has had.
type stackHead struct {
	shape *wholeLogShape // nil for a line whose shape is not held (the run before's, pod_log_before.go)
	level int
	lines int
	first bool // the first line of its shape to have stack lines: their last one is held
}

// stackFolds: text, of the shape shape, is a stack line of a head of the level level. A line that writes its own level is
// a record of its own whatever it starts with: a level padded to its width (log4j's %5p, logback's %5level) starts
// " INFO" or " WARN". An error under a line that is none is an error of its own.
func stackFolds(level int, text []byte, shape string) bool {
	if !stackLine(text) || reOwnLevel.MatchString(shape) {
		return false
	}
	return level != levelOther || levelOf(shape) != levelError
}

// stackHeads: text, of the shape shape, is a line the next stack lines go to — not blank, and not starting with a space or
// a tab unless it writes its own level, as one padded to its width does (" WARN"): it is a record of its own already.
func stackHeads(text []byte, shape string) bool {
	if len(bytes.TrimSpace(text)) == 0 {
		return false
	}
	return text[0] != ' ' && text[0] != '\t' || reOwnLevel.MatchString(shape)
}

// fold counts text, a stack line held as out, as one of h's.
func (h *stackHead) fold(text []byte, out logLineOut) {
	h.lines++
	s := h.shape
	if s == nil {
		return
	}
	if h.lines == 1 {
		s.stacks++
		h.first = s.stacks == 1
	}
	s.stackMax = max(s.stackMax, min(h.lines, wholeLogStackMax+1)) // past wholeLogStackMax it says "200+"
	if h.first && !moreLine(text) {
		s.stackLast = out
	}
}

// stackLine: text starts with a space or a tab and holds more than that.
func stackLine(text []byte) bool {
	if len(text) == 0 || text[0] != ' ' && text[0] != '\t' {
		return false
	}
	return len(bytes.TrimSpace(text)) > 0
}

// moreLine: a stack line that only says how many frames were left out ("... 12 more", as the JVM writes).
func moreLine(text []byte) bool {
	t := bytes.TrimSpace(text)
	if len(t) < 10 || !bytes.HasPrefix(t, []byte("... ")) || !bytes.HasSuffix(t, []byte(" more")) {
		return false
	}
	for _, c := range t[4 : len(t)-5] {
		if !isDigitByte(c) {
			return false
		}
	}
	return true
}

// folded: text is a stack line of the line its container's head is, counted there; false when it is a line of its own
// (stackFolds, shape being its shape).
func (r *wholeLogRead) folded(container string, text []byte, shape string, out logLineOut) bool {
	h := r.heads[container]
	if h == nil || !stackFolds(h.level, text, shape) {
		return false
	}
	h.fold(text, out)
	r.stacked++
	return true
}

// everyLine is the title and the line count of the shapes of every line read: the stack lines are in no shape's count,
// so they are said apart.
func (r *wholeLogRead) everyLine(read int) (string, int) {
	if r.stacked == 0 {
		return "Every line", read
	}
	return fmt.Sprintf("Every line but %d stack lines, counted with the line they follow", r.stacked), read - r.stacked
}

// headed makes a line of its own, of the shape s (shape as written), the head its container's next stack lines go to; a
// line that starts with a space and writes no level, a blank line or one without a shape is no head.
func (r *wholeLogRead) headed(container string, text []byte, shape string, s *wholeLogShape) {
	if s == nil || !stackHeads(text, shape) {
		delete(r.heads, container)
		return
	}
	if r.heads == nil {
		r.heads = map[string]*stackHead{}
	}
	if h := r.heads[container]; h != nil {
		*h = stackHead{shape: s, level: s.level}
		return
	}
	r.heads[container] = &stackHead{shape: s, level: s.level}
}

// stackCount is how many stack lines one of a shape's lines had at most, "" for a shape without any.
func stackCount(s *wholeLogShape) string {
	if s.stacks == 0 {
		return ""
	}
	most := fmt.Sprint(s.stackMax)
	if s.stackMax > wholeLogStackMax {
		most = fmt.Sprintf("%d+", wholeLogStackMax)
	}
	if s.stacks > 1 {
		return fmt.Sprintf(" | stacks of up to %s lines follow %d of its lines", most, s.stacks)
	}
	return fmt.Sprintf(" | a stack of %s lines follows it", most)
}

// stackText ends a shape's line: how many stack lines one of its lines had at most, and the last of its first stack.
func (r *wholeLogRead) stackText(s *wholeLogShape) string {
	text := stackCount(s)
	if text == "" || s.stackLast.text == "" {
		return text
	}
	s.stackLast.mask(r.creds)
	last := s.stackLast
	last.text = strings.TrimLeft(last.text, " \t")
	if s.stacks > 1 {
		return text + ", the first one's last line: " + shown(last, wholeLogStackChars)
	}
	return text + ", its last line: " + shown(last, wholeLogStackChars)
}
