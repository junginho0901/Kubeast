package main

import (
	"net/http"
	"strings"
	"testing"
)

func TestAsNamespaceLabel(t *testing.T) {
	for _, c := range []struct {
		query, label string
		vl           bool
		want         string
		grouped      bool
	}{
		{`{namespace="depot", app="x"} |= "namespace=a"`, "k8s_namespace_name", false, `{k8s_namespace_name="depot", app="x"} |= "namespace=a"`, false},
		{`sum by (namespace) (count_over_time({app="x"}[5m]))`, "k8s_namespace_name", false, `sum by (k8s_namespace_name) (count_over_time({app="x"}[5m]))`, true},
		{`{k8s_namespace_name=~"d.*"}`, "namespace", false, `{namespace=~"d.*"}`, false},
		{`{app="x"} | json | namespace="depot"`, "k8s_namespace_name", false, `{app="x"} | json | namespace="depot"`, false},
		{`{namespace="depot"}`, "namespace", false, `{namespace="depot"}`, false},
		{`namespace:=depot error | stats by (namespace, pod) count() n`, "k8s.namespace.name", true, `k8s.namespace.name:=depot error | stats by (k8s.namespace.name, pod) count() n`, true},
		{`{kubernetes.pod_namespace="depot"} "namespace: x"`, "k8s.namespace.name", true, `{k8s.namespace.name="depot"} "namespace: x"`, false},
		{`{namespace="depot"}`, "", false, `{namespace="depot"}`, false},
	} {
		got, was, grouped := asNamespaceLabel(c.query, c.label, c.vl)
		if got != c.want || grouped != c.grouped || (len(was) > 0) != (c.want != c.query) {
			t.Errorf("%s as %s: %q %v %v", c.query, c.label, got, was, grouped)
		}
	}
}

// lokiStore answers a log query with lines only when it names the namespace as the store does.
func lokiStore(t *testing.T, label, backend string) *[]*http.Request {
	t.Helper()
	return fakeK8sService(t, func(r *http.Request) (int, string) {
		lines := `[]`
		if strings.Contains(r.URL.Query().Get("q"), label+`=`) || strings.Contains(r.URL.Query().Get("q"), label+`:`) {
			lines = `[{"line":"a line"}]`
		}
		return 200, `{"resultType":"streams","lines":` + lines + `,"effectiveQuery":"q","namespaceLabel":"` + label + `"` + backend + `}`
	})
}

func TestALogQueryWithAnotherNamespaceNameIsRunWithTheStoresOwn(t *testing.T) {
	for _, c := range []struct{ name, label, backend, query, cluster string }{
		{"loki", "k8s_namespace_name", "", `{namespace="depot"}`, "c1"},
		{"loki the other way", "namespace", "", `{k8s_namespace_name="depot"}`, "c2"},
		{"victorialogs", "k8s.namespace.name", `,"backend":"victorialogs"`, `namespace:=depot`, "c1"},
	} {
		t.Run(c.name, func(t *testing.T) {
			seen := lokiStore(t, c.label, c.backend)
			out, err := handleLokiQuery(ctxFor(c.cluster), map[string]interface{}{"logql": c.query}, bearer())
			if err != nil {
				t.Fatal(err)
			}
			m := decode(t, out)
			note, _ := m["namespace_label_note"].(string)
			if len(*seen) != 2 || m["returned"] != float64(1) || !strings.Contains(m["logql"].(string), c.label) || !strings.Contains(note, "keeps the namespace in "+c.label) {
				t.Errorf("%d reads: %s", len(*seen), out)
			}
		})
	}
	// the store's own name: one read, and nothing said
	seen := lokiStore(t, "k8s_namespace_name", "")
	out, err := handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": `{k8s_namespace_name="depot"}`}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if m := decode(t, out); len(*seen) != 1 || m["namespace_label_note"] != nil {
		t.Errorf("%d reads: %s", len(*seen), out)
	}
}

func TestFiltersByErrorWords(t *testing.T) {
	for query, want := range map[string]bool{
		`{app="x"} |= "error"`:                true,
		`{app="x"} |~ "(?i)timeout|failed"`:   true,
		"{app=\"x\"} |~ `(?i)panic`":          true,
		`count_over_time({app="errors"}[5m])`: false,
		`{app="x"} != "error"`:                false,
		`{app="x"} |= "timeout"`:              false,
		`{app="x"} |= "error" | level="warn"`: false,
		`{app="x"} | detected_level=~"error"`: false,
	} {
		if got := filtersByErrorWords(query, false); got != want {
			t.Errorf("loki %s: %v", query, got)
		}
	}
	for query, want := range map[string]bool{
		`{app="x"} error`:                true,
		`_msg:~"(?i)exception"`:          true,
		`i(failed) | stats count() n`:    true,
		`{app="error-page"} timeout`:     false,
		`app:=error-page timeout`:        false,
		`timeout -error`:                 false,
		`timeout NOT "fatal"`:            false,
		`level:=error error`:             false,
		`timeout | stats count() errors`: false,
	} {
		if got := filtersByErrorWords(query, true); got != want {
			t.Errorf("victorialogs %s: %v", query, got)
		}
	}
}

func TestACountByWordsSaysSoAndGivesTheLevelFilter(t *testing.T) {
	for _, c := range []struct {
		name, levels string
		says         []string
	}{
		{"a level field", `{"lines":10,"name":"severity_text","filters":{"error":"| severity_text=~\"E\""}}`, []string{"not the log level", `| severity_text=~"E"`}},
		{"no level field", `{"lines":10,"name":"","text_filters":{"error":"|~ \"T\""}}`, []string{"not the log level", `|~ "T"`}},
		{"not read", `{"lines":0,"failed":"log store: timed out"}`, []string{"not the log level", "level|lvl|severity|loglevel", "was not read"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			seen := fakeK8sService(t, func(r *http.Request) (int, string) {
				if r.URL.Query().Get("levels") == "only" {
					return 200, `{"values":[],"levels":` + c.levels + `}`
				}
				return 200, `{"resultType":"matrix","series":[{"metric":{},"points":[[1,"2"]]}],"effectiveQuery":"q"}`
			})
			out, err := handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": `sum(count_over_time({app="depot"} |= "error" [5m]))`}, bearer())
			if err != nil {
				t.Fatal(err)
			}
			said, _ := decode(t, out)["counted_by"].(string)
			for _, words := range c.says {
				if !strings.Contains(said, words) {
					t.Errorf("does not say %q: %s", words, said)
				}
			}
			if len(*seen) != 2 {
				t.Errorf("%d reads", len(*seen))
			}
		})
	}
}

func TestAPatternsReadWithAnotherNamespaceNameIsRunWithTheStoresOwn(t *testing.T) {
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.Contains(r.URL.Query().Get("q"), "k8s_namespace_name=") {
			return 200, `{"patterns":[{"pattern":"<_> served","samples":3}],"total":1,"namespaceLabel":"k8s_namespace_name"}`
		}
		return 200, `{"patterns":[],"total":0,"namespaceLabel":"k8s_namespace_name"}`
	})
	out, err := handleLokiPatterns(ctxFor("c1"), map[string]interface{}{"selector": `{namespace="depot"}`}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	note, _ := m["namespace_label_note"].(string)
	if len(*seen) != 2 || m["total"] != float64(1) || m["selector"] != `{k8s_namespace_name="depot"}` || !strings.Contains(note, "these are its patterns") {
		t.Errorf("%d reads: %s", len(*seen), out)
	}
}
