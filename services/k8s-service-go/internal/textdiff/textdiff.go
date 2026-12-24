// Package textdiff renders the unified diff of two texts, for the Helm previews and the YAML save preview alike.
package textdiff

import "fmt"

// Unified is the myers-diff of two texts in unified form; "" when they are the same. A change past MaxChangedLines is not
// compared (the search would take memory by the square of it): the answer is the two header lines and one hunk line that
// says how many lines of each text were left out, which Bounded gives as a field to a caller that shows it its own way.
func Unified(fromLabel, toLabel, fromText, toText string) string {
	r := Bounded(fromLabel, toLabel, fromText, toText)
	if r.TooLarge {
		return fmt.Sprintf("--- %s\n+++ %s\n@@ not compared: %d lines out, %d lines in, past %d @@\n", fromLabel, toLabel, r.FromLines, r.ToLines, MaxChangedLines)
	}
	return r.Diff
}
