package textdiff

import (
	"fmt"
	"strings"

	"github.com/hexops/gotextdiff"
	"github.com/hexops/gotextdiff/myers"
	"github.com/hexops/gotextdiff/span"
)

// MaxChangedLines is the most lines between what two texts keep at their start and at their end that Bounded compares.
// The library's search keeps a copy of its work array (2(N+M)+1 numbers) for every step it takes, so a change of N lines
// out and M lines in takes up to 16(N+M)² bytes when nothing matches: 64 MiB at 2 000, where 7 000 lines pasted into a
// small file took 784 MiB and 3 500 lines all rewritten 784 MiB too.
const MaxChangedLines = 2000

// Result is Bounded's answer. TooLarge is a change past MaxChangedLines: Diff is empty and FromLines and ToLines are the
// lines of each text between what they keep at their start and at their end.
type Result struct {
	Diff      string
	TooLarge  bool
	FromLines int
	ToLines   int
}

// Bounded is Unified for a change of at most MaxChangedLines. The lines the two texts keep at their start and end are left
// out of the search (the diff is the same: they are the context of its hunks), so a change of a few lines in a long text
// takes memory by the change and not by the text.
func Bounded(fromLabel, toLabel, fromText, toText string) Result {
	from, to := lines(fromText), lines(toText)
	head := 0
	for head < len(from) && head < len(to) && from[head] == to[head] {
		head++
	}
	tail := 0
	for tail < len(from)-head && tail < len(to)-head && from[len(from)-1-tail] == to[len(to)-1-tail] {
		tail++
	}
	middleFrom, middleTo := from[head:len(from)-tail], to[head:len(to)-tail]
	if len(middleFrom)+len(middleTo) > MaxChangedLines {
		return Result{TooLarge: true, FromLines: len(middleFrom), ToLines: len(middleTo)}
	}
	if len(middleFrom) == 0 && len(middleTo) == 0 {
		return Result{}
	}
	edits := myers.ComputeEdits(span.URIFromPath(fromLabel), strings.Join(middleFrom, ""), strings.Join(middleTo, ""))
	shifted := make([]gotextdiff.TextEdit, len(edits))
	for i, e := range edits {
		s := e.Span
		shifted[i] = gotextdiff.TextEdit{
			Span:    span.New(s.URI(), span.NewPoint(s.Start().Line()+head, 1, 0), span.NewPoint(s.End().Line()+head, 1, 0)),
			NewText: e.NewText,
		}
	}
	return Result{Diff: fmt.Sprint(gotextdiff.ToUnified(fromLabel, toLabel, fromText, shifted))}
}

func lines(text string) []string {
	if text == "" {
		return nil
	}
	out := strings.SplitAfter(text, "\n")
	if out[len(out)-1] == "" {
		out = out[:len(out)-1]
	}
	return out
}
