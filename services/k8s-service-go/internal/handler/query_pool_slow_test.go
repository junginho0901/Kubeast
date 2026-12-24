package handler

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// slowClock moves the store-read clock by step on each reading, so a read that takes two readings (before and after)
// lasts step.
func slowClock(t *testing.T, step time.Duration) {
	t.Helper()
	old := k8s.ReadClock
	var ticks atomic.Int64
	base := time.Unix(1764140000, 0)
	k8s.ReadClock = func() time.Time { return base.Add(time.Duration(ticks.Add(1)) * step) }
	t.Cleanup(func() { k8s.ReadClock = old })
}

// syncBuffer is a log sink that more than one goroutine writes.
type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func captureLog(t *testing.T) *syncBuffer {
	t.Helper()
	buf := &syncBuffer{}
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(buf, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })
	return buf
}

// A store read of the pool that takes QUERY_POOL_SLOW_SECONDS (5 by default) or more leaves one line with the route,
// the range, the samples, the time and a hash of the query, and names neither the query's text nor a person.
func TestASlowPoolReadLeavesOneLineWithoutThePersonOrTheQuery(t *testing.T) {
	h, api := newPoolPromAPI(t)
	api.ranged = `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"pod":"a"},"values":[[1764140000,"1"]]}],` +
		`"stats":{"samples":{"totalQueryableSamples":777}}}}`
	slowClock(t, 6*time.Second)
	logs := captureLog(t)
	w := poolGet(h, (*Handler).PoolPrometheusQueryRange, poolSamplesRange+url.QueryEscape(`secret_metric_name`))
	if w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	out := logs.String()
	if n := strings.Count(out, "query pool: slow store read"); n != 1 {
		t.Fatalf("%d slow lines, want 1:\n%s", n, out)
	}
	for _, want := range []string{"route=query_range", "store=prometheus", "took_ms=6000", "outcome=ok", "range_seconds=60", "step_seconds=60", "samples=777", "series=1", "query_hash="} {
		if !strings.Contains(out, want) {
			t.Errorf("line lacks %q:\n%s", want, out)
		}
	}
	if strings.Contains(out, "secret_metric_name") {
		t.Errorf("the query's text is in the line:\n%s", out)
	}
}

// A read under the limit leaves no line.
func TestAFastPoolReadLeavesNoSlowLine(t *testing.T) {
	h, api := newPoolPromAPI(t)
	api.ranged = `{"status":"success","data":{"resultType":"matrix","result":[]}}`
	slowClock(t, time.Second)
	logs := captureLog(t)
	poolGet(h, (*Handler).PoolPrometheusQueryRange, poolSamplesRange+url.QueryEscape(`up`))
	if strings.Contains(logs.String(), "slow store read") {
		t.Fatalf("a 1 s read left a line:\n%s", logs.String())
	}
}

// A slow read that failed leaves its line too, with how it ended: the heaviest reads are the ones the store stops.
func TestASlowPoolReadThatFailedLeavesItsLineWithHowItEnded(t *testing.T) {
	h, _ := newLimitAPI(t, http.StatusServiceUnavailable, `{"status":"error","errorType":"timeout","error":"query timed out in expression evaluation"}`)
	slowClock(t, 7*time.Second)
	logs := captureLog(t)
	w := poolGet(h, (*Handler).PoolPrometheusQueryRange, limitRange+url.QueryEscape(`up`))
	if w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	out := logs.String()
	if n := strings.Count(out, "query pool: slow store read"); n != 1 || !strings.Contains(out, "outcome=limit") || !strings.Contains(out, "took_ms=7000") {
		t.Fatalf("want one line with outcome=limit and took_ms=7000, got:\n%s", out)
	}
}

// Callers that wait on one read of the store leave no line of their own: of three callers of one query, the first reads
// alone and the two that came during it wait for one more read between them, so the store is read twice and the log has
// two lines, not three.
func TestCallersWaitingOnOneReadLeaveNoLineOfTheirOwn(t *testing.T) {
	h, api := newPoolPromAPI(t)
	api.ranged = `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"pod":"a"},"values":[[1764140000,"1"]]}]}}`
	api.pause = 300 * time.Millisecond
	slowClock(t, 6*time.Second)
	logs := captureLog(t)
	target := poolSamplesRange + url.QueryEscape(`same_query`)
	var wg sync.WaitGroup
	call := func() {
		defer wg.Done()
		poolGet(h, (*Handler).PoolPrometheusQueryRange, target)
	}
	wg.Add(1)
	go call()
	for {
		api.mu.Lock()
		n := api.hits["query_range"]
		api.mu.Unlock()
		if n >= 1 {
			break
		}
		time.Sleep(time.Millisecond)
	}
	wg.Add(2)
	go call()
	go call()
	wg.Wait()
	api.mu.Lock()
	reads := api.hits["query_range"]
	api.mu.Unlock()
	if lines := strings.Count(logs.String(), "query pool: slow store read"); lines != reads || reads != 2 {
		t.Fatalf("the store was read %d times and the log has %d lines, want 2 and 2:\n%s", reads, lines, logs.String())
	}
}

func TestQueryPoolSlowAfterReadsItsSwitch(t *testing.T) {
	if got := QueryPoolSlowAfter(); got != 5*time.Second {
		t.Fatalf("default %v", got)
	}
	t.Setenv("QUERY_POOL_SLOW_SECONDS", "12")
	if got := QueryPoolSlowAfter(); got != 12*time.Second {
		t.Fatalf("set %v", got)
	}
	t.Setenv("QUERY_POOL_SLOW_SECONDS", "0")
	if got := QueryPoolSlowAfter(); got != 5*time.Second {
		t.Fatalf("zero %v", got)
	}
}
