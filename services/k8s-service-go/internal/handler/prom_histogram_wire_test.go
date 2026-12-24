package handler

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// Histogram answers read together, fresh or from the kept answer, one query or each its own: each waits for the room
// of its buckets, all are answered and the heap stays under the default pod's memory limit. A query of its own with one
// large series is counted while the series is still being read.
func TestHistogramReadsAtOnceStayInMemory(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates tens of MiB")
	}
	for _, c := range []struct {
		series, points, buckets int
		people, reads           int // reads each of people makes at once
		own                     bool
	}{
		{5, 240, 100, 1, 40, false},
		{20, 120, 200, 1, 40, false},
		{1, 1440, 100, 10, 1, false},
		{1, 98, 100, 5, 40, false},
		{1, 2400, 200, 1, 40, true},
		{1, 1440, 100, 3, 12, true},
	} {
		t.Run(fmt.Sprintf("%dx%dx%d by %d, own %v", c.series, c.points, c.buckets, c.people, c.own), func(t *testing.T) {
			// the store answers after a second, so the reads the gate has let in are all read together
			store := make(chan struct{})
			time.AfterFunc(time.Second, func() { close(store) })
			h, _ := heldHandler(t, promAnswerOf("matrix", histogramRows(c.series, c.points, c.buckets)), store, time.Minute)
			g := newByteGate(defaultPodBudget)
			// the memory is what is tested: a slow or busy machine waits, it does not refuse
			serve := g.middleware(3*time.Minute, http.HandlerFunc(h.PoolPrometheusQueryRange))
			for _, when := range []string{"at once", "kept"} {
				var ok, other atomic.Int64
				peak := peakHeap(func() {
					var wg sync.WaitGroup
					for person := range c.people {
						for i := range c.reads {
							wg.Add(1)
							go func() {
								defer wg.Done()
								reader := poolReader
								reader.UserID = fmt.Sprintf("u%d", person)
								query := "up"
								if c.own {
									query = fmt.Sprintf("u%dp%d", person, i)
								}
								w := &discard{header: http.Header{}, code: http.StatusOK}
								serve.ServeHTTP(w, logSearchRequestAs(rangeURL(query, c.points), "c1", "", reader))
								if w.code == http.StatusOK && w.n > 100 {
									ok.Add(1)
								} else {
									other.Add(1)
								}
							}()
						}
					}
					wg.Wait()
				})
				t.Logf("%s: %d answered, %d not, peak heap %.1f MiB", when, ok.Load(), other.Load(), float64(peak)/(1<<20))
				if other.Load() != 0 {
					t.Errorf("%s: %d of %d not answered", when, other.Load(), c.people*c.reads)
				}
				if peak > 435<<20 {
					t.Errorf("%s: peak heap %d MiB, over the pod's memory limit", when, peak>>20)
				}
				if gateUsed(g) != 0 || len(g.waiting) != 0 || len(g.growing) != 0 || g.over != nil {
					t.Fatalf("%s: left in the gate: %d bytes, %d waiting", when, gateUsed(g), len(g.waiting))
				}
			}
		})
	}
}

// The pool writes kept histograms as structs: the same bytes as the maps the own routes write.
func TestKeptHistogramsAreWrittenAsTheMapsAre(t *testing.T) {
	odd := k8s.PrometheusHistogramSample{T: 1764140000.123, Count: math.NaN(), Sum: math.Inf(-1), Buckets: []k8s.PrometheusHistogramBucket{
		{Rule: 3, Lower: math.Inf(-1), Upper: math.Inf(1), Count: 1e21},
		{Rule: 1, Lower: math.Copysign(0, -1), Upper: 1e-300, Count: 1e-7},
		{Rule: 0, Lower: math.NaN(), Upper: 100000000000000000000, Count: 5},
		{Rule: 2, Lower: 1, Upper: 2, Count: math.NaN()},
		{Rule: 2, Lower: 1, Upper: 2, Count: math.Inf(1)},
	}}
	plain := k8s.PrometheusHistogramSample{T: 2, Count: 9, Sum: 0.000001, Buckets: []k8s.PrometheusHistogramBucket{{Lower: -0.5, Upper: 0.5, Count: 9}}}
	empty := k8s.PrometheusHistogramSample{T: 3}
	for name, c := range map[string]struct {
		one  *k8s.PrometheusHistogramSample
		many []k8s.PrometheusHistogramSample
	}{
		"instant":       {one: &odd},
		"instant empty": {one: &empty},
		"range":         {many: []k8s.PrometheusHistogramSample{odd, plain, empty}},
		"neither":       {},
	} {
		maps := map[string]interface{}{"metric": map[string]string{"pod": "a"}, "value": "1"}
		structs := map[string]interface{}{"metric": map[string]string{"pod": "a"}, "value": "1"}
		withHistograms(maps, c.one, c.many)
		withKeptHistograms(structs, c.one, c.many)
		want, err := json.Marshal(maps)
		if err != nil {
			t.Fatal(err)
		}
		got, err := json.Marshal(structs)
		if err != nil {
			t.Fatal(err)
		}
		if string(got) != string(want) {
			t.Errorf("%s:\n got %s\nwant %s", name, got, want)
		}
	}
}
