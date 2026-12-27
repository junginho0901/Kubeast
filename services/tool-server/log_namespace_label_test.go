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
		`{app="x"} |= "error"`:                 true,
		`{app="x"} |~ "(?i)timeout|failed"`:    true,
		"{app=\"x\"} |~ `(?i)panic`":           true,
		`count_over_time({app="errors"}[5m])`:  false,
		`{app="x"} != "error"`:                 false,
		`{app="x"} |= "timeout"`:               false,
		`{app="x"} |= "error" | level="warn"`:  false,
		`{app="x"} | detected_level=~"error"`:  false,
		`{app="x"} |= "\"level\":\"error\""`:   false,
		"{app=\"x\"} |= `\"level\":\"error\"`": false,
		`{app="x"} |= " ERROR "`:               false,
		`{app="x"} |~ "\\bERROR\\b"`:           false,
		"{app=\"x\"} |~ `\\bERROR\\b`":         false,
		`{app="x"} |= "[FATAL]"`:               false,
		`{app="x"} |~ "(?i)ERROR"`:             true,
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
		`ERROR`:                          false,
		`i(ERROR)`:                       true,
		`timeout | stats count() errors`: false,
	} {
		if got := filtersByErrorWords(query, true); got != want {
			t.Errorf("victorialogs %s: %v", query, got)
		}
	}
}

func TestACountByWordsSaysOnlyWhatTheLevelReadShows(t *testing.T) {
	const count = `sum(count_over_time({app="depot"} |= "error" [5m]))`
	for _, c := range []struct {
		name, query, levels string
		says, not           []string
	}{
		{"every line has a level", count, `{"lines":10,"with_level":10,"name":"severity_text","filters":{"error":"| severity_text=~\"E\""}}`,
			[]string{"not the log level", `| severity_text=~"E"`}, []string{"was not read"}},
		{"no level field", count, `{"lines":10,"name":"","text_filters":{"error":"|~ \"T\""}}`, []string{`|~ "T"`, "0 from it does not mean no errors"}, nil},
		{"some lines", count, `{"lines":100,"with_level":3,"name":"level","filters":{"error":"| level=~\"E\""},"text_filters":{"error":"|~ \"T\""}}`,
			[]string{"3 of the 100", `| level=~"E"`, `|~ "T"`}, nil},
		{"numbered levels", count, `{"lines":100,"with_level":100,"name":"level","unclassified":["50"],"filters":{"error":"| level=~\"E\""}}`,
			[]string{"not level words"}, []string{`=~`}},
		{"a read that failed, with filters", count, `{"lines":0,"failed":"timed out","text_filters":{"error":"|~ \"FULL\""}}`,
			[]string{`|~ "FULL"`, "was not read", "0 from it does not mean no errors"}, nil},
		{"a read that failed", count, `{"lines":0,"failed":"timed out"}`, []string{"was not read"}, []string{"|~"}},
		{"an older answer", count, `null`, []string{"was not read"}, []string{"|~"}},
		{"a ratio", count + ` / sum(count_over_time({app="depot"}[5m]))`, `{"lines":10,"with_level":10,"name":"level","filters":{"error":"| level=~\"E\""}}`,
			[]string{`| level=~"E"`}, nil},
	} {
		t.Run(c.name, func(t *testing.T) {
			seen := fakeK8sService(t, func(r *http.Request) (int, string) {
				if r.URL.Query().Get("levels") == "only" {
					return 200, `{"values":[],"levels":` + c.levels + `}`
				}
				return 200, `{"resultType":"matrix","series":[{"metric":{},"points":[[1,"2"]]}],"effectiveQuery":"q"}`
			})
			out, err := handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": c.query}, bearer())
			if err != nil {
				t.Fatal(err)
			}
			said, _ := decode(t, out)["counted_by"].(string)
			for _, words := range c.says {
				if !strings.Contains(said, words) {
					t.Errorf("does not say %q: %s", words, said)
				}
			}
			for _, words := range c.not {
				if strings.Contains(said, words) {
					t.Errorf("says %q: %s", words, said)
				}
			}
			if len(*seen) != 2 || (*seen)[1].URL.Query().Get("q") != `{app="depot"}` {
				t.Errorf("%d reads, the second of %q", len(*seen), (*seen)[len(*seen)-1].URL.Query().Get("q"))
			}
		})
	}
}

