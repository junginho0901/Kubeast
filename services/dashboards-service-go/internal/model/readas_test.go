package model

import (
	"encoding/json"
	"strings"
	"testing"
)

// A query's Read as choice "auto" is a field of the model at the same apiVersion: written only when set (a document
// that never had it is the same bytes as before), kept through a read back, and a problem for any other value.
func TestQuery_ReadAsAutoIsWrittenOnlyWhenSetAndValidated(t *testing.T) {
	off, _ := json.Marshal(Query{RefID: "A", Store: StorePrometheus, Expr: "up"})
	if string(off) != `{"refId":"A","store":"prometheus","expr":"up"}` {
		t.Fatalf("off: %s", off)
	}
	on, _ := json.Marshal(Query{RefID: "A", Store: StorePrometheus, Expr: "up", Instant: true, ReadAs: "auto"})
	if string(on) != `{"refId":"A","store":"prometheus","expr":"up","instant":true,"readAs":"auto"}` {
		t.Fatalf("on: %s", on)
	}
	var back Query
	if err := json.Unmarshal(on, &back); err != nil || back.ReadAs != "auto" {
		t.Fatalf("read back: %+v %v", back, err)
	}
	withQuery := func(q Query) []Problem {
		d := valid()
		p := d.Spec.Panels["req-rate"]
		p.Queries = []Query{q}
		d.Spec.Panels["req-rate"] = p
		return Validate(d)
	}
	if probs := withQuery(Query{RefID: "A", Store: StorePrometheus, Expr: "up", ReadAs: "auto"}); len(probs) != 0 {
		t.Fatalf("auto: want valid, got %v", probs)
	}
	probs := withQuery(Query{RefID: "A", Store: StorePrometheus, Expr: "up", ReadAs: "range"})
	if len(probs) != 1 || probs[0].Path != "spec.panels.req-rate.queries[0].readAs" || !strings.Contains(probs[0].Message, "auto") {
		t.Fatalf("range: want one problem at readAs, got %v", probs)
	}
}
