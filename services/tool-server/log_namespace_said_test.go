package main

import (
	"net/http"
	"strings"
	"testing"
)

// Wherever the result is of the query written again under the store's own namespace label, the note says that this is the
// query to give the person, whatever the store's label is called and whether or not anything was found.
func TestARenamedReadSaysWhichQueryToGive(t *testing.T) {
	for _, c := range []struct {
		label, written string
		found          bool
	}{
		{"k8s_namespace_name", "namespace", false},
		{"k8s_namespace_name", "namespace", true},
		{"namespace", "kubernetes_namespace_name", false},
		{"namespace", "kubernetes_namespace_name", true},
	} {
		for _, patterns := range []bool{false, true} {
			fakeK8sService(t, func(r *http.Request) (int, string) {
				lines, total := `[]`, "0"
				if c.found && strings.Contains(r.URL.Query().Get("q"), "{"+c.label+"=") {
					lines, total = `[{"line":"x"}]`, "1"
				}
				return 200, `{"resultType":"streams","lines":` + lines + `,"total":` + total + `,"patterns":[],"values":[],"effectiveQuery":"q","namespaceLabel":"` + c.label + `"}`
			})
			query := `{` + c.written + `="depot"}`
			run, key := handleLokiQuery, "logql"
			if patterns {
				run, key = handleLokiPatterns, "selector"
			}
			out, err := run(ctxFor("c1"), map[string]interface{}{key: query}, bearer())
			if err != nil {
				t.Fatal(err)
			}
			m := decode(t, out)
			note, _ := m["namespace_label_note"].(string)
			want := "`" + key + "` here is the query that ran. Give the person that one, with " + c.label
			// where nothing was found either way, the label is what Kubeast is set to read, not what the store is known to have
			if m[key] != `{`+c.label+`="depot"}` || strings.Contains(note, want) != c.found ||
				!c.found && !strings.HasPrefix(note, "Kubeast is set to read the namespace from "+c.label) {
				t.Errorf("%+v patterns=%v: %s", c, patterns, out)
			}
		}
	}
}
