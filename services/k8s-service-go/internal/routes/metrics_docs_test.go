package routes

import (
	"os"
	"regexp"
	"slices"
	"sort"
	"strings"
	"testing"

	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/promql/parser"
)

// The routes the AI's changes view, anomaly ranking and call graph read, which docs/metrics.md's expressions pick by route.
var aiReadRoutes = []string{
	"/api/v1/namespaces/{namespace}/anomalies",
	"/api/v1/namespaces/{namespace}/resource-graph",
	"/api/v1/namespaces/{namespace}/timeline/changes",
	"/api/v1/resource-graph",
	"/api/v1/timeline/changes",
}

var inlineCode = regexp.MustCompile("`([^`]+)`")

// usefulExpressions are the PromQL of the list under the heading, in order: each code span of a list item that names a
// kubeast_ metric.
func usefulExpressions(t *testing.T, path, heading string) []string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	_, list, ok := strings.Cut(string(raw), "\n"+heading+"\n")
	if !ok {
		t.Fatalf("%s: no %q", path, heading)
	}
	var out []string
	for _, line := range strings.Split(strings.TrimLeft(list, "\n"), "\n") {
		if !strings.HasPrefix(line, "- ") {
			break
		}
		for _, m := range inlineCode.FindAllStringSubmatch(line, -1) {
			if strings.Contains(m[1], "kubeast_") {
				out = append(out, m[1])
			}
		}
	}
	if len(out) == 0 {
		t.Fatalf("%s: no expression under %q", path, heading)
	}
	return out
}

func TestTheMetricsDocsExpressionsParseAndPickRoutesThatExist(t *testing.T) {
	en := usefulExpressions(t, "../../../../docs/metrics.md", "Useful expressions:")
	if ko := usefulExpressions(t, "../../../../docs/ko/metrics.md", "자주 쓰는 식:"); !slices.Equal(en, ko) {
		t.Fatalf("docs/ko/metrics.md gives other expressions:\n%q\n%q", en, ko)
	}
	routes := k8sServiceGETRoutes(t)
	for _, q := range en {
		expr, err := parser.NewParser(parser.Options{}).ParseExpr(q)
		if err != nil {
			t.Errorf("%s: %v", q, err)
			continue
		}
		parser.Inspect(expr, func(node parser.Node, _ []parser.Node) error {
			vs, ok := node.(*parser.VectorSelector)
			if !ok {
				return nil
			}
			for _, m := range vs.LabelMatchers {
				if m.Name != "route" || m.Type != labels.MatchRegexp {
					continue
				}
				var picked []string
				for route := range routes {
					if m.Matches(route) {
						picked = append(picked, route)
					}
				}
				sort.Strings(picked)
				if !slices.Equal(picked, aiReadRoutes) {
					t.Errorf("%s picks %v, want %v", m, picked, aiReadRoutes)
				}
			}
			return nil
		})
	}
}
