package k8s

import (
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"testing"
)

func histogramRowBody(samples, buckets int) string {
	one := `[1764140000,{"count":"3","sum":"4","buckets":[` + strings.Repeat(`[0,"1","2","1"],`, buckets-1) + `[0,"1","2","1"]]}]`
	row := `{"metric":{"pod":"h"},"histograms":[` + strings.Repeat(one+",", samples-1) + one + `]}`
	return `{"status":"success","data":{"resultType":"matrix","result":[` + row + `]}}`
}

func totalAllocOf(f func()) uint64 {
	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	f()
	runtime.ReadMemStats(&after)
	return after.TotalAlloc - before.TotalAlloc
}

// The typed read of a row's native histograms gives what the generic read gave for the shapes Prometheus emits (and the
// odd ones listed below); it makes no claim for a malformed answer outside these cases.
func TestStreamedHistogramsAreWhatTheGenericReadGave(t *testing.T) {
	cases := []string{
		`[[1764140000,{"count":"3","sum":"4.5","buckets":[[0,"1","2","1"],[1,"2","+Inf","2"]]}]]`,
		`[[1764140000,{"count":"3","sum":"4","buckets":null}]]`,
		`[[1764140000,{"count":"3","sum":"4"}]]`,
		`[[1764140000,{"count":"3","sum":"4","buckets":[[0,"1"],"x",[3,"NaN","2","1"]]}]]`,
		`[[1764140000,"x"],[1764140015,{"count":"1","sum":"2","buckets":[]}],5,[1]]`,
		`[[1764140000,"x"]]`,
		`[]`,
		`null`,
	}
	for _, c := range cases {
		var generic []interface{}
		if err := json.Unmarshal([]byte(c), &generic); err != nil && c != "null" {
			t.Fatal(err)
		}
		want := rangeHistograms(map[string]interface{}{"histograms": generic})
		used := 0
		got, err := streamHistograms(json.RawMessage(c), &used)
		if err != nil || fmt.Sprintf("%+v", got) != fmt.Sprintf("%+v", want) || (got == nil) != (want == nil) {
			t.Errorf("%s: got %+v (%v), want %+v", c, got, err, want)
		}
	}
	one := `[1764140000,{"count":"3","sum":"4","buckets":[[0,"1","2","1"]]}]`
	var v interface{}
	_ = json.Unmarshal([]byte(one), &v)
	want, _ := histogramSample(v)
	used := 0
	got, ok, err := streamHistogramSample([]byte(one), &used)
	if err != nil || !ok || !reflect.DeepEqual(got, want) || used != 2 {
		t.Errorf("one sample: %+v %v %v used %d, want %+v", got, ok, err, used, want)
	}
}

// One series of 7 000 samples of 160 buckets (1.12 million) is refused as an answer of too many samples, the read
// stopping at the budget; three at once hold no more than three times as much. The generic read of the same row took
// 359 MB of heap, three at once 935 MB.
func TestAHistogramRowPastTheBudgetIsRefusedInBoundedMemory(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates tens of MiB")
	}
	body := histogramRowBody(7000, 160)
	one := totalAllocOf(func() {
		if _, _, _, _, err := cutOf(t, body, 5); !errors.Is(err, ErrTooManySamples) {
			t.Errorf("7 000 histograms of 160 buckets: %v", err)
		}
	})
	t.Logf("1 series: %d MiB allocated", one>>20)
	if one > 200<<20 {
		t.Errorf("one read allocated %d MiB", one>>20)
	}
	three := totalAllocOf(func() {
		var wg sync.WaitGroup
		for i := 0; i < 3; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if _, _, _, _, err := cutOf(t, body, 5); !errors.Is(err, ErrTooManySamples) {
					t.Errorf("three at once: %v", err)
				}
			}()
		}
		wg.Wait()
	})
	t.Logf("3 at once: %d MiB allocated", three>>20)
	if three > 3*200<<20 {
		t.Errorf("three reads allocated %d MiB", three>>20)
	}
}

// A row of histograms within the budget is kept whole: 3 000 samples of 160 buckets are 483 000 samples.
func TestAHistogramRowWithinTheBudgetIsKept(t *testing.T) {
	kept, _, _, _, err := cutOf(t, histogramRowBody(3000, 160), 5)
	if err != nil || len(kept) != 1 || len(kept[0].Histograms) != 3000 || len(kept[0].Histograms[0].Buckets) != 160 {
		t.Fatalf("%v, %d series", err, len(kept))
	}
	if _, _, _, _, err := cutOf(t, histogramRowBody(3200, 160), 5); !errors.Is(err, ErrTooManySamples) {
		t.Errorf("3 200 samples of 160 buckets (515 200): %v", err)
	}
}
