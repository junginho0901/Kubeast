package traces

import (
	"fmt"
	"strings"
	"testing"
)

func attributeBytes(r TraceResult) int {
	n := 0
	for _, sp := range r.Spans {
		for k, v := range sp.Attributes {
			n += len(k) + len(v)
		}
	}
	return n
}

// The pool's hold on a trace's attributes (poolTraceAttributeBytes, 1 MiB: "the most of a trace's attribute names and
// values the pool answers") is kept while attributes are added, inside a span too, and a name is cut as a value is.
func TestHoldAttributesKeepsATraceWithinItsTotal(t *testing.T) {
	const value, total = 1024, 1 << 20
	many := map[string]string{}
	for i := 0; i < 3000; i++ {
		many[fmt.Sprintf("attr.%04d", i)] = strings.Repeat("v", 1000)
	}
	r := TraceResult{Spans: []Span{{SpanID: "1", Attributes: many}, {SpanID: "2", Attributes: map[string]string{"a": "b"}}}}
	r.HoldAttributes(value, total)
	if got := attributeBytes(r); got > total {
		t.Errorf("one span of 3000 attributes: %d bytes answered, past the total %d (cut %d)", got, total, r.AttributesCut)
	}
	if len(r.Spans[0].Attributes) == 0 || r.AttributesCut == 0 {
		t.Errorf("the first attributes are kept and the rest counted: kept %d, cut %d", len(r.Spans[0].Attributes), r.AttributesCut)
	}
	if _, ok := r.Spans[0].Attributes["attr.0000"]; !ok {
		t.Errorf("attributes are kept in the order of their names, attr.0000 first")
	}
	long := TraceResult{Spans: []Span{{SpanID: "1", Attributes: map[string]string{strings.Repeat("k", 4<<20): "v"}}}}
	long.HoldAttributes(value, total)
	if got := attributeBytes(long); got > total {
		t.Errorf("one attribute of a 4 MiB name: %d bytes answered, past the total %d (cut %d)", got, total, long.AttributesCut)
	}
	if long.AttributesCut != 1 {
		t.Errorf("the cut name is counted once, got %d", long.AttributesCut)
	}
	for k := range long.Spans[0].Attributes {
		if !strings.HasSuffix(k, "…") || len(k) > value+len("…") {
			t.Errorf("a name is cut with its marker, got %d bytes", len(k))
		}
	}
}
