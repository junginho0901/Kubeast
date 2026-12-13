package k8s

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/promql/parser"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// selectorsOf is every vector selector of a query with its matchers on the namespace label, as the store would read them.
func selectorsOf(t *testing.T, query string) [][]*labels.Matcher {
	t.Helper()
	expr, err := promParser.ParseExpr(query)
	if err != nil {
		t.Fatalf("%s: %v", query, err)
	}
	var out [][]*labels.Matcher
	parser.Inspect(expr, func(n parser.Node, _ []parser.Node) error {
		if vs, ok := n.(*parser.VectorSelector); ok {
			var ns []*labels.Matcher
			for _, m := range vs.LabelMatchers {
				if m.Name == promNamespaceLabel {
					ns = append(ns, m)
				}
			}
			out = append(out, ns)
		}
		return nil
	})
	return out
}

// Every selector of the rewritten query carries the grant's matcher, wherever it stands in the expression, and the
// rewritten query selects no series a series of another namespace could satisfy.
func TestInjectNamespacesReachesEverySelector(t *testing.T) {
	grant := []string{"shop", "cart"}
	queries := []string{
		`up`,
		`sum(rate(container_cpu_usage_seconds_total[5m])) by (pod)`,
		`a / on(pod) b`,
		`max_over_time(rate(x[1m])[1h:1m])`,
		`x offset 5m`,
		`x @ 1700000000`,
		`{__name__=~".+"}`,
		`count({__name__=~"kube_.*"})`,
		`label_replace(up, "namespace", "shop", "", "")`,
		`absent(up) or vector(1)`,
		`up and ignoring(namespace) kube_pod_info`,
		`sum by (namespace) (topk(5, up))`,
		`scalar(sum(up)) * on() group_left() up`,
		`x{namespace="other"}`,
		`x{namespace!="shop"}`,
		`x{namespace=~".*"}`,
		`x{namespace=""}`,
	}
	for _, q := range queries {
		got, err := injectNamespaces(q, grant)
		if err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		for i, ms := range selectorsOf(t, got) {
			if !hasGrant(ms, grant) {
				t.Errorf("%s -> %s: selector %d has no matcher of the grant: %v", q, got, i, ms)
			}
		}
	}
	// a number of selectors equal to the original's: nothing was dropped or added besides the matcher
	for _, q := range queries {
		got, _ := injectNamespaces(q, grant)
		if len(selectorsOf(t, got)) != len(selectorsOf(t, q)) {
			t.Errorf("%s: selector count changed in %s", q, got)
		}
	}
}

func hasGrant(ms []*labels.Matcher, grant []string) bool {
	want, _ := namespaceMatcher(grant)
	for _, m := range ms {
		if m.Type == want.Type && m.Value == want.Value {
			return true
		}
	}
	return false
}

// The grant matcher stands beside what the query asks for, never in its place: a namespace outside the grant selects
// nothing, because both matchers must hold.
func TestInjectedNamespaceMatcherIsAnIntersection(t *testing.T) {
	got, err := injectNamespaces(`x{namespace="other"}`, []string{"shop"})
	if err != nil {
		t.Fatal(err)
	}
	ms := selectorsOf(t, got)[0]
	if len(ms) != 2 {
		t.Fatalf("%s: %v", got, ms)
	}
	for _, v := range []string{"other", "shop"} {
		found := false
		for _, m := range ms {
			found = found || m.Value == v
		}
		if !found {
			t.Errorf("%s lost the matcher for %q", got, v)
		}
	}
	// no series can satisfy namespace="other" and namespace="shop" at once
	if ms[0].Matches("shop") && ms[1].Matches("shop") && ms[0].Matches("other") && ms[1].Matches("other") {
		t.Fatal("a series of either namespace satisfies both")
	}
}

// Namespace names are matched whole and literally: a grant to "a.b" does not reach "axb", "a" does not reach "ab".
func TestNamespaceMatcherIsLiteralAndAnchored(t *testing.T) {
	m, err := namespaceMatcher([]string{"a.b", "web"})
	if err != nil {
		t.Fatal(err)
	}
	for ns, want := range map[string]bool{"a.b": true, "web": true, "axb": false, "a": false, "webx": false, "xweb": false, "": false} {
		if m.Matches(ns) != want {
			t.Errorf("%q matches = %v", ns, !want)
		}
	}
	one, _ := namespaceMatcher([]string{"web"})
	if one.Type != labels.MatchEqual {
		t.Fatalf("one namespace: type %v", one.Type)
	}
}

