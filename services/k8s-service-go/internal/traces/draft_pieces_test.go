package traces

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/prometheus/prometheus/promql/parser"
)

// TestDraftPieceQueries reads the queries the AI's dashboard drafts write (ai-service dashboard_pieces; its
// test_dashboard_pieces_stores keeps the file equal to them): every trace store must take every trace query.
func TestDraftPieceQueries(t *testing.T) {
	b, err := os.ReadFile("../testdata/draft_piece_queries.json")
	if err != nil {
		t.Fatal(err)
	}
	var pieces struct{ Traces, Prometheus []string }
	if err := json.Unmarshal(b, &pieces); err != nil {
		t.Fatal(err)
	}
	if len(pieces.Traces) == 0 || len(pieces.Prometheus) == 0 {
		t.Fatal("no queries read")
	}
	scope := []Matcher{{Attribute: "resource.k8s.cluster.name", Value: "c"}}
	for _, q := range pieces.Traces {
		if _, err := parseJaegerFilter(q); err != nil {
			t.Errorf("jaeger refuses %s: %v", q, err)
		}
		if containsOr(q) {
			t.Errorf("victoriatraces refuses ||: %s", q)
		}
		if _, err := InjectScope(q, scope); err != nil {
			t.Errorf("tempo and victoriatraces refuse %s: %v", q, err)
		}
	}
	for _, q := range pieces.Prometheus {
		if _, err := parser.NewParser(parser.Options{}).ParseExpr(strings.ReplaceAll(q, "$__rate_interval", "5m")); err != nil {
			t.Errorf("not PromQL: %s: %v", q, err)
		}
	}
}
