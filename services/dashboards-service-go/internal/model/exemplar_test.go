package model

import (
	"encoding/json"
	"strings"
	"testing"
)

// A query's exemplar toggle is a field of the model at the same apiVersion: valid on a Prometheus query and on one with
// no store (the screens read it as Prometheus), on an instant query too (the screens then read none, as Grafana does),
// and a problem on a query of another store.
func TestValidate_TheExemplarToggleIsAPrometheusQueryOption(t *testing.T) {
	withQuery := func(q Query) []Problem {
		d := valid()
		p := d.Spec.Panels["req-rate"]
		p.Queries = []Query{q}
		d.Spec.Panels["req-rate"] = p
		return Validate(d)
	}
	for _, q := range []Query{
		{RefID: "A", Store: StorePrometheus, Expr: "up", Exemplar: true},
		{RefID: "A", Expr: "up", Exemplar: true},
		{RefID: "A", Store: StorePrometheus, Expr: "up", Exemplar: true, Instant: true},
		{RefID: "A", Store: StoreLoki, Expr: `{app="web"}`},
	} {
		if probs := withQuery(q); len(probs) != 0 {
			t.Errorf("%+v: want valid, got %v", q, probs)
		}
	}
	for _, store := range []string{StoreLoki, StoreTempo, StoreAlertmanager} {
		probs := withQuery(Query{RefID: "A", Store: store, Expr: "x", Exemplar: true})
		if len(probs) != 1 || probs[0].Path != "spec.panels.req-rate.queries[0].exemplar" || !strings.Contains(probs[0].Message, "Prometheus query only") {
			t.Errorf("store %s: want one problem at the exemplar field, got %v", store, probs)
		}
	}
}

// The field is written only when on, after instant, so a document that never had it is the same bytes as before.
func TestQuery_TheExemplarFieldIsWrittenOnlyWhenOn(t *testing.T) {
	off, _ := json.Marshal(Query{RefID: "A", Store: StorePrometheus, Expr: "up", Instant: true})
	if string(off) != `{"refId":"A","store":"prometheus","expr":"up","instant":true}` {
		t.Fatalf("off: %s", off)
	}
	on, _ := json.Marshal(Query{RefID: "A", Store: StorePrometheus, Expr: "up", Instant: true, Exemplar: true, MinStep: "30s"})
	if string(on) != `{"refId":"A","store":"prometheus","expr":"up","instant":true,"exemplar":true,"minStep":"30s"}` {
		t.Fatalf("on: %s", on)
	}
	var back Query
	if err := json.Unmarshal(on, &back); err != nil || !back.Exemplar {
		t.Fatalf("read back: %+v %v", back, err)
	}
}
