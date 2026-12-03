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
		n, ok := jsonArrayItems([]byte(c))
		var items []json.RawMessage
		err := json.Unmarshal([]byte(c), &items)
		isArray := err == nil && strings.HasPrefix(strings.TrimSpace(c), "[")
		if ok != isArray || (ok && n != len(items)) {
			t.Errorf("%q: %d %v, json.Unmarshal %d %v", c, n, ok, len(items), err)
		}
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
