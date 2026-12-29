package logsearch

import (
	"strings"
	"testing"
)

// A line too long to be read for its fields is still counted as what it is.
func TestLineShapesCountALongJSONLineAsJSON(t *testing.T) {
	for _, key := range []string{"msg", "내용"} {
		long := strings.Repeat("x ", maxShapedLine)
		got := shapeSaid(t, shapesOfLines(textLines(`{"`+key+`":"`+long+`"}`, `{"`+key+`":"`+long, long), false))
		if want := `{"json":1,"logfmt":0,"other":2,"fields":[]}`; got != want {
			t.Errorf("%s: %s", key, got)
		}
	}
}

// A 0 with no unit goes with the durations and sizes other lines write; a number with no unit beside them does not.
func TestLineShapesReadAZeroAsAnyNumber(t *testing.T) {
	for _, c := range []struct{ first, second, kind string }{
		{"took=0 a=1", "took=12ms a=2", "duration"},
		{"took=12ms a=1", "took=0 a=2", "duration"},
		{"size=0.0 a=1", "size=4KB a=2", "bytes"},
		{`{"took":0,"a":1}`, `{"took":"12ms","a":2}`, "duration"},
		{"n=0 a=1", "n=0 a=2", "number"},
		{"n=0 a=1", "n=7 a=2", "number"},
		{"took=5 a=1", "took=12ms a=2", "text"},
		{"took=0 a=1", "took=slow a=2", "text"},
	} {
		key := strings.Split(strings.TrimLeft(c.first, `{"`), "=")[0]
		key = strings.Split(key, `"`)[0]
		got := shapeSaid(t, shapesOfLines(textLines(c.first, c.second), false))
		if !strings.Contains(got, `{"name":"`+key+`","kind":"`+c.kind+`"`) {
			t.Errorf("%s, %s: %s", c.first, c.second, got)
		}
	}
}
