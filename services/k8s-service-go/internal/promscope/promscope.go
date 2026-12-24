// Package promscope holds a PromQL query to the matchers of a scope: a cluster's on a store shared by several, and a
// grant's namespaces on the dashboards' query pool (decision D-2). The matchers go into every vector selector of the
// parsed expression, so functions, aggregations, binary expressions, ranges, subqueries, offsets and @ keep their shape
// and the store reads no series a selector of the rewritten query would not match. It depends on Prometheus's parser
// alone; services/k8s-service-go/internal/promscope/oracle (a module of its own, tests only) runs the rewritten queries
// on Prometheus's engine.
package promscope

import (
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/promql/parser"
)

// Parser is the parser a query is read with: Prometheus's options off, so its experimental functions (info(), which
// reads info series of its own) and binary operator fills are refused.
var Parser = parser.NewParser(parser.Options{})

// Matcher is one matcher Inject adds to every vector selector. Keep says what becomes of a matcher of the same name the
// selector already has: false replaces it (the cluster label: a query naming another cluster reads this one), true
// keeps it beside the added one, and the store ANDs the two (the namespace label: a panel's own namespace="b" reads
// nothing for a person held to a, where replacing it would put a's series under b's title).
type Matcher struct {
	M    *labels.Matcher
	Keep bool
}

// Inject adds each of add to every vector selector of query, in their order after the selector's own, and gives the
// expression as Prometheus's printer writes it. A query the parser does not read is returned unchanged with the
// parser's error.
func Inject(query string, add []Matcher) (string, error) {
	expr, err := Parser.ParseExpr(query)
	if err != nil {
		return query, err
	}
	replaced := map[string]bool{}
	for _, a := range add {
		if !a.Keep {
			replaced[a.M.Name] = true
		}
	}
	parser.Inspect(expr, func(node parser.Node, _ []parser.Node) error {
		vs, ok := node.(*parser.VectorSelector)
		if !ok {
			return nil
		}
		kept := make([]*labels.Matcher, 0, len(vs.LabelMatchers)+len(add))
		for _, lm := range vs.LabelMatchers {
			if !replaced[lm.Name] {
				kept = append(kept, lm)
			}
		}
		for _, a := range add {
			kept = append(kept, a.M)
		}
		vs.LabelMatchers = kept
		return nil
	})
	return expr.String(), nil
}

// NamespaceName is a Kubernetes namespace name (RFC 1123 label): what a grant can hold.
var NamespaceName = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$`)

// ErrNotANamespace is a value of a scope that is not a namespace name.
var ErrNotANamespace = errors.New("not a namespace name")

// OneOf is the matcher of label on names, each a namespace name: label="a" for one, label=~"a|b" for more (Prometheus
// anchors a regex matcher at both ends and each name is quoted, so it matches exactly those). orEmpty also matches a
// series without the label (label=~"a|"): the matcher a scope puts beside its own on a label only some series carry.
func OneOf(label string, names []string, orEmpty bool) (*labels.Matcher, error) {
	if len(names) == 0 {
		return nil, errors.New("no names")
	}
	quoted := make([]string, len(names))
	for i, n := range names {
		if !NamespaceName.MatchString(n) {
			return nil, fmt.Errorf("%w: %q", ErrNotANamespace, n)
		}
		quoted[i] = regexp.QuoteMeta(n)
	}
	if len(names) == 1 && !orEmpty {
		return labels.NewMatcher(labels.MatchEqual, label, names[0])
	}
	if orEmpty {
		quoted = append(quoted, "")
	}
	return labels.NewMatcher(labels.MatchRegexp, label, strings.Join(quoted, "|"))
}

// MetricName is a metric name in Prometheus's classic grammar.
var MetricName = regexp.MustCompile(`^[a-zA-Z_:][a-zA-Z0-9_:]*$`)
