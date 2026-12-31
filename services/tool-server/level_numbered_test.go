package main

import (
	"net/http"
	"strings"
	"testing"
)

// values as a k8s-service sends them for a level whose scale it does not know
const threeOf900 = `"values":[{"value":"900","lines":3}]`

// Lines that write their level as a number are not said to have no level field, and are not left to a text filter, which
// finds no number.
func TestANumberedLevelIsSaidWithHowToFilterIt(t *testing.T) {
	for _, c := range []struct{ name, in string }{{"level", "json"}, {"severity", "logfmt"}} {
		levels := `{"lines":4,"name":"",` + textF + `,"numbered":{"name":"` + c.name + `","in":"` + c.in + `","lines":3,` + threeOf900 + `},"failed":""}`
		want := "3 of 4 of "
		how := "write their level as a number in " + c.name + " (900 3). Which of these numbers are errors is not known"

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
			if !strings.Contains(said, want) || !strings.Contains(said, how) || !strings.Contains(said, "write it after | "+c.in+".") {
				t.Errorf("%s: %q", where, said)
			}
			if strings.Contains(said, "lines read has a level field") || strings.Contains(said, "lines has a level field") || strings.Contains(said, "has a level field, so") {
				t.Errorf("%s says there is no level field: %q", where, said)
			}
		}
	}
}

// Where only some lines write a number, the others are still found by their words, or by their stored level.
func TestANumberedLevelOfSomeLinesLeavesTheOthersTheirFilters(t *testing.T) {
	for _, c := range []struct{ name, in, parser, backend string }{
		{"level", "json", "| json", "loki"}, {"severity", "logfmt", "| unpack_logfmt", "victorialogs"},
	} {
		numbered := `"numbered":{"name":"` + c.name + `","in":"` + c.in + `","lines":1,` + threeOf900 + `}`
		how := "1 of 4 of "
		for _, stored := range []bool{false, true} {
			levels := `{"lines":4,"name":"",` + textF + `,` + numbered + `,"failed":""}`
			if stored {
				levels = `{"lines":4,"name":"detected_level","kind":"metadata","with_level":2,"values":[{"value":"info","lines":2}],` +
					`"filters":{"error":"| F","warning":"| G"},` + textF + `,` + numbered + `,"failed":""}`
			}
			m, _ := labelsAnswer(t, `,"levels":`+levels, map[string]interface{}{})
			said := []string{note(m), emptyCheckOf(t, `{app="a"} | level="error"`, `{"backend":"`+c.backend+`","levels":`+levels+`}`)}
			for i, s := range said {
				if !strings.Contains(s, how) || !strings.Contains(s, c.name+" (900 3). ") {
					t.Errorf("stored=%v %d: %q", stored, i, s)
				}
				if i == 1 && !strings.Contains(s, c.parser+".") {
					t.Errorf("stored=%v parser: %q", stored, s)
				}
				if i == 0 && !strings.Contains(s, "text_filters") || i == 1 && !strings.Contains(s, `"E"`) {
					t.Errorf("stored=%v %d leaves no text filter: %q", stored, i, s)
				}
				if !stored && strings.Contains(s, "has a level field") {
					t.Errorf("%d says there is no level field: %q", i, s)
				}
			}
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
			if !strings.Contains(words, how) || !strings.Contains(words, `"E"`) || stored && !strings.Contains(words, "| F") {
				t.Errorf("stored=%v word search: %q", stored, words)
			}
		}
	}
}
