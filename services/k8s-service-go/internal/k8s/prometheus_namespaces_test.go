package k8s

import (
	"context"
	"errors"
	"math/rand"
	"strings"
	"testing"

	"github.com/prometheus/prometheus/model/labels"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/promscope/promscopetest"
)

// scopedQuery is query as a read held to names sends it, on a store with cluster label value "beta" (shared) or none.
func scopedQuery(t *testing.T, shared bool, names []string, query string) (string, error) {
	t.Helper()
	src := &promSource{proxy: &promServiceInfo{}}
	if shared {
		src = &promSource{ext: &promExternal{baseURL: "x", labelValue: "beta"}}
	}
	return src.scoped(WithPromNamespaces(context.Background(), names), query)
}

// norm is query as the printer writes it.
func norm(t *testing.T, query string) string {
	t.Helper()
	e, err := promParser.ParseExpr(query)
	if err != nil {
		t.Fatalf("%s: %v", query, err)
	}
	return e.String()
}

// The namespace matcher goes into every selector and is kept beside the query's own matchers on the label (AND), where
// the cluster matcher replaces the query's own: a query naming another namespace, a regex, a negation or every metric
// reads nothing past the grant.
func TestTheNamespaceMatcherGoesIntoEverySelectorBesideTheQuerysOwn(t *testing.T) {
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_NAMESPACE_LABEL", "")
	one, two := []string{"a"}, []string{"b", "a", "a"}
	cases := []struct {
		names  []string
		shared bool
		in     string
		want   string
	}{
		{one, false, `up`, `up{namespace="a"}`},
		{two, false, `up`, `up{namespace=~"a|b"}`},
		{one, true, `up`, `up{cluster="beta",namespace="a"}`},
		{one, true, `up{cluster="other",namespace="b"}`, `up{namespace="b",cluster="beta",namespace="a"}`},
		{one, false, `up{namespace=~".*"}`, `up{namespace=~".*",namespace="a"}`},
		{one, false, `up{namespace!="a"}`, `up{namespace!="a",namespace="a"}`},
		{one, false, `{__name__=~".+"}`, `{__name__=~".+",namespace="a"}`},
		{one, false, `{__name__=~".+", namespace=~"b|c"}`, `{__name__=~".+",namespace=~"b|c",namespace="a"}`},
		{one, false, `up or on() vector(1)`, `up{namespace="a"} or on () vector(1)`},
		{one, false, `up unless up{namespace="b"}`, `up{namespace="a"} unless up{namespace="b",namespace="a"}`},
		{one, false, `label_replace(up{namespace="b"}, "namespace", "a", "", "")`, `label_replace(up{namespace="b",namespace="a"}, "namespace", "a", "", "")`},
		{one, false, `max_over_time(rate(x[1m])[1h:1m] offset 5m)`, `max_over_time(rate(x{namespace="a"}[1m])[1h:1m] offset 5m)`},
		{one, false, `x @ 1700000000 offset -1m`, `x{namespace="a"} @ 1700000000.000 offset -1m`},
		{one, false, `sum by (namespace) (count_values("namespace", up))`, `sum by (namespace) (count_values("namespace", up{namespace="a"}))`},
		{one, false, `absent(nothing{namespace="b"})`, `absent(nothing{namespace="b",namespace="a"})`},
		{one, false, `vector(1) + time()`, `vector(1) + time()`},
		// a dashboard variable's value written into the text: whatever it closes and opens, each selector gets the matcher
		{one, false, `rate(http_requests_total{namespace="x"} or http_requests_total{namespace="b"}[5m])`, ``},
		{one, false, `sum(rate(http_requests_total{namespace="x"}[5m])) or sum(rate(http_requests_total{namespace="b"}[5m]))`, `sum(rate(http_requests_total{namespace="x",namespace="a"}[5m])) or sum(rate(http_requests_total{namespace="b",namespace="a"}[5m]))`},
		{one, false, `up{"namespace"="b"}`, `up{namespace="b",namespace="a"}`},
	}
	for _, c := range cases {
		got, err := scopedQuery(t, c.shared, c.names, c.in)
		if c.want == "" {
			if !errors.Is(err, ErrBadQuery) {
				t.Errorf("%s: want a refusal, got %q %v", c.in, got, err)
			}
			continue
		}
		if err != nil {
			t.Fatalf("%s: %v", c.in, err)
		}
		// the printer sorts a selector's matchers: compare the printed forms
		if want := norm(t, c.want); got != want {
			t.Errorf("%s\n got  %s\n want %s", c.in, got, want)
		}
	}
}

