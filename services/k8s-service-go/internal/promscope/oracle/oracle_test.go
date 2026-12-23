// Package oracle runs the namespace scope of internal/promscope against Prometheus's own engine. Its packages (promql,
// promqltest, tsdb) need modules k8s-service's go.mod does not list, so it is a module of its own, tests only, in the
// CI go matrix and in no image (as services/netpol-oracle is for services/pkg/netpol):
//
//	cd services/k8s-service-go/internal/promscope/oracle && go test ./...
//
// The structural checks of the same queries (each selector has the matcher) are k8s-service's own
// (TestEverySelectorOfAReadHeldToNamespacesHasTheMatcher in internal/k8s).
package oracle

import (
	"context"
	"fmt"
	"math/rand"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/prometheus/model/labels"
	"github.com/prometheus/prometheus/promql"
	"github.com/prometheus/prometheus/promql/parser"
	"github.com/prometheus/prometheus/promql/promqltest"
	"github.com/prometheus/prometheus/storage"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/promscope"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/promscope/promscopetest"
)

// scopedQuery is query held to names as the query pool sends it (k8s' promSource.scoped on a store without a
// cluster label): namespace="a" or namespace=~"a|c" kept beside the query's own matchers in every selector; shared adds
// the cluster matcher cluster="beta" that replaces the query's own.
func scopedQuery(t *testing.T, shared bool, names []string, query string) (string, error) {
	t.Helper()
	var add []promscope.Matcher
	if shared {
		add = append(add, promscope.Matcher{M: labels.MustNewMatcher(labels.MatchEqual, "cluster", "beta")})
	}
	m, err := promscope.OneOf("namespace", names, false)
	if err != nil {
		t.Fatal(err)
	}
	return promscope.Inject(query, append(add, promscope.Matcher{M: m, Keep: true}))
}

// oracleSeries are the store's series: three namespaces, one whose name holds another's ("ab"), and series of no
// namespace (a node's). The values of b and c are far from a's, so a series of theirs in an answer cannot hide in a sum,
// and b's are no small whole number, which a count or a constant gives.
var oracleSeries = []struct {
	series, values string
	namespace      string
}{
	{`http_requests_total{namespace="a", pod="a-1", job="api"}`, `0+10x40`, "a"},
	{`http_requests_total{namespace="a", pod="a-2", job="api"}`, `0+20x40`, "a"},
	{`http_requests_total{namespace="b", pod="b-1", job="api"}`, `0+1000x40`, "b"},
	{`http_requests_total{namespace="c", pod="c-1", job="api"}`, `0+100000x40`, "c"},
	{`http_requests_total{namespace="ab", pod="ab-1", job="api"}`, `0+7x40`, "ab"},
	{`kube_pod_info{namespace="a", pod="a-1", node="n1"}`, `1x40`, "a"},
	{`kube_pod_info{namespace="b", pod="b-1", node="n1"}`, `5.5x40`, "b"},
	{`kube_pod_info{namespace="c", pod="c-1", node="n2"}`, `3x40`, "c"},
	{`node_cpu_seconds_total{node="n1", mode="idle"}`, `0+5x40`, ""},
	{`up{job="api", namespace="a"}`, `1x40`, "a"},
	{`up{job="api", namespace="b"}`, `0.5x40`, "b"},
	{`up{job="node"}`, `1x40`, ""},
	{`secret_total{namespace="b", token="x"}`, `42x40`, "b"},
	{`container_memory_working_set_bytes{namespace="a", pod="a-1", container="app"}`, `100+1x40`, "a"},
	{`container_memory_working_set_bytes{namespace="c", pod="c-1", container="app"}`, `900000+3x40`, "c"},
}

// oracleStorage loads the series of the namespaces keep says yes to.
func oracleStorage(t *testing.T, keep func(namespace string) bool) storage.Storage {
	t.Helper()
	var b strings.Builder
	b.WriteString("load 1m\n")
	for _, s := range oracleSeries {
		if keep(s.namespace) {
			fmt.Fprintf(&b, "  %s %s\n", s.series, s.values)
		}
	}
	return promqltest.LoadedStorage(t, b.String())
}

