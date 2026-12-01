package main

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

// How many values each <_> took (pod_log_values.go): of an error or a warning shape of more than one line, a count per
// <_>, at most 10+, never a value.

func TestPodLineShapeValues_HandsTheValuesItMasksInOrder(t *testing.T) {
	line := `user "alice" at 10.0.3.14:8443 id 123e4567-e89b-12d3-a456-426614174000 x12y34 deadbeef12 mail bob@example.com`
	var got []string
	shape := podLineShapeValues(line, true, func(v string) { got = append(got, v) })
	if shape != podLineShape(line, true) {
		t.Fatalf("%q, podLineShape %q", shape, podLineShape(line, true))
	}
	want := []string{"alice", "10.0.3.14:8443", "123e4567-e89b-12d3-a456-426614174000", "12", "34", "deadbeef12", "bob@example.com"}
	if !slices.Equal(got, want) || strings.Count(shape, "<_>") != len(want) {
		t.Fatalf("%q from %q", got, shape)
	}
}

func TestLogReadWhole_AnErrorShapeSaysHowManyValuesEachPartTook(t *testing.T) {
	wholeOn(t)
	lines := background(3000, logDay, time.Second, serviceLine)
	for i := 100; i < 2000; i += 100 { // one peer, many times
		lines[i].text = fmt.Sprintf("ERROR store: dial tcp 10.0.5.20:6379: i/o timeout after %dms", 500+i%7)
	}
	for i := 2005; i < 2900; i += 30 { // many peers
		lines[i].text = fmt.Sprintf("WARN call to 10.0.9.%d:80 failed, retrying", i%31)
	}
	lines[2950].text = "ERROR once: dial tcp 10.0.5.21:6379 refused"
	onePod(lines).serve(t)
	out := callLogs(t, args{"pod_name": "web-1", "namespace": "shop", "container": "app", "summary": true})
	for text, want := range map[string]string{
		"i/o timeout":   "E ×19 L101→L1901 06:01:40→06:31:40 +102s ended [502→503; values per <_>: 1, 7]: ERROR store",
		"call to":       "W ×30 L2006→L2876 06:33:25→06:47:55 +2007s still [9.21→9.23; values per <_>: 10+]: WARN call to",
		"ERROR once":    "E ×1 L2951 ",
		"Every line — ": "how many different values each <_> took",
	} {
		if got := logLineWith(out, text); !strings.Contains(got, want) {
			t.Fatalf("%s: want %q, got %q\n%s", text, want, got, out)
		}
	}
	if strings.Contains(logLineWith(out, "cache hit"), "values per") || strings.Contains(logLineWith(out, "ERROR once"), "values per") {
		t.Fatalf("a shape of other lines, or of one line, says no count:\n%s", out)
	}
}

func TestSlotValues_CountsUpToTheMostAndThenMore(t *testing.T) {
	var v slotValues
	for i := 0; i < 30; i++ {
		v.add(0, fmt.Sprint(i%3))
		v.add(1, fmt.Sprint(i))
		v.add(5, "past the slots")
	}
	if v.slots != 2 || v.count[0] != 3 || v.count[1] != wholeLogSlotValues+1 {
		t.Fatalf("%d slots, counts %v", v.slots, v.count)
	}
	if got := valuesText(&wholeLogShape{count: 30, values: &v}); got != "values per <_>: 3, 10+" {
		t.Fatalf("%q", got)
	}
}
