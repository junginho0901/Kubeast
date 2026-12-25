package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
)

// consoleMatrix is a log metric query's answer of series series of points points each.
func consoleMatrix(series, points int) string {
	values := joinedItems(points, func(p int) string { return `[` + strconv.Itoa(1764140000+15*p) + `,"1234"]` })
	return promAnswerOf("matrix", joinedItems(series, func(s int) string {
		return `{"metric":{"pod":"api-` + strconv.Itoa(10000+s) + `"},"values":[` + values + `]}`
	}))
}

// The console server's log store reads at once, each near the store's size cap: the lines of a search and the series of
// a LogQL metric query.
func TestConsoleLogReadsAtOnceStayInMemory(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates hundreds of MiB")
	}
	line := strings.Repeat("x", 170)
	lines := `{"status":"success","data":{"resultType":"streams","result":[{"stream":{"namespace":"ns","pod":"p","container":"c"},"values":[` +
		joinedItems(28<<20/198, func(i int) string { return `["` + strconv.Itoa(1764140000000000000+i) + `","` + line + `"]` }) + `]}]}}`
	span := "&start=2025-11-26T06%3A53%3A20Z&end=2025-11-27T06%3A53%3A20Z"
	for _, c := range []struct {
		name, body, target string
		n                  int
	}{
		{"lines", lines, "/api/v1/logsearch/logql?namespace=ns&limit=5000&q=" + url.QueryEscape(`{pod="p"}`) + span, 10},
		{"metric", consoleMatrix(300, 5500), "/api/v1/logsearch/logql?step=15&q=" + url.QueryEscape(`sum by (pod) (count_over_time({pod="p"}[1m]))`) + span, 5},
	} {
		h := answerHandler(t, c.name, c.body, 0)
		serve := h.ConsoleReadRoom(http.HandlerFunc(h.LogQLSearchAll))
		var ok, busy atomic.Int64
		peak := peakHeap(func() {
			var wg sync.WaitGroup
			for range c.n {
				wg.Add(1)
				go func() {
					defer wg.Done()
					w := &discard{header: http.Header{}, code: http.StatusOK}
					serve.ServeHTTP(w, logSearchRequestAs(c.target, "c1", "", poolReader))
					switch w.code {
					case http.StatusOK:
						ok.Add(1)
					case http.StatusServiceUnavailable:
						busy.Add(1)
					}
				}()
			}
			wg.Wait()
		})
		t.Logf("%d console %s reads of %d MiB: %d answered, %d busy, peak heap %.1f MiB", c.n, c.name, len(c.body)>>20, ok.Load(), busy.Load(), float64(peak)/(1<<20))
		if ok.Load()+busy.Load() != int64(c.n) || ok.Load() == 0 {
			t.Errorf("%s: %d answered, %d busy of %d", c.name, ok.Load(), busy.Load(), c.n)
		}
		if peak > 652<<20 {
			t.Errorf("%s: peak heap %d MiB, over the console pod's GOMEMLIMIT", c.name, peak>>20)
		}
	}
}

// With the console's room all taken, a read of an ordinary size is answered as before and a large one is told to narrow.
func TestOrdinaryConsoleReadsPassAFullRoom(t *testing.T) {
	line := strings.Repeat("x", 170)
	lines := func(n int) string {
		return `{"status":"success","data":{"resultType":"streams","result":[{"stream":{"namespace":"ns","pod":"p","container":"c"},"values":[` +
			joinedItems(n, func(i int) string { return `["` + strconv.Itoa(1764140000000000000+i) + `","` + line + `"]` }) + `]}]}}`
	}
	span := "&start=2025-11-26T06%3A53%3A20Z&end=2025-11-26T07%3A53%3A20Z"
	logs := "/api/v1/logsearch/logql?namespace=ns&limit=5000&q=" + url.QueryEscape(`{pod="p"}`) + span
	promRange := "/api/v1/prometheus/query_range?query=up&start=1764140000&end=1764226400&step=300"
	for _, c := range []struct {
		name, body, target string
		serve              func(*Handler) http.HandlerFunc
		want               int
	}{
		{"1,000 log lines", lines(1000), logs, func(h *Handler) http.HandlerFunc { return h.LogQLSearchAll }, http.StatusOK},
		{"a day of 100 series", largeMatrix(100, 288), promRange, func(h *Handler) http.HandlerFunc { return h.PrometheusQueryRange }, http.StatusOK},
		{"28 MiB of log lines", lines(28 << 20 / 198), logs, func(h *Handler) http.HandlerFunc { return h.LogQLSearchAll }, http.StatusServiceUnavailable},
	} {
		h := answerHandler(t, c.name, c.body, 0)
		h.consoleGateOnce.Do(func() { h.consoleGate = newByteGate(64 << 20) })
		for _, person := range []string{"a", "b"} {
			r, err := h.consoleGate.reserve(context.Background(), person, h.consoleGate.budget/2)
			if err != nil {
				t.Fatal(err)
			}
			defer r.release()
		}
		h.consoleGate.mu.Lock()
		h.consoleGate.over = &reservation{g: h.consoleGate, person: "c"}
		h.consoleGate.mu.Unlock()
		serve := h.consoleGate.lazyMiddleware(100*time.Millisecond, consoleFreeBytes, c.serve(h))
		before := consoleRefusals(t)
		w := httptest.NewRecorder()
		serve.ServeHTTP(w, logSearchRequestAs(c.target, "c1", "", poolReader))
		if w.Code != c.want {
			t.Errorf("%s: %d %.300s, want %d", c.name, w.Code, w.Body.String(), c.want)
		}
		if c.want == http.StatusServiceUnavailable && !strings.Contains(w.Body.String(), "narrow the query") {
			t.Errorf("%s: %.300s", c.name, w.Body.String())
		}
		// the console's own count says a refused read
		if refused := consoleRefusals(t) - before; (refused == 1) != (c.want == http.StatusServiceUnavailable) {
			t.Errorf("%s: %v refusals", c.name, refused)
		}
	}
}

// consoleRefusals is the console's refusals as its registry serves them.
func consoleRefusals(t *testing.T) float64 {
	t.Helper()
	reg := prometheus.NewRegistry()
	reg.MustRegister(ConsoleReadCollectors()...)
	families, err := reg.Gather()
	if err != nil || len(families) != 1 {
		t.Fatal(families, err)
	}
	return families[0].GetMetric()[0].GetCounter().GetValue()
}
