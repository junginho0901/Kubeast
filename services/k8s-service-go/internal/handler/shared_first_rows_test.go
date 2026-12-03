package handler

import (
	"encoding/json"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/ws"
)

// The array scan counts what json.Unmarshal counts for an array, and reads anything else as no array.
func TestJSONArrayItemsCountsWhatUnmarshalCounts(t *testing.T) {
	cases := []string{
		"[]", "[]\n", " [ ] ", "[1]", `["a"]`, `[{"a":1},{"b":[1,2,{"c":"]"}]}]` + "\n",
		`["\"]", "\\", "[{,"]`, `[null,true,false,-1.5e3,"x"]`, `[[],[[]],{}]`,
		`{"a":[1,2]}`, "null", "", "[", "[1,]", "[,1]", "[1 2]x", "[1]]", "[1] x", `["unterminated]`, "[}", "{]",
	}
	r := rand.New(rand.NewPCG(1, 2))
	for range 200 {
		rows := make([]map[string]any, r.IntN(30))
		for i := range rows {
			rows[i] = map[string]any{"name": strings.Repeat("]", r.IntN(3)) + `"x{` + strings.Repeat(`\`, r.IntN(3)), "n": r.IntN(9), "list": []any{"[", map[string]any{"}": nil}}}
		}
		b, _ := json.Marshal(rows)
		cases = append(cases, string(b)+"\n")
	}
	for _, c := range cases {
		n, ok, _ := jsonArrayItems([]byte(c), ws.FirstRowsPart)
		var items []json.RawMessage
		err := json.Unmarshal([]byte(c), &items)
		isArray := err == nil && strings.HasPrefix(strings.TrimSpace(c), "[")
		if ok != isArray || (ok && n != len(items)) {
			t.Errorf("%q: %d %v, json.Unmarshal %d %v", c, n, ok, len(items), err)
		}
	}
}

// A body longer than its part size is cut into parts of whole items, in order: "[", a part and "]" is an array of those
// items, the parts together are every item once, and a part is no longer than the size unless it holds one item. A
// body no longer than the size, or not an array, has no parts.
func TestJSONArrayPartsAreTheItemsInOrderEachWithinItsSize(t *testing.T) {
	r := rand.New(rand.NewPCG(3, 4))
	for round := range 400 {
		rows := make([]any, r.IntN(40))
		for i := range rows {
			rows[i] = map[string]any{"name": strings.Repeat(`x,"]}`, r.IntN(30)), "n": i, "list": []any{",", map[string]any{"[": i}}}
		}
		var b []byte
		if round%3 == 0 {
			b, _ = json.MarshalIndent(rows, " ", "  ")
		} else {
			b, _ = json.Marshal(rows)
		}
		b = append(b, '\n')
		size := 1 + r.IntN(len(b)+20)
		n, ok, parts := jsonArrayItems(b, size)
		if !ok || n != len(rows) {
			t.Fatalf("round %d: %d %v, want %d items", round, n, ok, len(rows))
		}
		if len(b) <= size {
			if parts != nil {
				t.Fatalf("round %d: a body of %d within %d has parts %v", round, len(b), size, parts)
			}
			continue
		}
		var want []json.RawMessage
		if err := json.Unmarshal(b, &want); err != nil {
			t.Fatal(err)
		}
		var got []json.RawMessage
		last := 0
		for _, p := range parts {
			if p[0] < last || p[1] <= p[0] {
				t.Fatalf("round %d: parts out of order %v", round, parts)
			}
			last = p[1]
			var items []json.RawMessage
			if err := json.Unmarshal([]byte("["+string(b[p[0]:p[1]])+"]"), &items); err != nil {
				t.Fatalf("round %d: part %v is no array's items: %v", round, p, err)
			}
			if p[1]-p[0] > size && len(items) != 1 {
				t.Fatalf("round %d: part %v of %d items is longer than %d", round, p, len(items), size)
			}
			got = append(got, items...)
		}
		if len(got) != len(want) {
			t.Fatalf("round %d: the parts hold %d items, the body %d", round, len(got), len(want))
		}
		for i := range want {
			if string(got[i]) != string(want[i]) {
				t.Fatalf("round %d: item %d is %s in the parts, %s in the body", round, i, got[i], want[i])
			}
		}
	}
	if _, ok, parts := jsonArrayItems([]byte(`{"a":[1,2,3]}`), 2); ok || parts != nil {
		t.Fatalf("an object read as an array: %v %v", ok, parts)
	}
}

// Every reason the shared list reads' access check gives is a reason a ROWS_NONE may give, so the metric's series are
// made ahead for it.
func TestEveryAccessReasonIsAFirstRowsNoneReason(t *testing.T) {
	for _, why := range []string{k8s.ListNoIdentity, k8s.ListNoPerson, k8s.ListRecorded, k8s.ListScope, k8s.ListProtected, k8s.ListRefused, k8s.ListUnsure} {
		if !slices.Contains(ws.FirstRowsNoneReasons, why) {
			t.Errorf("%q is no first rows' reason", why)
		}
	}
}
