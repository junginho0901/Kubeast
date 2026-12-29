package main

import (
	"net/http"
	"strings"
	"testing"
)

// A metric query that counts 0 everywhere found no line, as much as one that answers no series.
func TestLokiQueryOfZerosOnALevelIsChecked(t *testing.T) {
	for _, c := range []struct {
		query, series string
		checked       bool
	}{
		{`sum(count_over_time({app="a"} | severity="error" [5m])) or vector(0)`, `[{"labels":{},"points":[{"t":1,"v":0},{"t":2,"v":0}]}]`, true},
		{`job:="b" level:="warn" | stats count() n`, `[{"labels":{},"points":[{"t":1,"v":0}]}]`, true},
		{`sum(count_over_time({app="a"} | severity="error" [5m]))`, `[{"labels":{},"points":[{"t":1,"v":0},{"t":2,"v":3}]}]`, false},
		{`sum(count_over_time({app="a"} |= "timeout" [5m])) or vector(0)`, `[{"labels":{},"points":[{"t":1,"v":0}]}]`, false},
	} {
		fakeK8sService(t, func(r *http.Request) (int, string) {
			if r.URL.Query().Get("levels") == "only" {
				return 200, `{"levels":{"lines":40,"name":"",` + textF + `}}`
			}
			return 200, `{"resultType":"matrix","series":` + c.series + `}`
		})
		out, err := handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": c.query}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		got, _ := decode(t, out)["level_check"].(string)
		if c.checked != strings.Contains(got, "None of 40") {
			t.Errorf("%s: %q", c.query, got)
		}
	}
}

// Patterns of a selector with a level in it, none found: the same one read says why.
func TestLokiPatternsEmptyOnALevelIsChecked(t *testing.T) {
	for selector, want := range map[string]int{`{sev_level="error",app="a"}`: 1, `{app="a"}`: 0} {
		seen := fakeK8sService(t, func(r *http.Request) (int, string) {
			if r.URL.Query().Get("levels") == "only" {
				return 200, `{"levels":{"lines":0,"name":"",` + textF + `}}`
			}
			return 200, `{"patterns":[],"total":0}`
		})
		out, err := handleLokiPatterns(ctxFor("c1"), map[string]interface{}{"selector": selector}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		asked := 0
		for _, r := range *seen {
			if r.URL.Query().Get("levels") == "only" {
				asked++
			}
		}
		if got := decode(t, out)["level_check"]; asked != want || (got != nil) != (want == 1) {
			t.Errorf("%s: asked %d, %v", selector, asked, got)
		}
	}
}
