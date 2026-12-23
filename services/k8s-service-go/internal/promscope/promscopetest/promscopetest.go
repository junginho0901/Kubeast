// Package promscopetest holds the queries the tests of a scope try (k8s' structural checks and the engine oracle of
// services/k8s-service-go/internal/promscope/oracle) and the check that a rewritten query holds a matcher everywhere.
// Tests only: no server code imports it.
package promscopetest

import (
	"math/rand"
	"strconv"
	"strings"

	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/promql/parser"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/promscope"
)

// HeldEverywhere says whether every selector of query (as the store reads it) has want among its matchers; an error
// for a query that does not parse.
func HeldEverywhere(query string, want *labels.Matcher) (bool, error) {
	expr, err := promscope.Parser.ParseExpr(query)
	if err != nil {
		return false, err
	}
	held := true
	parser.Inspect(expr, func(node parser.Node, _ []parser.Node) error {
		vs, ok := node.(*parser.VectorSelector)
		if !ok {
			return nil
		}
		found := false
		for _, m := range vs.LabelMatchers {
			if m.Name == want.Name && m.Type == want.Type && m.Value == want.Value {
				found = true
			}
		}
		held = held && found
		return nil
	})
	return held, nil
}

// WideningQueries try to read past the grant: another namespace by name, a regex, a negation, every metric, a label
// rewrite, or, unless, and, a subquery, an offset, an @, an absent, a count_values on the namespace, and a value a
// dashboard variable wrote into the text.
var WideningQueries = []string{
	`http_requests_total`,
	`http_requests_total{namespace="b"}`,
	`http_requests_total{namespace=~".*"}`,
	`http_requests_total{namespace=~"a.*"}`,
	`http_requests_total{namespace=~"a|b|c|ab"}`,
	`http_requests_total{namespace!="a"}`,
	`http_requests_total{namespace!~"a"}`,
	`http_requests_total{namespace=""}`,
	`{__name__=~".+"}`,
	`{__name__=~"secret.*"}`,
	`{__name__=~".+", namespace="b"}`,
	`secret_total`,
	`node_cpu_seconds_total`,
	`label_replace(http_requests_total{namespace="b"}, "namespace", "a", "", "")`,
	`label_replace(http_requests_total, "namespace", "b", "pod", "a-1")`,
	`label_join(secret_total, "namespace", "", "token")`,
	`http_requests_total or secret_total`,
	`http_requests_total or on() vector(1)`,
	`vector(1) or http_requests_total{namespace="c"}`,
	`http_requests_total unless http_requests_total{namespace="b"}`,
	`http_requests_total{namespace="a"} unless on(job) up{namespace="b"}`,
	`http_requests_total and on(job) up`,
	`sum(http_requests_total)`,
	`sum by (namespace) (rate(http_requests_total[5m]))`,
	`count_values("namespace", up)`,
	`max_over_time(sum(rate(http_requests_total[5m]))[30m:1m])`,
	`max_over_time(secret_total[30m:1m])`,
	`http_requests_total offset 10m`,
	`http_requests_total @ 1200`,
	`sum(http_requests_total @ end())`,
	`absent(secret_total)`,
	`absent(secret_total{namespace="b"})`,
	`absent_over_time(secret_total[10m])`,
	`kube_pod_info * on(pod) group_left() up`,
	`topk(1, container_memory_working_set_bytes)`,
	`scalar(sum(secret_total))`,
	`sum(secret_total) > bool 0`,
	`time() - sum(secret_total)`,
	`count(count by (namespace) ({__name__=~".+"}))`,
	// a dashboard variable $ns whose value closes the selector and opens another
	`http_requests_total{namespace="x"} or http_requests_total{namespace="b"}`,
	`sum(rate(http_requests_total{namespace=~"x|.*"}[5m]))`,
	`sum(rate(http_requests_total{namespace="x"}[5m])) or sum(rate(http_requests_total{namespace="b"}[5m]))`,
	`http_requests_total{namespace="a"} + on() group_left() (sum(secret_total) * 0)`,
	// a metric name written as a selector (the review of 12-04, H1)
	`{__name__="{__name__=~\"node_cpu_seconds_total|secret_total\", namespace=~\"|b\"}"}`,
	// a collector's series: the namespace label is the collector's, exported_namespace the object's
	`nginx_ingress_controller_requests`,
	`sum by (exported_namespace) (nginx_ingress_controller_requests{exported_namespace="b"})`,
}