// A query that is not PromQL, or that this parser does not take, is refused whole and never sent on as written.
func TestInjectNamespacesRefusesWhatItCannotRead(t *testing.T) {
	for _, q := range []string{`sum(`, `info(up)`, ``, `up{`} {
		got, err := injectNamespaces(q, []string{"shop"})
		if !errors.Is(err, ErrBadQuery) {
			t.Errorf("%q: err = %v, got %q", q, err, got)
		}
	}
}

func TestScopedAddsTheGrantAfterTheClusterLabel(t *testing.T) {
	src := &promSource{ext: &promExternal{labelValue: "alpha"}, namespaces: []string{"shop"}}
	got, err := src.scoped(`up`)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(got, `cluster="alpha"`) || !strings.Contains(got, `namespace="shop"`) {
		t.Fatalf("%s", got)
	}
	whole := &promSource{ext: &promExternal{labelValue: "alpha"}}
	if got, _ := whole.scoped(`up`); strings.Contains(got, "namespace") {
		t.Fatalf("a grant of the whole cluster was narrowed: %s", got)
	}
	if got, err := (&promSource{}).scoped(`not promql (`); err != nil || got != `not promql (` {
		t.Fatalf("no scope must leave the query alone: %q %v", got, err)
	}
}

// The metric names and label values are read through a match[] that holds the grant, also when the caller gave none.
func TestMatchParamHoldsTheGrantWithoutASelector(t *testing.T) {
	src := &promSource{namespaces: []string{"shop", "cart"}}
	got, err := src.matchParam("")
	if err != nil || !strings.Contains(got, "namespace=~") || !strings.Contains(got, "shop|cart") {
		t.Fatalf("%q %v", got, err)
	}
	got, err = src.matchParam(`kube_pod_info{namespace="other"}`)
	if err != nil || !strings.Contains(got, `namespace=~"shop|cart"`) || !strings.Contains(got, `namespace="other"`) {
		t.Fatalf("%q %v", got, err)
	}
	if _, err := src.matchParam(`sum(up)`); err == nil {
		t.Fatal("an expression is not a series selector")
	}
	shared := &promSource{ext: &promExternal{labelValue: "alpha"}, namespaces: []string{"shop"}}
	if got, _ := shared.matchParam(""); !strings.Contains(got, `cluster="alpha"`) || !strings.Contains(got, `namespace="shop"`) {
		t.Fatalf("%q", got)
	}
	if got, _ := (&promSource{}).matchParam(""); got != "" {
		t.Fatalf("no scope, no store label: %q", got)
	}
}

// promGrantNamespaces: only with the switch, only for a grant limited to namespaces on the request's cluster.
func TestCallerNamespacesNeedsTheSwitchAndALimitedGrant(t *testing.T) {
	limited := auth.TokenPayload{UserID: "u", Namespaces: map[string][]string{"self": {"shop"}}}
	ctx := cluster.WithID(auth.WithPayload(context.Background(), limited), "self")
	t.Setenv("PROMETHEUS_NAMESPACE_SCOPED_READS", "")
	if promGrantNamespaces(ctx) != nil {
		t.Fatal("switch off: the grant was applied")
	}
	t.Setenv("PROMETHEUS_NAMESPACE_SCOPED_READS", "true")
	if got := promGrantNamespaces(ctx); len(got) != 1 || got[0] != "shop" {
		t.Fatalf("limited grant: %v", got)
	}
	other := cluster.WithID(auth.WithPayload(context.Background(), limited), "elsewhere")
	if promGrantNamespaces(other) != nil {
		t.Fatal("a grant on another cluster narrowed this one")
	}
	whole := cluster.WithID(auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "a"}), "self")
	if promGrantNamespaces(whole) != nil {
		t.Fatal("a grant of the whole cluster was narrowed")
	}
	if promGrantNamespaces(cluster.WithID(context.Background(), "self")) != nil {
		t.Fatal("a read with no caller was narrowed")
	}
}
