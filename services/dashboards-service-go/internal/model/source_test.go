package model

import (
	"encoding/json"
	"strings"
	"testing"
)

// A query's source names which of the cluster's stores of its kind it reads. A store's name is the whole of it: the same
// slug the stores API takes (at most 32 characters, no double dash), or "install" for the install-wide store.
func TestValidate_AQuerysSourceIsAStoreName(t *testing.T) {
	withSource := func(source string) []Problem {
		d := valid()
		p := d.Spec.Panels["req-rate"]
		p.Queries = []Query{{RefID: "A", Store: StorePrometheus, Source: source, Expr: "up"}}
		d.Spec.Panels["req-rate"] = p
		return Validate(d)
	}
	for _, ok := range []string{"", "default", "mimir-prod", "a", "install", "9lives", strings.Repeat("a", 32)} {
		if probs := withSource(ok); len(probs) != 0 {
			t.Errorf("source %q: want valid, got %v", ok, probs)
		}
	}
	for _, bad := range []string{"Bad", "a_b", "a--b", "-a", "a-", "has space", strings.Repeat("a", 33), "a/b", "../x"} {
		probs := withSource(bad)
		if len(probs) != 1 || probs[0].Path != "spec.panels.req-rate.queries[0].source" {
			t.Errorf("source %q: want one problem at the source field, got %v", bad, probs)
		}
	}
}

// The field is written after store and only when set, so a document that never had it is the same bytes as before.
func TestQuery_TheSourceFieldIsWrittenOnlyWhenSet(t *testing.T) {
	off, _ := json.Marshal(Query{RefID: "A", Store: StorePrometheus, Expr: "up"})
	if string(off) != `{"refId":"A","store":"prometheus","expr":"up"}` {
		t.Fatalf("unset: %s", off)
	}
	on, _ := json.Marshal(Query{RefID: "A", Store: StorePrometheus, Source: "mimir", Expr: "up"})
	if string(on) != `{"refId":"A","store":"prometheus","source":"mimir","expr":"up"}` {
		t.Fatalf("set: %s", on)
	}
	var back Query
	if err := json.Unmarshal(on, &back); err != nil || back.Source != "mimir" {
		t.Fatalf("read back: %+v %v", back, err)
	}
}
