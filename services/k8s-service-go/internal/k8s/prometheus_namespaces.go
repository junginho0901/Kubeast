package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/promql/parser"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/promscope"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/readroom"
)

// A read of the metrics store held to namespaces (the dashboards' query pool, for a grant limited to namespaces —
// decision D-2): every query and every match[] the store is sent carries the namespace label's matcher, kept beside
// the query's own matchers on that label (AND). The store's answer is then read from those namespaces' series only,
// whatever the query says: an "or", an "unless", a label rewrite, a regex, {__name__=~…}, a subquery or a value a
// dashboard variable put into the text. The cache key of a read is its path, which holds the query as sent, so a
// scope never reads another's answer from the cache.

type promNamespacesKey struct{}

// promNamespaces is the scope of a read: the namespaces, sorted and each once.
type promNamespaces struct {
	names []string
}

// WithPromNamespaces holds ctx's metrics store reads to names (a grant's namespaces). An empty names refuses every
// read: a scope with no namespace reads nothing, never everything.
func WithPromNamespaces(ctx context.Context, names []string) context.Context {
	seen := map[string]bool{}
	kept := []string{}
	for _, n := range names {
		if !seen[n] {
			seen[n] = true
			kept = append(kept, n)
		}
	}
	sort.Strings(kept)
	return context.WithValue(ctx, promNamespacesKey{}, &promNamespaces{names: kept})
}

// withoutPromNamespaces is ctx with no namespace scope.
func withoutPromNamespaces(ctx context.Context) context.Context {
	return context.WithValue(ctx, promNamespacesKey{}, (*promNamespaces)(nil))
}

// A ctx that no one set a scope on takes the signed-in caller's grant (promGrantNamespaces); withoutPromNamespaces sets
// an empty one, which narrows nothing.
func promNamespacesOf(ctx context.Context) (*promNamespaces, bool) {
	if ns, set := ctx.Value(promNamespacesKey{}).(*promNamespaces); set {
		return ns, ns != nil
	}
	if names := promGrantNamespaces(ctx); len(names) > 0 {
		return &promNamespaces{names: names}, true
	}
	return nil, false
}

// ErrNoNamespaces is a read held to no namespace.
var ErrNoNamespaces = errors.New("the read is held to namespaces and has none")

// matchers are the scope's matchers, each kept beside the query's own: namespace="a" for one namespace and
// namespace=~"a|b" for more on PrometheusNamespaceLabelName, and with PrometheusExportedNamespaceLabelName set
// exported_namespace=~"a|" (or "a|b|") too, which a series without that label passes.
func (ns *promNamespaces) matchers() ([]*labels.Matcher, error) {
	if ns == nil || len(ns.names) == 0 {
		return nil, ErrNoNamespaces
	}
	m, err := promscope.OneOf(PrometheusNamespaceLabelName(), ns.names, false)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadQuery, err)
	}
	out := []*labels.Matcher{m}
	if exported := PrometheusExportedNamespaceLabelName(); exported != "" {
		em, err := promscope.OneOf(exported, ns.names, true)
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrBadQuery, err)
		}
		out = append(out, em)
	}
	return out, nil
}

// PrometheusNamespaceLabelName is the label the metrics store keeps a series' namespace in
// (PROMETHEUS_NAMESPACE_LABEL, chart features.prometheus.namespaceLabel, default "namespace" — kube-state-metrics' and
// cAdvisor's; a store fed by an OpenTelemetry collector may use k8s_namespace_name).
func PrometheusNamespaceLabelName() string {
	if v := strings.TrimSpace(os.Getenv("PROMETHEUS_NAMESPACE_LABEL")); v != "" {
		return v
	}
	return "namespace"
}

