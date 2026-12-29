package main

import (
	"net/http"
	"strings"
	"testing"
)

// Lines that write their level as a number are not said to have no level field, and are not left to a text filter, which
// finds no number.
func TestANumberedLevelIsSaidWithHowToFilterIt(t *testing.T) {
	for _, c := range []struct{ name, in string }{{"level", "json"}, {"severity", "logfmt"}} {
		levels := `{"lines":4,"name":"",` + textF + `,"numbered":{"name":"` + c.name + `","in":"` + c.in + `","lines":3},"failed":""}`
		want := "3 of 4 of "
		how := "write their level as a number in " + c.name + ": filter on that number after | " + c.in + ". "

		m, _ := labelsAnswer(t, `,"levels":`+levels, map[string]interface{}{})
		check := emptyCheckOf(t, `{app="a"} | level="error"`, `{"levels":`+levels+`}`)
		fakeK8sService(t, func(r *http.Request) (int, string) {
			if r.URL.Query().Get("levels") == "only" {
				return 200, `{"levels":` + levels + `}`
			}
			return 200, `{"resultType":"matrix","series":[{"metric":{},"points":[{"t":1,"v":3}]}]}`
		})
		out, err := handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": `sum(count_over_time({app="a"} |~ "error" [5m]))`}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		words, _ := decode(t, out)["counted_by"].(string)
		for where, said := range map[string]string{"labels": note(m), "empty check": check, "word search": words} {
			if !strings.Contains(said, want) || !strings.Contains(said, how) {
				t.Errorf("%s: %q", where, said)
			}
			if strings.Contains(said, "lines read has a level field") || strings.Contains(said, "lines has a level field") || strings.Contains(said, "has a level field, so") {
				t.Errorf("%s says there is no level field: %q", where, said)
			}
		}
	}
}
