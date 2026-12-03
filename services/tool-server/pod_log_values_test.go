package main

import (
	"context"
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

func TestLogReadWhole_TheValuesAreThoseASecondPassWouldCount(t *testing.T) {
	// the values a line's one shape pass hands over are counted as a second pass over the same line counts them
	lines := background(2000, logDay, time.Second, func(i int) string {
		return fmt.Sprintf("ERROR call %d to 10.0.%d.%d:%d id %08x user %q took %dms then %d and %d", i%3, i%5, i%7, 8000+i%11, i*7919,
			fmt.Sprint("u", i%13), i%17, i%19, i%23)
	})
	r := newWholeLogRead(wholeLogAskOf(args{"pod_name": "web-1", "namespace": "shop", "summary": true}, logDay))
	want := &slotValues{}
	for _, l := range lines {
		p := []byte(l.at.Format(time.RFC3339Nano) + " " + l.text)
		r.take(p, len(p)+1, time.Now(), false)
		slot := 0
		podLineShapeValues(l.text, true, func(v string) { want.add(slot, v); slot++ })
	}
	if len(r.order) != 1 || r.order[0].values == nil || *r.order[0].values != *want || want.slots != wholeLogSlots {
		t.Fatalf("%d shapes: %+v, want %+v", len(r.order), r.order[0].values, want)
	}
}

func BenchmarkWholeLogReadOfErrors(b *testing.B) {
	lines := background(100000, logDay, 50*time.Millisecond, func(i int) string {
		return fmt.Sprintf("ERROR store: dial tcp 10.0.5.%d:6379: i/o timeout after %dms (job %08x)", i%200, 500+i%7, i*7919)
	})
	var printed [][]byte
	for _, l := range lines {
		printed = append(printed, []byte(l.at.Format(time.RFC3339Nano)+" "+l.text))
	}
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		r := newWholeLogRead(wholeLogAskOf(args{"pod_name": "web-1", "namespace": "shop"}, logDay))
		start := time.Now()
		for _, p := range printed {
			r.take(p, len(p)+1, start, false)
		}
		_ = r.answer(context.Background())
	}
}
