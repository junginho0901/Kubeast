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
	if want := (map[string]PromMetricInfo{"a": {Type: "gauge", Help: "h", Unit: "u", TypesDiffer: true}}); !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	for _, data := range []string{"", "null", "[]", `{"a":1}`} {
		if got := pickMetadata(data, []string{"a"}); len(got) != 0 {
			t.Errorf("%q: %v", data, got)
		}
	}
}

func TestPickMetadata_EntriesThatDifferAreSaidAndSeriesFindTheirRoot(t *testing.T) {
	data := `{"two_types":[{"type":"counter","help":"h","unit":""},{"type":"gauge","help":"h","unit":""}],
"two_helps":[{"type":"gauge","help":"a"},{"type":"gauge","help":"b"}],
"same":[{"type":"gauge","help":"h","unit":"a"},{"type":"gauge","help":"h","unit":"b"}],
"reqs":[{"type":"counter","help":"c","unit":"u"}],
"lat":[{"type":"summary","help":"s"}],
"size":[{"type":"gauge","help":"g"},{"type":"histogram","help":"g"}]}`
	got := pickMetadata(data, []string{"two_types", "two_helps", "same", "reqs_total", "lat_count", "lat_sum", "lat_bucket", "size_bucket", "same_total"})
	want := map[string]PromMetricInfo{
		"two_types":   {Type: "counter", Help: "h", TypesDiffer: true},
		"two_helps":   {Type: "gauge", Help: "a", HelpDiffers: true},
		"same":        {Type: "gauge", Help: "h", Unit: "a"},
		"reqs_total":  {Type: "counter", Help: "c"},
		"lat_count":   {Type: "summary", Help: "s"},
		"lat_sum":     {Type: "summary", Help: "s"},
		"size_bucket": {Type: "histogram", Help: "g"},
	}
	for name, w := range want {
		if got[name] != w {
			t.Errorf("%s = %+v, want %+v", name, got[name], w)
		}
	}
	for _, name := range []string{"lat_bucket", "same_total"} {
		if info, ok := got[name]; ok {
			t.Errorf("%s = %+v, want none", name, info)
		}
	}
}

func TestPickMetadata_OnlyEntriesThatSayATypeOrAHelpAreCompared(t *testing.T) {
	data := `{"fed_total":[{"type":"unknown","help":""},{"type":"counter","help":"c"}],
"late_total":[{"type":"counter","help":"c"},{"type":"untyped"}],
"own_total":[{"type":"unknown"}],"own":[{"type":"counter","help":"root"}],
"bare":[{"type":"unknown","help":"only words"}],
"half":[{"type":"gauge","help":""},{"type":"gauge","help":"g"}],
"lat":[{"type":"summary","help":"s"},{"type":"histogram","help":"s"}],
"mix":[{"type":"gauge","help":"a gauge"},{"type":"unknown"},{"type":"histogram","help":"h"}]}`
	got := pickMetadata(data, []string{"fed_total", "late_total", "own_total", "bare", "half", "lat_count", "mix_sum"})
	want := map[string]PromMetricInfo{
		"fed_total":  {Type: "counter", Help: "c"},
		"late_total": {Type: "counter", Help: "c"},
		"own_total":  {Type: "counter", Help: "root"},
		"bare":       {Type: "unknown", Help: "only words"},
		"half":       {Type: "gauge", Help: "g"},
		"lat_count":  {Type: "summary", Help: "s", TypesDiffer: true},
		"mix_sum":    {Type: "histogram", Help: "h"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v, want %+v", got, want)
	}
}
