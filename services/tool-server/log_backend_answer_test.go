package main

import (
	"net/http"
	"testing"
)

// The hint words follow the `backend` an answer names (its cluster's log store); an answer naming none follows
// LOG_SEARCH_BACKEND as before.
func TestLogHintsFollowTheAnswersBackend(t *testing.T) {
	hintOf := func(env, backend string) map[string]string {
		t.Setenv("LOG_SEARCH_BACKEND", env)
		extra := ""
		if backend != "" {
			extra = `,"backend":"` + backend + `"`
		}
		got := map[string]string{}
		run := func(name, body string, args map[string]interface{}, call func(map[string]interface{}) (string, error)) {
			fakeK8sService(t, func(r *http.Request) (int, string) { return 200, body })
			raw, err := call(args)
			if err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			got[name], _ = decode(t, raw)["hint"].(string)
		}
		run("line", `{"resultType":"streams","lines":[]`+extra+`}`, map[string]interface{}{"logql": `{a="b"}`}, func(a map[string]interface{}) (string, error) {
			return handleLokiQuery(ctxFor("c1"), a, bearer())
		})
		run("series", `{"resultType":"matrix","series":[]`+extra+`}`, map[string]interface{}{"logql": `count_over_time({a="b"}[5m])`}, func(a map[string]interface{}) (string, error) {
			return handleLokiQuery(ctxFor("c1"), a, bearer())
		})
		run("labels", `{"values":["a"],"truncated":true`+extra+`}`, map[string]interface{}{"label": "x"}, func(a map[string]interface{}) (string, error) {
			return handleLokiLabels(ctxFor("c1"), a, bearer())
		})
		run("patterns", `{"patterns":[],"total":0`+extra+`}`, map[string]interface{}{"selector": `{a="b"}`}, func(a map[string]interface{}) (string, error) {
			return handleLokiPatterns(ctxFor("c1"), a, bearer())
		})
		return got
	}
	vl := map[string]string{"line": victoriaLogsNoLineHint, "series": victoriaLogsNoSeriesHint, "labels": victoriaLogsValuesCutHint, "patterns": victoriaLogsNoPatternsHint}
	loki := hintOf("loki", "")
	for k, v := range vl {
		if loki[k] == "" || loki[k] == v {
			t.Errorf("loki install, no backend: %s hint %q", k, loki[k])
		}
	}
	for _, c := range []struct {
		env, backend string
		wantVL       bool
	}{
		{"loki", "victorialogs", true},
		{"victorialogs", "loki", false},
		{"victorialogs", "", true},
		{"loki", "loki", false},
	} {
		got := hintOf(c.env, c.backend)
		for k, v := range vl {
			if (got[k] == v) != c.wantVL {
				t.Errorf("env %q backend %q: %s hint %q, victorialogs words wanted %v", c.env, c.backend, k, got[k], c.wantVL)
			}
		}
		if !c.wantVL {
			for k := range vl {
				if got[k] != loki[k] {
					t.Errorf("env %q backend %q: %s hint differs from the Loki words", c.env, c.backend, k)
				}
			}
		}
	}
}
