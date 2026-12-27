package k8s

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/promql/parser"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// injectNamespaces and namespaceMatcher are 0.8.4's names for what 0.9.0 does with the scope of a ctx.
func injectNamespaces(query string, names []string) (string, error) {
	return (&promSource{}).scoped(WithPromNamespaces(context.Background(), names), query)
}

func namespaceMatcher(names []string) (*labels.Matcher, error) {
	ns, _ := promNamespacesOf(WithPromNamespaces(context.Background(), names))
	ms, err := ns.matchers()
	if err != nil {
		return nil, err
	}
	return ms[0], nil
}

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
				if m.Name == PrometheusNamespaceLabelName() {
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
		`a unless b`,
		`topk(scalar(x), y)`,
		`absent_over_time(up[5m])`,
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
	for _, v := range []string{"other", "shop", "", "x"} {
		if ms[0].Matches(v) && ms[1].Matches(v) {
			t.Fatalf("a series of namespace %q satisfies both matchers", v)
		}
	}
}

// Namespace names are matched whole and literally: a grant to "a-b" does not reach "axb", "a" does not reach "ab".
func TestNamespaceMatcherIsLiteralAndAnchored(t *testing.T) {
	m, err := namespaceMatcher([]string{"a-b", "web"})
	if err != nil {
		t.Fatal(err)
	}
	for ns, want := range map[string]bool{"a-b": true, "web": true, "axb": false, "a": false, "webx": false, "xweb": false, "": false} {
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
	src := &promSource{ext: &promExternal{labelValue: "alpha"}}
	shop := WithPromNamespaces(context.Background(), []string{"shop"})
	got, err := src.scoped(shop, `up`)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(got, `cluster="alpha"`) || !strings.Contains(got, `namespace="shop"`) {
		t.Fatalf("%s", got)
	}
	whole := &promSource{ext: &promExternal{labelValue: "alpha"}}
	if got, _ := whole.scoped(context.Background(), `up`); strings.Contains(got, "namespace") {
		t.Fatalf("a grant of the whole cluster was narrowed: %s", got)
	}
	if got, err := (&promSource{}).scoped(context.Background(), `not promql (`); err != nil || got != `not promql (` {
		t.Fatalf("no scope must leave the query alone: %q %v", got, err)
	}
}

// The metric names and label values are read through a match[] that holds the grant, also when the caller gave none.
func TestMatchParamHoldsTheGrantWithoutASelector(t *testing.T) {
	src := &promSource{}
	ctx := WithPromNamespaces(context.Background(), []string{"shop", "cart"})
	got, err := src.matchParam(ctx, "")
	if err != nil || !strings.Contains(got, "namespace=~") || !strings.Contains(got, "cart|shop") {
		t.Fatalf("%q %v", got, err)
	}
	got, err = src.matchParam(ctx, `kube_pod_info{namespace="other"}`)
	if err != nil || !strings.Contains(got, `namespace=~"cart|shop"`) || !strings.Contains(got, `namespace="other"`) {
		t.Fatalf("%q %v", got, err)
	}
	if _, err := src.matchParam(ctx, `sum(up)`); err == nil {
		t.Fatal("an expression is not a series selector")
	}
	shared := &promSource{ext: &promExternal{labelValue: "alpha"}}
	if got, _ := shared.matchParam(WithPromNamespaces(context.Background(), []string{"shop"}), ""); !strings.Contains(got, `cluster="alpha"`) || !strings.Contains(got, `namespace="shop"`) {
		t.Fatalf("%q", got)
	}
	if got, _ := (&promSource{}).matchParam(context.Background(), ""); got != "" {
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

// What the store is asked, through the service layer, for a caller of each kind.
const nsHostile = `up{namespace="other"} or {__name__=~".+"}`

var nsGrant = []string{"shop", "cart"}

func nsStore() *fakeStore {
	return &fakeStore{paths: map[string]string{
		"/api/v1/query":                  `{"resultType":"vector","result":[]}`,
		"/api/v1/query_range":            `{"resultType":"matrix","result":[]}`,
		"/api/v1/label/__name__/values":  `["up"]`,
		"/api/v1/labels":                 `["namespace"]`,
		"/api/v1/label/namespace/values": `["shop"]`,
		"/api/v1/metadata":               `{}`,
	}}
}

func nsCtx(grant bool) context.Context {
	p := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"*": {"resource.pod.read"}}}
	if grant {
		p.Namespaces = map[string][]string{"default": nsGrant}
	}
	// no cluster in the context: the default bundle, whose grant key is "default"
	return auth.WithPayload(context.Background(), p)
}

func allSelectorsHoldTheGrant(t *testing.T, what, q string) {
	t.Helper()
	sels := selectorsOf(t, q)
	if len(sels) == 0 {
		t.Fatalf("%s: no selector in %q", what, q)
	}
	for i, ms := range sels {
		if !hasGrant(ms, nsGrant) {
			t.Errorf("%s: selector %d of %q has no grant matcher: %v", what, i, q, ms)
		}
	}
}

// Four reads of a limited caller, with the switch on, send the store a query or match[] whose every selector holds the
// grant's matcher.
func TestLimitedCallerReadsSendTheStoreOnlyNarrowedSelectors(t *testing.T) {
	t.Setenv("PROMETHEUS_NAMESPACE_SCOPED_READS", "true")
	ctx := nsCtx(true)
	f := nsStore()
	s := storeService(t, f, "")
	if _, err := s.PrometheusInstantCut(ctx, nsHostile, time.Time{}, false, 10); err != nil {
		t.Fatal(err)
	}
	allSelectorsHoldTheGrant(t, "query", f.last("/api/v1/query").Get("query"))
	now := time.Now()
	if _, err := s.PrometheusQueryRangeCut(ctx, nsHostile, now.Add(-time.Hour), now, 60, 10); err != nil {
		t.Fatal(err)
	}
	allSelectorsHoldTheGrant(t, "query_range", f.last("/api/v1/query_range").Get("query"))
	if _, _, err := s.PrometheusMetricNames(ctx, "", 10); err != nil {
		t.Fatal(err)
	}
	allSelectorsHoldTheGrant(t, "metrics", f.last("/api/v1/label/__name__/values").Get("match[]"))
	if _, err := s.PrometheusLabels(ctx, "namespace", `up{namespace="other"}`, time.Hour, 10); err != nil {
		t.Fatal(err)
	}
	allSelectorsHoldTheGrant(t, "labels", f.last("/api/v1/label/namespace/values").Get("match[]"))
	if _, err := s.PrometheusLabels(ctx, "", "", time.Hour, 10); err != nil {
		t.Fatal(err)
	}
	allSelectorsHoldTheGrant(t, "label names", f.last("/api/v1/labels").Get("match[]"))
}

// A caller whose grant spans the cluster is sent on as written, byte for byte.
func TestWholeClusterCallerReadsAreSentAsWritten(t *testing.T) {
	t.Setenv("PROMETHEUS_NAMESPACE_SCOPED_READS", "true")
	ctx := nsCtx(false)
	f := nsStore()
	s := storeService(t, f, "")
	if _, err := s.PrometheusInstantCut(ctx, nsHostile, time.Time{}, false, 10); err != nil {
		t.Fatal(err)
	}
	if got := f.first("/api/v1/query").Get("query"); got != nsHostile {
		t.Fatalf("query changed: %q", got)
	}
	now := time.Now()
	if _, err := s.PrometheusQueryRangeCut(ctx, nsHostile, now.Add(-time.Hour), now, 60, 10); err != nil {
		t.Fatal(err)
	}
	if got := f.last("/api/v1/query_range").Get("query"); got != nsHostile {
		t.Fatalf("query_range changed: %q", got)
	}
	if _, _, err := s.PrometheusMetricNames(ctx, "", 10); err != nil {
		t.Fatal(err)
	}
	if q := f.last("/api/v1/label/__name__/values"); q == nil || q.Has("match[]") {
		t.Fatalf("the store must be asked, without a match[]: %v", q)
	}
}

// A query that does not parse never reaches the store for a limited caller.
func TestLimitedCallerWithAnUnparseableQueryAsksTheStoreNothing(t *testing.T) {
	t.Setenv("PROMETHEUS_NAMESPACE_SCOPED_READS", "true")
	ctx := nsCtx(true)
	f := nsStore()
	s := storeService(t, f, "")
	if _, err := s.PrometheusInstantCut(ctx, `sum(`, time.Time{}, false, 10); !errors.Is(err, ErrBadQuery) {
		t.Fatalf("instant: %v", err)
	}
	now := time.Now()
	if _, err := s.PrometheusQueryRangeCut(ctx, `sum(`, now.Add(-time.Hour), now, 60, 10); !errors.Is(err, ErrBadQuery) {
		t.Fatalf("range: %v", err)
	}
	if _, err := s.PrometheusLabels(ctx, "namespace", `sum(`, time.Hour, 10); err == nil {
		t.Fatal("labels: no error")
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.reqs) != 0 {
		t.Fatalf("the store was asked %d times", len(f.reqs))
	}
}

// With the switch off the service layer does not narrow (the handler refuses the caller before it gets here); on, it does.
func TestSwitchDecidesWhetherTheServiceNarrows(t *testing.T) {
	ctx := nsCtx(true)
	for on, want := range map[string]bool{"": false, "true": true} {
		t.Setenv("PROMETHEUS_NAMESPACE_SCOPED_READS", on)
		f := nsStore()
		s := storeService(t, f, "")
		if _, err := s.PrometheusInstantCut(ctx, "up", time.Time{}, false, 10); err != nil {
			t.Fatal(err)
		}
		if got := strings.Contains(f.last("/api/v1/query").Get("query"), "namespace"); got != want {
			t.Fatalf("switch %q: narrowed = %v", on, got)
		}
	}
}
