package k8s

import (
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"reflect"
	"slices"
	"testing"
)

// pickNames answers what reading the whole list, keeping, sorting and cutting it answers.
func TestPickNamesIsTheWholeListSortedAndCut(t *testing.T) {
	keep := func(n string) bool { return n[len(n)-1] != '3' }
	for _, size := range []int{0, 1, 7, 100, 1000} {
		for _, limit := range []int{0, 1, 3, 50, 5000} {
			names := make([]string, size)
			for i := range names {
				names[i] = fmt.Sprintf("m\"%d_%d", rand.IntN(1000), i)
			}
			data, err := json.Marshal(names)
			if err != nil {
				t.Fatal(err)
			}
			var want []string
			for _, n := range names {
				if keep(n) {
					want = append(want, n)
				}
			}
			slices.Sort(want)
			total := len(want)
			if limit > 0 && len(want) > limit {
				want = want[:limit]
			}
			got, n, err := pickNames(string(data), keep, limit)
			if err != nil || n != total || !slices.Equal(got, want) {
				t.Fatalf("size %d, limit %d: %v of %d (%v), want %v of %d", size, limit, got, n, err, want, total)
			}
		}
	}
	for _, data := range []string{"null", "[]"} {
		got, n, err := pickNames(data, keep, 3)
		if written, _ := json.Marshal(got); err != nil || n != 0 || string(written) != "[]" {
			t.Errorf("%s: %s of %d (%v), want []", data, written, n, err)
		}
	}
	for _, data := range []string{"", "{}", `["a",1]`, `["a"`} {
		if _, _, err := pickNames(data, func(string) bool { return true }, 3); err == nil {
			t.Errorf("%q: no error", data)
		}
	}
}

func TestPickMetadataIsTheFirstEntryOfTheNamesAsked(t *testing.T) {
	data := `{"a":[{"type":"gauge","help":"h","unit":"u"},{"type":"counter"}],"b":[{"type":"counter"}],"c":[]}`
	got := pickMetadata(data, []string{"a", "c", "d"})
	if want := (map[string]PromMetricInfo{"a": {Type: "gauge", Help: "h", Unit: "u"}}); !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	for _, data := range []string{"", "null", "[]", `{"a":1}`} {
		if got := pickMetadata(data, []string{"a"}); len(got) != 0 {
			t.Errorf("%q: %v", data, got)
		}
	}
}