// A scope with no namespace, a name that is not a namespace name, an expression that does not parse and an
// experimental function (info() reads info series of its own) are refused, never sent as they are.
func TestAReadHeldToNamespacesRefusesWhatItCannotHold(t *testing.T) {
	if _, err := scopedQuery(t, false, nil, "up"); !errors.Is(err, ErrNoNamespaces) {
		t.Fatalf("no namespace: %v", err)
	}
	if _, err := scopedQuery(t, false, []string{`a"} or up{x="`}, "up"); !errors.Is(err, ErrBadQuery) {
		t.Fatalf("a name that is no namespace name: %v", err)
	}
	for _, q := range []string{`sum(`, `info(up, {k8s_cluster_name=~".+"})`, `rate(up)`, `WITH (x = up) x`, `{__name__=~".*"}`} {
		if got, err := scopedQuery(t, false, []string{"a"}, q); !errors.Is(err, ErrBadQuery) {
			t.Errorf("%s: want a refusal, got %q %v", q, got, err)
		}
	}
}

// The label name is the store's (PROMETHEUS_NAMESPACE_LABEL).
func TestTheNamespaceLabelIsTheStores(t *testing.T) {
	t.Setenv("PROMETHEUS_NAMESPACE_LABEL", "k8s_namespace_name")
	got, err := scopedQuery(t, false, []string{"a"}, `up{namespace="b"}`)
	if err != nil || got != `up{k8s_namespace_name="a",namespace="b"}` {
		t.Fatalf("got %q %v", got, err)
	}
}

// A find call (label names, values, metric names) held to namespaces always sends a match[]: the scope's matchers
// alone, or the caller's selector with them.
func TestAFindCallHeldToNamespacesAlwaysSendsItsMatch(t *testing.T) {
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_NAMESPACE_LABEL", "")
	ctx := WithPromNamespaces(context.Background(), []string{"web", "api"})
	proxy := &promSource{proxy: &promServiceInfo{}}
	shared := &promSource{ext: &promExternal{baseURL: "x", labelValue: "beta"}}
	for _, c := range []struct {
		src       *promSource
		ctx       context.Context
		sel, want string
	}{
		{proxy, context.Background(), "", ""},
		{shared, context.Background(), "", `{cluster="beta"}`},
		{proxy, ctx, "", `{namespace=~"api|web"}`},
		{shared, ctx, "", `{cluster="beta",namespace=~"api|web"}`},
		{shared, ctx, `up{namespace="db"}`, `up{cluster="beta",namespace="db",namespace=~"api|web"}`},
	} {
		got, err := c.src.matchParam(c.ctx, c.sel)
		if err != nil || got != c.want {
			t.Errorf("%q: got %q %v, want %q", c.sel, got, err, c.want)
		}
	}
}

func TestQueryMetricNames(t *testing.T) {
	got := QueryMetricNames(`sum(rate(b_total[5m])) / on() group_left sum(a) + {__name__="c"} + {__name__=~"d.*"} + a`)
	if strings.Join(got, ",") != "a,b_total,c" {
		t.Fatalf("got %v", got)
	}
	if QueryMetricNames(`sum(`) != nil {
		t.Fatal("a query that does not parse names nothing")
	}
	many := QueryMetricNames(`m1 + m2 + m3 + m4 + m5 + m6 + m7`)
	if len(many) != promOutOfScopeNames {
		t.Fatalf("at most %d, got %v", promOutOfScopeNames, many)
	}
	// a __name__ value that is not a metric name of the classic grammar is no name to probe: a selector written into
	// the value (the review of 12-04, H1), a UTF-8 name, an empty one
	for _, q := range []string{
		`{__name__="{__name__=~\"node_cpu_seconds_total|secret_total\", namespace=~\"|b\", token=~\"|x.*\"}"}`,
		`{"my.metric"}`, `{__name__="a b"}`, `{__name__="1x"}`, `{__name__=""}`, `{__name__="up{namespace=\"b\"}"}`,
	} {
		if got := QueryMetricNames(q); len(got) != 0 {
			t.Errorf("%s names %v", q, got)
		}
	}
}