func TestLinesAndAnEmptyCountByWordsReadNoLevels(t *testing.T) {
	for name, answer := range map[string]string{
		"lines":       `{"resultType":"streams","lines":[{"line":"an error"}],"effectiveQuery":"q"}`,
		"empty count": `{"resultType":"matrix","series":[],"effectiveQuery":"q"}`,
	} {
		seen := fakeK8sService(t, func(r *http.Request) (int, string) {
			if r.URL.Query().Get("levels") == "only" {
				return 200, `{"values":[],"levels":{"lines":0}}`
			}
			return 200, answer
		})
		query := `{app="depot"} |= "error"`
		if name == "empty count" {
			query = "sum(count_over_time(" + query + " [5m]))"
		}
		out, err := handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": query}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		if said, _ := decode(t, out)["counted_by"].(string); !strings.Contains(said, "not the log level") || strings.Contains(said, "|~") {
			t.Errorf("%s: %s", name, out)
		}
		for i, r := range *seen {
			// the empty-result check of an empty answer is its own read, as before
			if r.URL.Query().Get("levels") == "only" && (name == "lines" || i > 1) {
				t.Errorf("%s: a level read at %d of %d", name, i, len(*seen))
			}
		}
	}
}

func TestTheLabelNoteComesBeforeTheLines(t *testing.T) {
	many := strings.TrimSuffix(strings.Repeat(`{"line":"`+strings.Repeat("x", 120)+`","pod":"ledger-0"},`, 60), ",")
	fakeK8sService(t, func(r *http.Request) (int, string) {
		lines := ""
		if strings.Contains(r.URL.Query().Get("q"), "k8s_namespace_name=") {
			lines = many
		}
		return 200, `{"resultType":"streams","lines":[` + lines + `],"effectiveQuery":"q","namespaceLabel":"k8s_namespace_name"}`
	})
	out, err := handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": `{namespace="depot"}`}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if at := strings.Index(out, "namespace_label_note"); len(out) < 6000 || at < 0 || at > 100 {
		t.Errorf("the note is at %d of %d", at, len(out))
	}
}

func TestGroupingByAnotherStoresNameIsRunAgain(t *testing.T) {
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		metric := `{}`
		if strings.Contains(r.URL.Query().Get("q"), "by (k8s_namespace_name)") {
			metric = `{"k8s_namespace_name":"depot"}`
		}
		return 200, `{"resultType":"matrix","series":[{"metric":` + metric + `,"points":[[1,"2"]]}],"effectiveQuery":"q","namespaceLabel":"k8s_namespace_name"}`
	})
	out, err := handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": `sum by (namespace) (rate({app="x"}[5m])) / on (namespace) sum by (namespace) (rate({app="y"}[5m]))`}, bearer())
	if err != nil || len(*seen) != 2 || strings.Contains((*seen)[1].URL.Query().Get("q"), "(namespace)") {
		t.Errorf("%v %d %s", err, len(*seen), out)
	}
}

func TestWhatAnEmptyOrUnansweredSecondReadSays(t *testing.T) {
	for _, c := range []struct {
		status int
		says   string
		logql  string
	}{{200, "matches nothing either", `{k8s_namespace_name="depot"}`}, {429, "gave no answer", `{namespace="depot"}`}} {
		n := 0
		fakeK8sService(t, func(r *http.Request) (int, string) {
			if n++; n == 2 && c.status != 200 {
				return c.status, `{"detail":"too many log searches: 20 per minute"}`
			}
			return 200, `{"resultType":"streams","lines":[],"values":[],"effectiveQuery":"q","namespaceLabel":"k8s_namespace_name"}`
		})
		out, err := handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": `{namespace="depot"}`}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		m := decode(t, out)
		if note, _ := m["namespace_label_note"].(string); !strings.Contains(note, c.says) || m["logql"] != c.logql {
			t.Errorf("%d: %s", c.status, out)
		}
	}
}

func TestAnotherStoresNameIsSaidWhereItStillAnswers(t *testing.T) {
	for query, said := range map[string]bool{
		`{namespace!="kube-system", app="x"}`:                        true,
		`sum(count_over_time({namespace="depot"}[5m])) or vector(0)`: true,
		`absent_over_time({namespace="depot"}[5m])`:                  true,
		`{namespace="depot"}`:                                        false,
		`{k8s_namespace_name!="kube-system"}`:                        false,
	} {
		seen := fakeK8sService(t, func(*http.Request) (int, string) {
			return 200, `{"resultType":"streams","lines":[{"line":"a line"}],"effectiveQuery":"q","namespaceLabel":"k8s_namespace_name"}`
		})
		out, err := handleLokiQuery(ctxFor("c1"), map[string]interface{}{"logql": query}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		if note, _ := decode(t, out)["namespace_label_note"].(string); (note != "") != said || len(*seen) != 1 {
			t.Errorf("%s: %d reads, %q", query, len(*seen), note)
		}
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
