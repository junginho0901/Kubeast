package logsearch

import (
	"encoding/json"
	"regexp"
	"testing"
)

var anyName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.]*$`)

// A level the lines write as a number is named where no line has a level the store keeps, and only the lines' own.
func TestLevelsNameALevelWrittenAsANumber(t *testing.T) {
	for _, c := range []struct {
		lines []levelLine
		want  string
	}{
		{textLines(`{"level":50,"msg":"a"}`, `{"level":30,"msg":"b"}`, `plain`), `{"name":"level","in":"json","lines":2}`},
		{textLines(`severity=3 msg=a`, `severity=0 msg=b`), `{"name":"severity","in":"logfmt","lines":2}`},
		{textLines(`{"log":{"level":"40"}}`), `{"name":"log_level","in":"json","lines":1}`},
		{textLines(`{"level":"error"}`, `{"level":"info"}`), ""},
		{textLines(`{"compression_level":6}`, `{"compression_level":9}`), ""},
		{textLines(`{"n":1}`, `no level`), ""},
		{[]levelLine{{meta: map[string]string{"detected_level": "info"}, text: `{"level":30}`}}, ""},
		// lines with a stored level beside lines without one
		{[]levelLine{
			{meta: map[string]string{"detected_level": "info"}, text: `{"level":30}`},
			{meta: map[string]string{"detected_level": "unknown"}, text: `{"level":50}`},
			{text: `{"level":40}`},
		}, `{"name":"level","in":"json","lines":2}`},
		{textLines(`ERROR a`, `level=error b=1`, `{"level":30}`), `{"name":"level","in":"json","lines":1}`},
	} {
		got, _ := levelsOf(c.lines, false, anyName)
		b := []byte("")
		if got.Numbered != nil {
			b, _ = json.Marshal(got.Numbered)
		}
		if string(b) != c.want {
			t.Errorf("%q: %s, want %s", c.lines[0].text, b, c.want)
		}
	}
}
