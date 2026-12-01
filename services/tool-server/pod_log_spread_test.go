package main

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

// Where the first error shapes' lines are (pod_log_spread.go): the first three error shapes to come, those of more than
// one line in ten parts of the lines read; not for a search, around_line or head_lines.

func TestLogReadWhole_TheFirstErrorShapesSayWhereTheirLinesAre(t *testing.T) {
	wholeOn(t)
	lines := background(1000, logDay, time.Second, serviceLine)
	for i := 10; i < 20; i++ {
		lines[i].text = fmt.Sprintf("ERROR db: query %d timed out", i)
	}
	lines[500].text = "ERROR one line only"
	for i := 640; i < 660; i++ {
		lines[i].text = fmt.Sprintf("ERROR cache: lost node-%d", i%3)
	}
	for i := 980; i < 985; i++ {
		lines[i].text = fmt.Sprintf("ERROR the fourth to come %d", i)
	}
	onePod(lines).serve(t)
	want := "\n# The first error shapes, by their first line, in each tenth of the lines L1 to L1000: " +
		"L11 ×10 10 0 0 0 0 0 0 0 0 0; L641 ×20 0 0 0 0 0 0 20 0 0 0\n"
	for _, a := range []args{{}, {"summary": true}} {
		a["pod_name"], a["namespace"], a["container"] = "web-1", "shop", "app"
		if out := callLogs(t, a); !strings.Contains(out, want) {
			t.Fatalf("%v: want %q:\n%s", a, want, out)
		}
	}
	for _, a := range []args{{"grep": "ERROR"}, {"around_line": 15}, {"head_lines": 5}} {
		a["pod_name"], a["namespace"], a["container"] = "web-1", "shop", "app"
		if out := callLogs(t, a); strings.Contains(out, "# The first error shapes") {
			t.Fatalf("%v:\n%s", a, out)
		}
	}
}