// GenQuery writes a random PromQL expression of the operators a panel and a variable use.
func GenQuery(r *rand.Rand, depth int) string {
	metrics := []string{"http_requests_total", "kube_pod_info", "up", "secret_total", "node_cpu_seconds_total", "container_memory_working_set_bytes"}
	sel := func() string {
		var ms []string
		switch r.Intn(4) {
		case 0:
			ms = append(ms, `__name__=~"`+[]string{".+", "http.*", "secret.*|up"}[r.Intn(3)]+`"`)
		}
		for i := r.Intn(3); i > 0; i-- {
			op := []string{"=", "!=", "=~", "!~"}[r.Intn(4)]
			val := []string{"a", "b", "c", "ab", ".*", ".+", "a|b", "", "b.*", "a.*"}[r.Intn(10)]
			name := []string{"namespace", "namespace", "job", "pod"}[r.Intn(4)]
			ms = append(ms, name+op+strconv.Quote(val))
		}
		if strings.HasPrefix(strings.Join(ms, ""), "__name__") {
			return "{" + strings.Join(ms, ",") + "}"
		}
		s := metrics[r.Intn(len(metrics))]
		if len(ms) > 0 {
			s += "{" + strings.Join(ms, ",") + "}"
		}
		if r.Intn(6) == 0 {
			s += " offset " + []string{"5m", "-1m", "10m"}[r.Intn(3)]
		}
		if r.Intn(8) == 0 {
			s += " @ " + []string{"600", "1200", "start()", "end()"}[r.Intn(4)]
		}
		return s
	}
	if depth <= 0 {
		return sel()
	}
	sub := func() string { return GenQuery(r, depth-1) }
	switch r.Intn(14) {
	case 0, 1:
		return sel()
	case 2:
		return "rate(" + strings.SplitN(sel(), " ", 2)[0] + "[5m])"
	case 3:
		return []string{"sum", "max", "min", "count", "avg"}[r.Intn(5)] + " by (" + []string{"namespace", "pod", "job", ""}[r.Intn(4)] + ") (" + sub() + ")"
	case 4:
		return "(" + sub() + ") " + []string{"+", "-", "*", "/", "or", "unless", "and", ">", "> bool"}[r.Intn(9)] + " " + []string{"", "on() ", "ignoring(namespace) ", "on(pod) "}[r.Intn(4)] + "(" + sub() + ")"
	case 5:
		return `label_replace(` + sub() + `, "namespace", "` + []string{"a", "b", "$1"}[r.Intn(3)] + `", "pod", "(.*)")`
	case 6:
		return "max_over_time((" + sub() + ")[20m:1m])"
	case 7:
		return "absent(" + sel() + ")"
	case 8:
		return "topk(" + strconv.Itoa(1+r.Intn(3)) + ", " + sub() + ")"
	case 9:
		return `count_values("namespace", ` + sub() + `)`
	case 10:
		return "(" + sub() + ") or vector(" + strconv.Itoa(r.Intn(3)) + ")"
	case 11:
		return "scalar(sum(" + sub() + ")) * " + sub()
	case 12:
		return "absent_over_time(" + strings.SplitN(sel(), " ", 2)[0] + "[10m])"
	default:
		return "increase(" + strings.SplitN(sel(), " ", 2)[0] + "[10m])"
	}
}
