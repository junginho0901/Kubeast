// Stack lines of the whole-log read (pod_log_whole.go): a line that starts with a space or a tab, after a line of the same
// container that does not, continues that line — a stack trace's frames, a multi-line message — as Datadog's Agent folds
// a line without a time in front into the log before it (auto multi-line detection, on by default from Agent 7.82;
// kubectl puts a time in front of every line, so here the text's own start tells). It is a line read, kept among the
// newest lines and those around the earliest error, but it gets no shape of its own: the shape of the line it continues
// counts how many stack lines one of its lines had at most and holds the last of the first such stack, which its shape
// line ends with, past wholeLogStackMax as "200+". So the frames of one trace do not take the places of the rare shapes.
// After a line that itself starts with a space a line is taken as a line of its own, and so is one that writes its own
// level (a level padded to its width starts " INFO").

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
	shape *wholeLogShape
	lines int
	first bool // the first line of its shape to have stack lines: their last one is held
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

// folded: text is a stack line of the line its container's head is, counted there; false when it is a line of its own.
// A line that writes its own level (shape is its shape) is a record of its own whatever it starts with: a level padded
// to its width (log4j's %5p, logback's %5level) starts " INFO" or " WARN".
func (r *wholeLogRead) folded(container string, text []byte, shape string, out logLineOut) bool {
	h := r.heads[container]
	if h == nil || !stackLine(text) || reOwnLevel.MatchString(shape) {
		return false
	}
	if h.shape.level == levelOther && levelOf(shape) == levelError {
		return false // an error under a line that is none is an error of its own
	}
	h.lines++
	s := h.shape
	if h.lines == 1 {
		s.stacks++
		h.first = s.stacks == 1
	}
	s.stackMax = max(s.stackMax, min(h.lines, wholeLogStackMax+1)) // past wholeLogStackMax it says "200+"
	if h.first && !moreLine(text) {
		s.stackLast = out
	}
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

// headed makes a line of its own, of the shape s, the head its container's next stack lines go to; a line that starts
// with a space, a blank line or one without a shape is no head.
func (r *wholeLogRead) headed(container string, text []byte, s *wholeLogShape) {
	if s == nil || len(bytes.TrimSpace(text)) == 0 || text[0] == ' ' || text[0] == '\t' {
		delete(r.heads, container)
		return
	}
	if r.heads == nil {
		r.heads = map[string]*stackHead{}
	}
	if h := r.heads[container]; h != nil {
		*h = stackHead{shape: s}
		return
	}
	r.heads[container] = &stackHead{shape: s}
}

// stackText ends a shape's line: how many stack lines one of its lines had at most, and the last of its first stack.
func (r *wholeLogRead) stackText(s *wholeLogShape) string {
	if s.stacks == 0 {
		return ""
	}
	most := fmt.Sprint(s.stackMax)
	if s.stackMax > wholeLogStackMax {
		most = fmt.Sprintf("%d+", wholeLogStackMax)
	}
	text := fmt.Sprintf(" | a stack of %s lines follows it", most)
	if s.stacks > 1 {
		text = fmt.Sprintf(" | stacks of up to %s lines follow %d of its lines", most, s.stacks)
	}
	if s.stackLast.text == "" {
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
