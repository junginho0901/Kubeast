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
