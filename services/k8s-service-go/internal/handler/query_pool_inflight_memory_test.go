package handler

import (
	"fmt"
	"net/http"
	"runtime"
	"runtime/debug"
	"strings"
	"testing"
	"time"
)

// largeMatrix is a range answer of series series of points samples each, with values of full length.
func largeMatrix(series, points int) string {
	var b strings.Builder
	b.WriteString(`{"status":"success","data":{"resultType":"matrix","result":[`)
	for s := 0; s < series; s++ {
		if s > 0 {
			b.WriteByte(',')
		}
		fmt.Fprintf(&b, `{"metric":{"__name__":"container_cpu_usage_seconds_total","namespace":"payments","pod":"api-%05d","container":"app"},"values":[`, s)
		for p := 0; p < points; p++ {
			if p > 0 {
				b.WriteByte(',')
			}
			fmt.Fprintf(&b, `[%d,"0.%016d"]`, 1764140000+p, (p+1)*7919+s)
		}
		b.WriteString(`]}`)
	}
	b.WriteString(`]}}`)
	return b.String()
}

// discard is a response writer that keeps nothing, so the measure holds only what the server itself holds.
type discard struct {
	header http.Header
	code   int
	n      int
}

func (d *discard) Header() http.Header { return d.header }
func (d *discard) WriteHeader(c int)   { d.code = c }
func (d *discard) Write(b []byte) (int, error) {
	d.n += len(b)
	return len(b), nil
}

// peakHeap is the most the heap held above where it was while f ran, sampled with the collector run often.
func peakHeap(f func()) uint64 {
	defer debug.SetGCPercent(debug.SetGCPercent(10))
	runtime.GC()
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	base, peak := m.HeapAlloc, m.HeapAlloc
	stop, done := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		for {
			select {
			case <-stop:
				return
			case <-time.After(time.Millisecond):
			}
			var s runtime.MemStats
			runtime.ReadMemStats(&s)
			if s.HeapAlloc > peak {
				peak = s.HeapAlloc
			}
		}
	}()
	f()
	close(stop)
	<-done
	return peak - base
}

// What one range answer near the size cap takes of the heap, from the store's bytes to the written answer. The log line
// is the measure the pool's bytes in flight are set from.
func TestTheMemoryOfOneAnswerNearTheSizeCap(t *testing.T) {
	h, api := newPoolPromAPI(t)
	api.ranged = largeMatrix(200, 2500)
	w := &discard{header: http.Header{}}
	r := logSearchRequestAs("/x?query=up&start=1764140000&end=1764142499&step=1", "c1", "", poolReader)
	peak := peakHeap(func() { h.PoolPrometheusQueryRange(w, r) })
	if w.code != http.StatusOK || w.n < 1<<20 {
		t.Fatalf("%d, %d bytes", w.code, w.n)
	}
	t.Logf("500000 samples: peak heap %.1f MiB (%.0f bytes a sample), store answer %.1f MiB, written %.1f MiB",
		float64(peak)/(1<<20), float64(peak)/500000, float64(len(api.ranged))/(1<<20), float64(w.n)/(1<<20))
}
