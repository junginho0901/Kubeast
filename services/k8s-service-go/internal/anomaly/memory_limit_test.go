package anomaly

import (
	"strings"
	"testing"
	"time"

	"github.com/prometheus/prometheus/promql/parser"
)

// A pod gone before the window's end still counts with the last limit it had in the window, in both windows of the query.
func TestQueriesMemoryLimitIsTheLastLimitInTheWindow(t *testing.T) {
	seen := false
	for _, q := range Queries("shop", nil, time.Hour) {
		if q.Check != CheckMemoryNearLimit {
			continue
		}
		seen = true
		if _, err := parser.NewParser(parser.Options{}).ParseExpr(q.Expr); err != nil {
			t.Fatalf("%v\n%s", err, q.Expr)
		}
		if got := strings.Count(q.Expr, `last_over_time(kube_pod_container_resource_limits{`); got != 2 {
			t.Fatalf("%d last_over_time limits in %s", got, q.Expr)
		}
	}
	if !seen {
		t.Fatal("no memory query")
	}
}