// PrometheusExportedNamespaceLabelName is the label a collector scraped with honor_labels: false keeps the object's
// namespace in (PROMETHEUS_EXPORTED_NAMESPACE_LABEL, chart features.prometheus.exportedNamespaceLabel, empty by
// default: none). Such a collector's series (ingress-nginx' requests, a kube-state-metrics without honorLabels) carry
// the collector's own namespace in the namespace label, so a grant of the collector's namespace would read every
// namespace's objects through them; with this label named, a read held to namespaces also keeps to the series whose
// exported namespace is one of them or that have none.
func PrometheusExportedNamespaceLabelName() string {
	v := strings.TrimSpace(os.Getenv("PROMETHEUS_EXPORTED_NAMESPACE_LABEL"))
	if v == PrometheusNamespaceLabelName() {
		return ""
	}
	return v
}

// promOutOfScopeNames is how many of a query's metric names the out-of-scope probe asks about.
const promOutOfScopeNames = 5

// QueryMetricNames are the metric names query's selectors name (name{…} or {__name__="name"}), sorted, each once,
// at most promOutOfScopeNames; none for a query that does not parse. A value of __name__ that is not a metric name of
// Prometheus's classic grammar (promscope.MetricName: a UTF-8 name, or a selector written into the value) is left out:
// these names are what PrometheusLacksNamespace builds a selector of.
func QueryMetricNames(query string) []string {
	expr, err := promParser.ParseExpr(query)
	if err != nil {
		return nil
	}
	seen := map[string]bool{}
	parser.Inspect(expr, func(node parser.Node, _ []parser.Node) error {
		vs, ok := node.(*parser.VectorSelector)
		if !ok {
			return nil
		}
		for _, m := range vs.LabelMatchers {
			if m.Name == labels.MetricName && m.Type == labels.MatchEqual && promscope.MetricName.MatchString(m.Value) {
				seen[m.Value] = true
			}
		}
		return nil
	})
	names := make([]string, 0, len(seen))
	for n := range seen {
		names = append(names, n)
	}
	sort.Strings(names)
	if len(names) > promOutOfScopeNames {
		names = names[:promOutOfScopeNames]
	}
	return names
}

// PrometheusLacksNamespace says whether the series of metric name in this cluster's store of the last hour carry no
// namespace label (a node's, the API server's): a read held to namespaces gets them empty whatever namespace it names,
// which the panel says instead of "no data". known is false when the store could not be asked or name is not a metric
// name. The store is asked for the label names of one selector built here, {__name__="name"} (with a shared store's
// cluster matcher), never text of the query and without the namespace scope: the answer is a fact of the cluster's
// series of that name, the same for every person who asks, and it holds no value of any series. A name with no series
// at all and a name some namespace's series carry both answer false, so the answer does not tell whether another
// namespace has a metric.
func (s *Service) PrometheusLacksNamespace(ctx context.Context, name string) (lacks, known bool) {
	src := s.getPromSource(ctx)
	if src == nil || !promscope.MetricName.MatchString(name) {
		return false, false
	}
	ms := []*labels.Matcher{labels.MustNewMatcher(labels.MatchEqual, labels.MetricName, name)}
	if src.ext != nil && src.ext.labelValue != "" {
		ms = append(ms, labels.MustNewMatcher(labels.MatchEqual, src.ext.clusterLabelName(), src.ext.labelValue))
	}
	match := (&parser.VectorSelector{Name: name, LabelMatchers: ms}).String()
	end := exploreEnd(time.Now())
	// read without room: it is asked after an answer that holds nothing, its own answer is one name's labels, and waiting
	// for the large reads would leave the panel saying "no data"
	data, err := s.promGetData(WithReadRoom(readroom.With(withoutPromNamespaces(ctx), nil), nil), src, "/api/v1/labels?"+windowParamsBetween(match, end.Add(-exploreWindow), end, 0).Encode())
	if err != nil {
		return false, false
	}
	var have []string
	if json.Unmarshal(data, &have) != nil {
		return false, false
	}
	if len(have) == 0 {
		return false, true
	}
	label := PrometheusNamespaceLabelName()
	for _, l := range have {
		if l == label {
			return false, true
		}
	}
	return true, true
}
