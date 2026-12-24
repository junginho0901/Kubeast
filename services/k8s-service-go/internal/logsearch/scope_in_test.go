package logsearch

import (
	"strconv"
	"strings"
	"testing"

	"github.com/prometheus/prometheus/model/labels"
)

// A read held to a grant's namespaces starts from the cluster's matcher, the namespace label's (= for one, =~ for
// more), and the hidden namespace's; a read of one namespace or of every namespace is scope's, as before.
func TestAReadHeldToNamespacesStartsFromTheirMatcher(t *testing.T) {
	c := Config{Labels: Labels{Cluster: "k8s_cluster_name", Namespace: "k8s_namespace_name"}}
	text := func(m []Matcher) string { return string(appendMatchers(nil, m)) }
	for _, tc := range []struct {
		namespace string
		names     []string
		hidden    string
		want      string
	}{
		{"", []string{"web", "apps"}, "", `k8s_cluster_name="kubeast", k8s_namespace_name=~"apps|web"`},
		{"", []string{"apps"}, "node-shells", `k8s_cluster_name="kubeast", k8s_namespace_name="apps", k8s_namespace_name!="node-shells"`},
		{"", nil, "", text(c.scope("kubeast", "", ""))},
		{"db", []string{"apps"}, "", text(c.scope("kubeast", "db", ""))},
		{"", []string{"a.b", "c"}, "", `k8s_cluster_name="kubeast", k8s_namespace_name=~"a\\.b|c"`},
	} {
		if got := text(c.scopeIn("kubeast", tc.namespace, tc.names, tc.hidden)); got != tc.want {
			t.Errorf("%q %v: %s, want %s", tc.namespace, tc.names, got, tc.want)
		}
	}
}

// The regex matcher of several namespaces matches exactly those, as the store anchors it (Loki's label matchers are
// Prometheus's): not a name that holds one, not one with more after it, not the alternation's text.
func TestTheNamespacesRegexMatchesThoseNamespacesOnly(t *testing.T) {
	c := Config{Labels: Labels{Namespace: "ns"}}
	m := c.scopeIn("", "", []string{"apps", "web", "a"}, "")
	if len(m) != 1 || !m[0].Regex {
		t.Fatalf("%+v", m)
	}
	value, err := strconv.Unquote(strings.TrimPrefix(string(m[0].appendTo(nil)), "ns=~"))
	if err != nil {
		t.Fatal(err)
	}
	re, err := labels.NewMatcher(labels.MatchRegexp, "ns", value)
	if err != nil {
		t.Fatal(err)
	}
	for ns, want := range map[string]bool{"apps": true, "web": true, "a": true, "": false, "apps2": false, "xapps": false, "ab": false,
		"apps|web": false, "web\n": false, "aa": false, "kube-system": false} {
		if re.Matches(ns) != want {
			t.Errorf("%q: %v, want %v", ns, re.Matches(ns), want)
		}
	}
}

// A query that names every namespace, or one outside the grant, keeps its own matcher beside the grant's: the store
// ANDs them, so it reads the grant's namespaces or nothing. A selector hidden in a string or a comment is no selector.
func TestAQueryHeldToNamespacesCannotWidenThem(t *testing.T) {
	c := Config{Labels: Labels{Cluster: "k8s_cluster_name", Namespace: "k8s_namespace_name"}}
	scope := c.scopeIn("kubeast", "", []string{"apps", "web"}, "")
	added := `k8s_cluster_name="kubeast", k8s_namespace_name=~"apps|web"`
	for in, want := range map[string]string{
		`{k8s_namespace_name=~".+"}`:                   `{` + added + `, k8s_namespace_name=~".+"}`,
		`{k8s_namespace_name="secret-team"} |= "x"`:    `{` + added + `, k8s_namespace_name="secret-team"} |= "x"`,
		`{app="a"} or {k8s_namespace_name!="apps"}`:    `{` + added + `, app="a"} or {` + added + `, k8s_namespace_name!="apps"}`,
		`sum(rate({app="a"} |= "}{" [5m]))`:            `sum(rate({` + added + `, app="a"} |= "}{" [5m]))`,
		"{app=\"a\"} # {k8s_namespace_name=\"db\"}":    `{` + added + `, app="a"} # {k8s_namespace_name="db"}`,
		`{app="a", k8s_namespace_name=~"apps|web|db"}`: `{` + added + `, app="a", k8s_namespace_name=~"apps|web|db"}`,
	} {
		got, err := InjectMatchers(in, scope)
		if err != nil || got != want {
			t.Errorf("%s\n got  %s %v\n want %s", in, got, err, want)
		}
	}
}
