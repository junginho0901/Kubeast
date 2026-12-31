package main

import (
	"strings"
	"testing"
)

// The numbers of a numbered level and which of them are errors are said as ai-service says them
// (ai-service/tests/test_screen_assist_level_numbers.py).
func TestTheNumbersOfALevelAreSaid(t *testing.T) {
	const values = `"values":[{"value":"30","lines":2},{"value":"50","lines":1}]`
	known := `{"lines":4,"name":"",` + textF + `,"numbered":{"name":"level","in":"json","lines":3,` + values + `,"numbers":{"errors":["50","60"],"warnings":["40"]}},"failed":""}`
	unknown := `{"lines":4,"name":"",` + textF + `,"numbered":{"name":"level","in":"json","lines":3,` + values + `},"failed":""}`
	stored := `{"lines":4,"name":"level","kind":"field","with_level":4,"values":[{"value":"50","lines":4}],"filters":{"error":"F","warning":"G"},` +
		textF + `,"stored_numbers":{"errors":["50","60"],"unsure":["40"]},"failed":""}`
	for _, c := range []struct {
		levels     string
		has, lacks []string
	}{
		{known, []string{"in level (30 2, 50 1). Read as errors: 50, 60; as warnings: 40.", "Say the number"}, []string{"does not find"}},
		{unknown, []string{"(30 2, 50 1)", "is not known: do not guess", "list them"}, []string{"Read as errors"}},
	} {
		m, _ := labelsAnswer(t, `,"levels":`+c.levels, map[string]interface{}{})
		for where, said := range map[string]string{"labels": note(m), "empty check": emptyCheckOf(t, `{app="a"} | level="error"`, `{"levels":`+c.levels+`}`)} {
			for _, want := range c.has {
				if !strings.Contains(said, want) {
					t.Errorf("%s lacks %q: %q", where, want, said)
				}
			}
			for _, not := range c.lacks {
				if strings.Contains(said, not) {
					t.Errorf("%s has %q: %q", where, not, said)
				}
			}
		}
	}
	m, _ := labelsAnswer(t, `,"levels":`+stored, map[string]interface{}{})
	for _, want := range []string{"also find the numbers: errors: 50, 60.", "40 is a warning for some loggers and an error for others"} {
		if !strings.Contains(note(m), want) {
			t.Errorf("stored lacks %q: %q", want, note(m))
		}
	}
}

// The numbers are not given where there are too many of them or one is long: then none is asked to be filtered on.
func TestANumberThatIsNotGivenIsNotAskedToBeFilteredOn(t *testing.T) {
	levels := `{"lines":4,"name":"",` + textF + `,"numbered":{"name":"level","in":"json","lines":4},"failed":""}`
	m, _ := labelsAnswer(t, `,"levels":`+levels, map[string]interface{}{})
	for where, said := range map[string]string{"labels": note(m), "empty check": emptyCheckOf(t, `{app="a"} | level="error"`, `{"levels":`+levels+`}`)} {
		if strings.Contains(said, "filter on that number") || !strings.Contains(said, "is not given here") || !strings.Contains(said, "say so in your answer") {
			t.Errorf("%s: %q", where, said)
		}
	}
}