func oracleEngine(t *testing.T) *promql.Engine {
	return promqltest.NewTestEngineWithOpts(t, promql.EngineOpts{
		MaxSamples: 5_000_000, Timeout: 10 * time.Second, LookbackDelta: 5 * time.Minute,
		EnableAtModifier: true, EnableNegativeOffset: true, Parser: parser.NewParser(parser.Options{}),
		NoStepSubqueryIntervalFn: func(int64) int64 { return int64(time.Minute / time.Millisecond) },
	})
}

// oracleAnswer is a query's result as one string: each series or sample with its labels in order, the series sorted, or
// the error.
func oracleAnswer(ng *promql.Engine, st storage.Storage, query string, at time.Time, rangeOf time.Duration) string {
	var q promql.Query
	var err error
	if rangeOf > 0 {
		q, err = ng.NewRangeQuery(context.Background(), st, nil, query, at.Add(-rangeOf), at, time.Minute)
	} else {
		q, err = ng.NewInstantQuery(context.Background(), st, nil, query, at)
	}
	if err != nil {
		return "error: " + err.Error()
	}
	defer q.Close()
	res := q.Exec(context.Background())
	if res.Err != nil {
		return "error: " + res.Err.Error()
	}
	f := func(v float64) string { return strconv.FormatFloat(v, 'g', 10, 64) }
	var lines []string
	switch v := res.Value.(type) {
	case promql.Vector:
		for _, s := range v {
			lines = append(lines, s.Metric.String()+" "+f(s.F))
		}
	case promql.Matrix:
		for _, s := range v {
			var pts []string
			for _, p := range s.Floats {
				pts = append(pts, strconv.FormatInt(p.T, 10)+":"+f(p.F))
			}
			lines = append(lines, s.Metric.String()+" "+strings.Join(pts, ","))
		}
	case promql.Scalar:
		lines = append(lines, "scalar "+f(v.V))
	case promql.String:
		lines = append(lines, "string "+v.V)
	default:
		lines = append(lines, fmt.Sprintf("%T %v", v, v))
	}
	sort.Strings(lines)
	return strings.Join(lines, "\n")
}

// For every query, the widening queries and random ones alike, the store reads only the grant's namespaces: the
// answer to the query as sent is the same over the whole store and over a store that holds the grant's namespaces'
// series alone (and no series without a namespace) — the series outside it change nothing of the answer, so nothing
// of them is in it. The store is Prometheus's own engine.
func TestOracleEveryReadHeldToNamespacesReadsOnlyThoseNamespaces(t *testing.T) {
	ng := oracleEngine(t)
	full := oracleStorage(t, func(string) bool { return true })
	at := time.Unix(0, 0).Add(30 * time.Minute)
	r := rand.New(rand.NewSource(20261203))
	queries := append([]string(nil), promscopetest.WideningQueries...)
	for i := 0; i < 1500; i++ {
		queries = append(queries, promscopetest.GenQuery(r, 1+r.Intn(3)))
	}
	for _, names := range [][]string{{"a"}, {"a", "c"}} {
		allowed := map[string]bool{}
		for _, n := range names {
			allowed[n] = true
		}
		only := oracleStorage(t, func(ns string) bool { return allowed[ns] })
		checked, refused, answered, tied, errored := 0, 0, 0, 0, 0
		for _, q := range queries {
			sent, err := scopedQuery(t, false, names, q)
			if err != nil {
				refused++
				continue
			}
			checked++
			for _, rangeOf := range []time.Duration{0, 10 * time.Minute} {
				// topk and bottomk break ties as the series come, and the test storage loads its series in a map's
				// order: of equal values either store may keep another series of the grant. They choose among what
				// their argument read, so the query is compared with each topk or bottomk left out (untie): the same
				// selectors, every series they read in the answer.
				compared := sent
				if tieBroken(sent) {
					compared = untie(t, sent)
					tied++
				}
				whole, held := oracleAnswer(ng, full, compared, at, rangeOf), oracleAnswer(ng, only, compared, at, rangeOf)
				// an error that names series (many-to-many matching) names the first it met, in the store's order:
				// the same error with other series of the grant, so long as it names none from outside
				if whole != held && strings.HasPrefix(whole, "error") && strings.HasPrefix(held, "error") {
					if mark := outsideMarks(whole, allowed); mark != "" {
						t.Fatalf("%v: the error of %s names a series from outside the grant (%s): %s", names, sent, mark, whole)
					}
					whole, held = seriesOut.ReplaceAllString(whole, "{…}"), seriesOut.ReplaceAllString(held, "{…}")
					errored++
				}
				if whole != held {
					t.Fatalf("%v range %s: the store outside the grant changed the answer of %s (compared %s)\n whole store: %s\n grant only:  %s", names, rangeOf, q, compared, whole, held)
				}
				if whole != "" && !strings.HasPrefix(whole, "error") {
					answered++
				}
			}
		}
		if checked < len(promscopetest.WideningQueries) {
			t.Fatalf("%v: only %d queries checked (%d refused)", names, checked, refused)
		}
		t.Logf("%v: %d queries checked (%d answers not empty, %d compared with topk or bottomk left out, %d errors compared without their series), %d refused by the parser", names, checked, answered, tied, errored, refused)
	}
}

