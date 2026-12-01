// Where the lines of the first error shapes are, in the whole-log read (pod_log_whole.go): Elastic's log pattern analysis
// charts each pattern over time, and an error that came in one burst reads apart from one that went on all along. The
// lines of the first wholeLogSpreadShapes error shapes, the ones the answer lists first, are counted by their place, and
// the answer's head gives them in ten equal parts of the lines read, as it does a bunched log's error lines.

package main

import (
	"fmt"
	"strings"
)

// wholeLogSpreadShapes error shapes, the first to come, have their lines counted by their place.
const wholeLogSpreadShapes = 3

// spreadOf counts the lines of s, a new shape, by their place when it is one of the first error shapes.
func (r *wholeLogRead) spreadOf(s *wholeLogShape) {
	if s.level == levelError && r.spreadShapes < wholeLogSpreadShapes {
		s.spread = &lineSpread{}
		r.spreadShapes++
	}
}

// spreadLine is where the lines of the first error shapes of more than one line are, "" when none is.
func (r *wholeLogRead) spreadLine() string {
	var parts []string
	for _, s := range r.order {
		if s.spread != nil && s.spread.total > 1 {
			parts = append(parts, fmt.Sprintf("%s ×%d %s", r.place(s.example.n), s.spread.total, tenthsText(s.spread.tenths(r.lines))))
		}
	}
	if len(parts) == 0 {
		return ""
	}
	return fmt.Sprintf("# The first error shapes, by their first line, in each tenth of the lines L1 to L%d: %s", r.lines, strings.Join(parts, "; "))
}