// With PROMETHEUS_EXPORTED_NAMESPACE_LABEL set a read held to namespaces keeps a second matcher beside the first: the
// exported namespace one of the grant's or none, so a collector's series of another namespace's objects is not read
// through a grant of the collector's namespace. A find call sends both. The label named as the namespace label is none.
func TestTheExportedNamespaceMatcherGoesBesideTheNamespaceOne(t *testing.T) {
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_NAMESPACE_LABEL", "")
	t.Setenv("PROMETHEUS_EXPORTED_NAMESPACE_LABEL", "exported_namespace")
	for _, c := range []struct {
		names []string
		in    string
		want  string
	}{
		{[]string{"ingress-nginx"}, `sum by (exported_namespace) (nginx_ingress_controller_requests{exported_namespace="shop"})`,
			`sum by (exported_namespace) (nginx_ingress_controller_requests{exported_namespace="shop",namespace="ingress-nginx",exported_namespace=~"ingress-nginx|"})`},
		{[]string{"a", "b"}, `up`, `up{namespace=~"a|b",exported_namespace=~"a|b|"}`},
	} {
		got, err := scopedQuery(t, false, c.names, c.in)
		if err != nil || got != norm(t, c.want) {
			t.Errorf("%s\n got  %s %v\n want %s", c.in, got, err, norm(t, c.want))
		}
	}
	m, err := (&promSource{proxy: &promServiceInfo{}}).matchParam(WithPromNamespaces(context.Background(), []string{"a"}), "")
	if err != nil || m != `{exported_namespace=~"a|",namespace="a"}` {
		t.Fatalf("match[] %q %v", m, err)
	}
	t.Setenv("PROMETHEUS_EXPORTED_NAMESPACE_LABEL", "namespace")
	if got, _ := scopedQuery(t, false, []string{"a"}, `up`); got != `up{namespace="a"}` {
		t.Fatalf("the namespace label named twice: %s", got)
	}
}

// heldEverywhere says whether every selector of query (as the store reads it) has want among its matchers.
func heldEverywhere(t *testing.T, query string, want *labels.Matcher) bool {
	t.Helper()
	held, err := promscopetest.HeldEverywhere(query, want)
	if err != nil {
		t.Fatalf("the scoped query does not parse: %s: %v", query, err)
	}
	return held
}

// Every selector of every query held to namespaces has the matcher, whatever the query: the widening queries and 3 000
// random ones, held to one namespace and to two, on a store with a cluster label and without. The matcher of the
// cluster is there too on the shared store, and the query as sent parses. (The answers themselves are compared over
// Prometheus's own engine in the module internal/promscope/oracle.)
func TestEverySelectorOfAReadHeldToNamespacesHasTheMatcher(t *testing.T) {
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_NAMESPACE_LABEL", "")
	r := rand.New(rand.NewSource(20261203))
	queries := append([]string(nil), promscopetest.WideningQueries...)
	for i := 0; i < 3000; i++ {
		queries = append(queries, promscopetest.GenQuery(r, 1+r.Intn(3)))
	}
	cluster := labels.MustNewMatcher(labels.MatchEqual, "cluster", "beta")
	for _, names := range [][]string{{"a"}, {"c", "a"}} {
		ms, err := (&promNamespaces{names: []string{"a", "c"}[:len(names)]}).matchers()
		if err != nil {
			t.Fatal(err)
		}
		want := ms[0]
		for _, shared := range []bool{false, true} {
			checked := 0
			for _, q := range queries {
				sent, err := scopedQuery(t, shared, names, q)
				if err != nil {
					if !errors.Is(err, ErrBadQuery) {
						t.Fatalf("%s: a refusal that is not a bad query: %v", q, err)
					}
					continue
				}
				checked++
				if !heldEverywhere(t, sent, want) || (shared && !heldEverywhere(t, sent, cluster)) {
					t.Fatalf("%v shared %v: a selector without the matcher: %s → %s", names, shared, q, sent)
				}
			}
			if checked < 2000 {
				t.Fatalf("%v: only %d of %d queries parsed", names, checked, len(queries))
			}
		}
	}
}

// A read with no scope sends what it sent before (the cluster's matcher only, or nothing): injectMatcher is
// injectMatchers with one replacing matcher.
func TestAReadWithoutAScopeIsAsBefore(t *testing.T) {
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	shared := &promSource{ext: &promExternal{baseURL: "x", labelValue: "beta"}}
	for _, q := range promscopetest.WideningQueries {
		got, err := shared.scoped(context.Background(), q)
		want, werr := injectMatcher(q, "cluster", "beta")
		if got != want || (err == nil) != (werr == nil) {
			t.Fatalf("%s: %q %v, injectMatcher %q %v", q, got, err, want, werr)
		}
		if got, _ := (&promSource{proxy: &promServiceInfo{}}).scoped(context.Background(), q); got != q {
			t.Fatalf("%s: a proxy read without a scope sends %q", q, got)
		}
		if got, _ := shared.scoped(withoutPromNamespaces(WithPromNamespaces(context.Background(), []string{"a"})), q); got != want {
			t.Fatalf("%s: withoutPromNamespaces sends %q", q, got)
		}
	}
}
