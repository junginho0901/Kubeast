package model

import (
	"strings"
	"testing"
)

// The VictoriaLogs store is a store like Loki on a query, a query variable and an annotation; its query keeps LogsQL
// in expr, and exemplar stays a Prometheus option.
func TestValidate_VictoriaLogsIsAStore(t *testing.T) {
	d := valid()
	p := d.Spec.Panels["req-rate"]
	p.Queries = []Query{{RefID: "A", Store: StoreVictoriaLogs, Expr: `{"k8s.namespace.name"="web"} error | stats count()`}}
	d.Spec.Panels["req-rate"] = p
	d.Spec.Variables = append(d.Spec.Variables, Variable{Name: "pod2", Kind: VarQuery, Store: StoreVictoriaLogs, Query: &VariableQuery{Fn: "logsql", Expr: "k8s.pod.name"}})
	if probs := Validate(d); len(probs) != 0 {
		t.Fatalf("want valid, got %v", probs)
	}
	p.Queries[0].Exemplar = true
	probs := Validate(d)
	if len(probs) != 1 || !strings.HasSuffix(probs[0].Path, ".exemplar") || !strings.Contains(probs[0].Message, "Prometheus query only") {
		t.Errorf("an exemplar on a VictoriaLogs query: %v", probs)
	}
	p.Queries[0].Exemplar = false
	p.Queries[0].Store = "victoriametrics"
	if probs := Validate(d); len(probs) != 1 || !strings.Contains(probs[0].Message, "not a known store") {
		t.Errorf("another store: %v", probs)
	}
}
