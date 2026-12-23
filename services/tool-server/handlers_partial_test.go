package main

import (
	"net/http"
	"strings"
	"testing"
)

// A store's word that an answer is not whole reaches the model: with no line at all too, it must not conclude there
// is none.
func TestPartialAnswersSaySoToTheModel(t *testing.T) {
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"resultType":"streams","lines":[],"warnings":["a storage node did not answer"]}`
	})
	out, err := handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": `{app="web"}`}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	if w, _ := m["warnings"].([]interface{}); len(w) != 1 || !strings.Contains(m["hint"].(string), "do not say there is no log") {
		t.Fatalf("logs: %s", out)
	}
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"spans":[],"total":0,"partial":true}`
	})
	for _, table := range []string{"", "true"} {
		t.Setenv("AI_TRACE_SPAN_TABLE", table)
		out, err = handleTracesGet(ctxFor("c1"), map[string]interface{}{"trace_id": "4bf92f3577b34da6"}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		if _, ok := decode(t, out)["partial"].(string); !ok {
			t.Fatalf("trace, table %q: %s", table, out)
		}
	}
}