// seriesOut is a label set in an error's words.
var seriesOut = regexp.MustCompile(`\{[^{}]*\}`)

// outsideMarks is a label of a series outside the grant (allowed) that text holds, "" for none: a pod of another
// namespace (label_replace in the queries rewrites the namespace, never the pod), the node's series, b's secret.
func outsideMarks(text string, allowed map[string]bool) string {
	for _, ns := range []string{"a", "b", "c", "ab"} {
		if mark := `pod="` + ns + `-`; !allowed[ns] && strings.Contains(text, mark) {
			return mark
		}
	}
	for _, mark := range []string{`mode="idle"`, `token="x"`, `job="node"`} {
		if strings.Contains(text, mark) {
			return mark
		}
	}
	return ""
}

// tieBroken says whether query keeps some of equal values by the order the series come in.
func tieBroken(query string) bool {
	return strings.Contains(query, "topk(") || strings.Contains(query, "bottomk(")
}

// untie is query with each topk and bottomk replaced by its argument.
func untie(t *testing.T, query string) string {
	t.Helper()
	expr, err := promscope.Parser.ParseExpr(query)
	if err != nil {
		t.Fatalf("%s: %v", query, err)
	}
	var walk func(e parser.Expr) parser.Expr
	walk = func(e parser.Expr) parser.Expr {
		switch n := e.(type) {
		case *parser.AggregateExpr:
			if n.Op == parser.TOPK || n.Op == parser.BOTTOMK {
				return walk(n.Expr)
			}
			n.Expr = walk(n.Expr)
		case *parser.BinaryExpr:
			n.LHS, n.RHS = walk(n.LHS), walk(n.RHS)
		case *parser.Call:
			for i, a := range n.Args {
				n.Args[i] = walk(a)
			}
		case *parser.ParenExpr:
			n.Expr = walk(n.Expr)
		case *parser.SubqueryExpr:
			n.Expr = walk(n.Expr)
		case *parser.UnaryExpr:
			n.Expr = walk(n.Expr)
		}
		return e
	}
	return walk(expr).String()
}

// Every expression of Prometheus's own PromQL tests that the parser takes comes out with the matcher in each selector.
func TestOracleOwnTestExpressionsComeOutHeldEverywhere(t *testing.T) {
	exprs, err := promqltest.GetBuiltInExprs()
	if err != nil {
		t.Fatal(err)
	}
	want, _ := promscope.OneOf("namespace", []string{"a", "b"}, false)
	checked := 0
	for _, q := range exprs {
		sent, err := scopedQuery(t, true, []string{"a", "b"}, q)
		if err != nil {
			continue
		}
		checked++
		if held, err := promscopetest.HeldEverywhere(sent, want); err != nil || !held {
			t.Fatalf("a selector without the matcher: %s → %s", q, sent)
		}
	}
	if checked < 1000 {
		t.Fatalf("only %d of %d expressions checked", checked, len(exprs))
	}
	t.Logf("%d of %d expressions checked", checked, len(exprs))
}
