package handler

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// defaultPodBudget is the bytes in flight of the chart's default pod: half of 85 % of 512 MiB.
const defaultPodBudget = 512 << 20 * 85 / 100 / 2

func TestAnInstantReadIsLargeOnlyWhenItsAnswerIsARangeValue(t *testing.T) {
	cost := func(query string) int64 {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/prometheus/query", nil)
		q := r.URL.Query()
		q.Set("query", query)
		r.URL.RawQuery = q.Encode()
		return poolReadCost(r)
	}
	small, large := poolSamplesCost(queryPoolMaxSeries), poolSamplesCost(queryPoolHeldSamples)
	for _, query := range []string{"up", `up{a=~"[0-9]+"}`, "sum(rate(x[5m]))", "max_over_time(x[1h:1m])", "rate(x[5m] offset 1h)",
		`rate({__name__="x"}[5m]) keep_metric_names`} {
		if got := cost(query); got != small {
			t.Errorf("%s costs %d, want the cost of up %d", query, got, small)
		}
	}
	for _, query := range []string{"x[5m]", "x[1h:1m]", "(x[5m])", "x[5m] offset 1h", "x[5m] @ 1764140000",
		// a store's own function, which the parser does not read
		`x{a="b"}[5m] default_rollup`, `WITH (f = x) f[5m]`} {
		want := large
		if strings.Contains(query, "default_rollup") {
			want = small
		}
		if got := cost(query); got != want {
			t.Errorf("%s costs %d, want %d", query, got, want)
		}
	}
}

// dashboard is one person's screen: 44 reads, 12 of them instant rates, sent six at a time as a browser does.
type dashboardLoad struct {
	people, hours, step int
	store               time.Duration
}

// runLoad sends the loads' dashboards through the gate at a fiftieth of the real times (the gate's wait too) and
// returns how many of the reads were refused. Each range answer holds series series.
func runLoad(t *testing.T, l dashboardLoad, series int) (refused, asked int) {
	t.Helper()
	const speed = 50
	g := newByteGate(defaultPodBudget)
	var busy atomic.Int64
	h := g.middleware(queryPoolGateWait/speed, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		room := k8s.ReadRoomOf(r.Context())
		if err := room.Admit(r.Context()); err != nil {
			(&Handler{}).handleError(w, err)
			return
		}
		time.Sleep(l.store / speed)
		samples := 200
		if strings.HasSuffix(r.URL.Path, "query_range") {
			samples = series * (l.hours*3600/l.step + 1)
		}
		if err := room.Grow(r.Context(), samples); err != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		if err := room.Hold(r.Context(), samples, 0); err != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
	}))
	var wg sync.WaitGroup
	for person := range l.people {
		urls := make(chan string, 44)
		for i := range 44 {
			if i%11 < 3 {
				urls <- fmt.Sprintf("/api/v1/prometheus/query?query=sum(rate(x%d[5m]))", i)
			} else {
				urls <- fmt.Sprintf("/api/v1/prometheus/query_range?query=x%d&start=0&end=%d&step=%d", i, l.hours*3600, l.step)
			}
		}
		close(urls)
		asked += 44
		for range 6 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for u := range urls {
					r := httptest.NewRequest(http.MethodGet, u, nil)
					r = r.WithContext(contextWithPerson(r, fmt.Sprintf("u%d", person)))
					w := httptest.NewRecorder()
					h.ServeHTTP(w, r)
					if w.Code == http.StatusServiceUnavailable {
						busy.Add(1)
					}
				}
			}()
		}
	}
	wg.Wait()
	if g.used != 0 || len(g.held) != 0 || len(g.waiting) != 0 || len(g.growing) != 0 || g.over != nil {
		t.Fatalf("left in the gate: %d bytes, %d waiting, %d growing", g.used, len(g.waiting), len(g.growing))
	}
	return int(busy.Load()), asked
}

func TestOrdinaryDashboardsAreNotRefused(t *testing.T) {
	for _, l := range []dashboardLoad{
		{1, 1, 15, time.Second},
		{1, 24, 60, 2500 * time.Millisecond},
		{3, 1, 15, 2500 * time.Millisecond},
		{5, 1, 15, 2500 * time.Millisecond},
		{10, 1, 15, time.Second},
		{10, 24, 60, 2500 * time.Millisecond},
	} {
		refused, asked := runLoad(t, l, queryPoolSeriesGuess)
		t.Logf("%d people, %d h, store %v: %d of %d refused", l.people, l.hours, l.store, refused, asked)
		if refused != 0 {
			t.Errorf("%+v: %d of %d reads refused", l, refused, asked)
		}
	}
	// for the record, answers of 100 series: what the memory of the default pod holds at once
	for _, l := range []dashboardLoad{{5, 1, 15, 2500 * time.Millisecond}, {10, 24, 60, 2500 * time.Millisecond}} {
		refused, asked := runLoad(t, l, 100)
		t.Logf("%d people, %d h, store %v, 100 series an answer: %d of %d refused", l.people, l.hours, l.store, refused, asked)
	}
}

// Twenty range reads at once by one person, of answers near the size cap (more series than guessed): the reads wait
// for room as their answers grow, and the heap stays under the default pod's memory limit.
func TestTwentyReadsThatGrowPastTheirGuessStayInMemory(t *testing.T) {
	for _, c := range []struct{ series, points int }{{45, 11000}, {200, 1441}} {
		t.Setenv("PROMETHEUS_ENABLED", "true")
		t.Setenv("PROMETHEUS_SERVICE", "monitoring/prometheus:9090")
		t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
		body := largeMatrix(c.series, c.points)
		api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, body)
		}))
		h := metricsHandler(t, api.URL)
		g := newByteGate(defaultPodBudget)
		serve := g.middleware(queryPoolGateWait, http.HandlerFunc(h.PoolPrometheusQueryRange))
		var ok, refused, other atomic.Int64
		peak := peakHeap(func() {
			var wg sync.WaitGroup
			for i := range 20 {
				wg.Add(1)
				go func() {
					defer wg.Done()
					r := logSearchRequestAs(fmt.Sprintf("/api/v1/prometheus/query_range?query=up%d&start=1764140000&end=%d&step=1", i, 1764140000+c.points-1), "c1", "", poolReader)
					w := &discard{header: http.Header{}, code: http.StatusOK}
					serve.ServeHTTP(w, r)
					switch w.code {
					case http.StatusOK:
						ok.Add(1)
					case http.StatusServiceUnavailable:
						refused.Add(1)
					default:
						other.Add(1)
					}
				}()
			}
			wg.Wait()
		})
		api.Close()
		t.Logf("20 reads of %d x %d: %d answered, %d busy, peak heap %.1f MiB", c.series, c.points, ok.Load(), refused.Load(), float64(peak)/(1<<20))
		if other.Load() != 0 || ok.Load() == 0 {
			t.Fatalf("%d answered, %d busy, %d other", ok.Load(), refused.Load(), other.Load())
		}
		if peak > 435<<20 {
			t.Errorf("peak heap %d MiB, over the pod's memory limit", peak>>20)
		}
		if g.used != 0 || len(g.growing) != 0 || g.over != nil {
			t.Fatalf("left in the gate: %d bytes, %d growing", g.used, len(g.growing))
		}
	}
}

// contextWithPerson is r's context with a signed in person of that id.
func contextWithPerson(r *http.Request, id string) context.Context {
	return context.WithValue(r.Context(), auth.TokenPayloadContextKey(), auth.TokenPayload{UserID: id})
}
