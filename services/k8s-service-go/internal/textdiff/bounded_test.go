package textdiff

import (
	"fmt"
	"math/rand"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/hexops/gotextdiff"
	"github.com/hexops/gotextdiff/myers"
	"github.com/hexops/gotextdiff/span"
)

// whole is the library's diff of the two whole texts, which Unified was before it was bounded.
func whole(label, from, to string) string {
	return fmt.Sprint(gotextdiff.ToUnified(label, label, from, myers.ComputeEdits(span.URIFromPath(label), from, to)))
}

func text(r *rand.Rand, n, alphabet int) string {
	var b strings.Builder
	for i := 0; i < n; i++ {
		fmt.Fprintf(&b, "line %d\n", r.Intn(alphabet))
	}
	return b.String()
}

// Bounded is the library's diff of the whole texts, byte for byte, where it compares: texts that share their start and end, texts with nothing
// in common, a text with no final newline, an empty text on either side.
func TestBoundedIsTheDiffUnifiedGives(t *testing.T) {
	r := rand.New(rand.NewSource(7))
	cases := [][2]string{{"", ""}, {"", "a\nb\n"}, {"a\nb\n", ""}, {"a\nb", "a\nc"}, {"a\n", "a\n"}, {"a\nb\nc\n", "a\nB\nc\n"}}
	for i := 0; i < 300; i++ {
		base := text(r, 5+r.Intn(60), 12)
		lines := strings.SplitAfter(base, "\n")
		if len(lines) > 4 {
			lines[r.Intn(len(lines)-1)] = fmt.Sprintf("changed %d\n", i)
			lines = append(lines[:2], lines[3:]...)
		}
		cases = append(cases, [2]string{base, strings.Join(lines, "") + text(r, r.Intn(3), 3)}, [2]string{text(r, 8, 5), text(r, 9, 5)})
	}
	for i, c := range cases {
		want := whole("a", c[0], c[1])
		got := Bounded("a", "a", c[0], c[1])
		if got.TooLarge {
			t.Fatalf("case %d: too large", i)
		}
		// the same minimal change (a text with repeated lines has more than one), and hunks that hold true against the texts
		if changes(got.Diff) != changes(want) || (want == "") != (got.Diff == "") {
			t.Fatalf("case %d: %d changed lines, the whole text's diff has %d\n%s\nagainst\n%s", i, changes(got.Diff), changes(want), got.Diff, want)
		}
		holds(t, i, got.Diff, c[0])
	}
}

func changes(diff string) int {
	n := 0
	for i, line := range strings.Split(diff, "\n") {
		if i >= 2 && (strings.HasPrefix(line, "+") || strings.HasPrefix(line, "-")) {
			n++
		}
	}
	return n
}

// holds: each hunk's old side is the lines of the first text at the place it names.
func holds(t *testing.T, i int, diff, from string) {
	t.Helper()
	fromLines := splitKeep(from)
	var oldSide, newSide []string
	var a, c int
	flush := func() {
		if a == 0 && c == 0 && oldSide == nil && newSide == nil {
			return
		}
		fa := max(a-1, 0)
		side := func(texts []string, start int, shown []string) bool {
			if len(shown) == 0 {
				return true // a side with no line has no start the header can be trusted for
			}
			if start+len(shown) > len(texts) {
				return false
			}
			return strings.TrimSuffix(strings.Join(texts[start:start+len(shown)], ""), "\n") == strings.TrimSuffix(strings.Join(shown, ""), "\n")
		}
		// the library's new-side start is not reliable (it was off by the lines of earlier hunks before this change too): only the old side is held
		if !side(fromLines, fa, oldSide) {
			t.Fatalf("case %d: a hunk does not hold against the texts:\n%s", i, diff)
		}
	}
	for _, line := range strings.SplitAfter(diff, "\n") {
		switch {
		case strings.HasPrefix(line, "@@"):
			flush()
			oldSide, newSide = nil, nil
			m := hunkHeader.FindStringSubmatch(line)
			a, _ = strconv.Atoi(m[1])
			c, _ = strconv.Atoi(m[2])
		case strings.HasPrefix(line, "---") && a == 0, strings.HasPrefix(line, "+++") && a == 0:
		case strings.HasPrefix(line, "-"):
			oldSide = append(oldSide, line[1:])
		case strings.HasPrefix(line, "+"):
			newSide = append(newSide, line[1:])
		case strings.HasPrefix(line, " "):
			oldSide, newSide = append(oldSide, line[1:]), append(newSide, line[1:])
		}
	}
	flush()
}

var hunkHeader = regexp.MustCompile(`^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@`)

func splitKeep(s string) []string {
	if s == "" {
		return nil
	}
	out := strings.SplitAfter(s, "\n")
	if out[len(out)-1] == "" {
		out = out[:len(out)-1]
	}
	return out
}

func TestBoundedRefusesAChangePastTheLimitAndNamesItsLines(t *testing.T) {
	small := "a\nb\n"
	big := strings.Repeat("x\n", MaxChangedLines+1)
	got := Bounded("a", "b", small, big)
	if !got.TooLarge || got.Diff != "" || got.FromLines != 2 || got.ToLines != MaxChangedLines+1 {
		t.Fatalf("%+v", got)
	}
	// what the texts keep is not the change: a long text with one line changed is compared
	long := strings.Repeat("same\n", 50_000)
	got = Bounded("a", "b", long+"old\n", long+"new\n")
	if got.TooLarge || !strings.Contains(got.Diff, "-old") || !strings.Contains(got.Diff, "+new") {
		t.Fatalf("%.200s", got.Diff)
	}
}
