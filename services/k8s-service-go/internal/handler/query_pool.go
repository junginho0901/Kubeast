package handler

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"golang.org/x/time/rate"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// The query pool is k8s-service run as SERVER_ROLE=query (routes.RegisterQuery): the dashboards module's panels and
// variables read the metrics and log stores there, behind the gateway's /api/v1/obs/, so a crowd refreshing dashboards
// takes the pool's memory and not the console's. Its instant and range queries are the console's with two
// differences: a range's times are whole Unix seconds or the request is refused, and an answer keeps at most
// queryPoolMaxSeries series and says how many it left out; an instant query's time is read as the console's route reads
// it (instantTime), so the pool off answers the same. Each person has
// QUERY_POOL_PER_PERSON_PER_MINUTE of the pool's Prometheus reads a minute on each of its pods.
const (
	// queryPoolMaxSeries is the series an answer keeps, as the panels draw at most so many (Grafana's "too many
	// series" line); the rest are counted in "more".
	queryPoolMaxSeries = 200
	// queryPoolMaxSteps is Prometheus's own limit of a range query, (end - start) / step ("exceeded maximum
	// resolution of 11,000 points per timeseries"): the pool refuses a longer one first, in its own words.
	queryPoolMaxSteps = 11000
	// queryPoolPerMinuteDefault is the chart's modules.dashboards.queryPool.perPersonPerMinute: a 12-panel dashboard
	// refreshed every 30 s in two tabs asks 48 a minute.
	queryPoolPerMinuteDefault = 240
	// queryPoolSweepEvery is how often the limit forgets the people whose minute is whole again.
	queryPoolSweepEvery = time.Minute
)

var queryPoolRefusals = prometheus.NewCounterVec(prometheus.CounterOpts{
	Name: "kubeast_query_pool_refusals_total",
	Help: "Prometheus reads the query pool (SERVER_ROLE=query) refused since start-up: reason per_person at a person's " +
		"reads a minute on this pod (429), points for a range of more points per series than Prometheus answers (400), " +
		"busy for an instant or range read that found no room for its answer in 10 s (503).",
	ConstLabels: prometheus.Labels{"service": "k8s"},
}, []string{"reason"})

var queryPoolSeriesCut = prometheus.NewCounter(prometheus.CounterOpts{
	Name:        "kubeast_query_pool_series_cut_total",
	Help:        "Query pool answers cut at 200 series since start-up; each says how many series it left out (more).",
	ConstLabels: prometheus.Labels{"service": "k8s"},
})

func init() {
	for _, reason := range []string{"per_person", "points", "busy"} {
		queryPoolRefusals.WithLabelValues(reason)
	}
}

// QueryPoolCollectors are the query pool's counts, for the registry of a server of role query only.
func QueryPoolCollectors() []prometheus.Collector {
	return append(append([]prometheus.Collector{queryPoolRefusals, queryPoolSeriesCut, queryOriginReads}, k8s.PromCacheCollectors()...), queryPoolFoldCollectors()...)
}

// QueryPerPersonPerMinute is QUERY_POOL_PER_PERSON_PER_MINUTE, queryPoolPerMinuteDefault when unset or below 1.
func QueryPerPersonPerMinute() int {
	if n := pkgconfig.GetEnvInt("QUERY_POOL_PER_PERSON_PER_MINUTE", queryPoolPerMinuteDefault); n >= 1 {
		return n
	}
	return queryPoolPerMinuteDefault
}

// queryPoolSlowDefault is QUERY_POOL_SLOW_SECONDS' default: a store read that takes longer leaves one log line.
const queryPoolSlowDefault = 5

// QueryPoolMaxSteps is QUERY_POOL_MAX_RANGE_STEPS, queryPoolMaxSteps (Prometheus's own 11,000 points per series) when
// unset or below 1: the most steps (range / step) a range read may ask, refused before the store is asked.
func QueryPoolMaxSteps() int {
	if n := pkgconfig.GetEnvInt("QUERY_POOL_MAX_RANGE_STEPS", queryPoolMaxSteps); n >= 1 {
		return n
	}
	return queryPoolMaxSteps
}

// QueryPoolStoreTimeout is QUERY_POOL_STORE_TIMEOUT_SECONDS, k8s.StoreTimeoutCeiling (the store clients' 15 s less a
// margin, so the store stops a query and says so before the client gives up) when unset or below 1: the timeout the pool
// sends Prometheus with each instant and range read. A larger value is cut to that ceiling where it is sent.
func QueryPoolStoreTimeout() time.Duration {
	if n := pkgconfig.GetEnvInt("QUERY_POOL_STORE_TIMEOUT_SECONDS", 0); n >= 1 {
		return time.Duration(n) * time.Second
	}
	return k8s.StoreTimeoutCeiling()
}

// QueryPoolSlowAfter is QUERY_POOL_SLOW_SECONDS, queryPoolSlowDefault when unset or below 1.
func QueryPoolSlowAfter() time.Duration {
	if n := pkgconfig.GetEnvInt("QUERY_POOL_SLOW_SECONDS", queryPoolSlowDefault); n >= 1 {
		return time.Duration(n) * time.Second
	}
	return queryPoolSlowDefault * time.Second
}

// logSlowPoolRead leaves one line for a store read of the pool that took QueryPoolSlowAfter or longer: the route, the
// store, how long, the range and the counts the caller gives, and a short hash of the query. It names no person, no
// cluster and no query text (the label rule of client_wait_metrics.go).
// It is told of each read the store was really asked, once for all the callers that waited on it (k8s.WithSlowRead), and of
// one that failed too, with how it ended (outcome ok, limit, timeout or error).
func slowPoolRead(route, query string, attrs ...any) k8s.SlowRead {
	sum := sha256.Sum256([]byte(query))
	hash := hex.EncodeToString(sum[:6])
	return func(took time.Duration, samples int64, series int, outcome string) {
		if took < QueryPoolSlowAfter() {
			return
		}
		args := append([]any{"route", route, "store", "prometheus", "took_ms", took.Milliseconds(), "outcome", outcome, "query_hash", hash, "samples", samples, "series", series}, attrs...)
		slog.Warn("query pool: slow store read", args...)
	}
}

// QueryLimit is each person's reads a minute on this pod: a bucket of perMinute that fills again at perMinute a
// minute, so a dashboard opened with all its panels at once is taken whole. It is kept per pod, so with n pods a person
// may read up to n times as much; a person whose bucket is full again is forgotten at the next sweep.
type QueryLimit struct {
	perMinute int
	now       func() time.Time

	mu     sync.Mutex
	people map[string]*rate.Limiter
	swept  time.Time
}

// NewQueryLimit is a limit of perMinute reads a minute for each person.
func NewQueryLimit(perMinute int) *QueryLimit {
	if perMinute < 1 {
		perMinute = queryPoolPerMinuteDefault
	}
	return &QueryLimit{perMinute: perMinute, now: time.Now, people: map[string]*rate.Limiter{}}
}

// take takes one read of person's bucket, or says how long until one is there.
func (l *QueryLimit) take(person string) (bool, time.Duration) {
	now := l.now()
	l.mu.Lock()
	defer l.mu.Unlock()
	if now.Sub(l.swept) >= queryPoolSweepEvery {
		for p, lim := range l.people {
			if lim.TokensAt(now) >= float64(l.perMinute) {
				delete(l.people, p)
			}
		}
		l.swept = now
	}
	lim, ok := l.people[person]
	if !ok {
		lim = rate.NewLimiter(rate.Every(time.Minute/time.Duration(l.perMinute)), l.perMinute)
		l.people[person] = lim
	}
	res := lim.ReserveN(now, 1)
	if wait := res.DelayFrom(now); wait > 0 {
		res.CancelAt(now)
		return false, wait
	}
	return true, 0
}

// Middleware answers a read past the person's minute 429 with the limit in its words and a Retry-After in whole
// seconds, rounded up (RFC 9110), and hands every other read on.
func (l *QueryLimit) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		payload, _ := auth.FromContext(r.Context())
		if !l.allow(w, payload.UserID) {
			return
		}
		next.ServeHTTP(w, r)
	})
}

// allow takes one read of person's minute; past it, it answers the refusal (Middleware's 429) and says false. A route
// that reads the store only on some requests (the exemplars, nothing read while the cluster's signal links are off)
// takes it right before that read.
func (l *QueryLimit) allow(w http.ResponseWriter, person string) bool {
	if ok, wait := l.take(person); !ok {
		queryPoolRefusals.WithLabelValues("per_person").Inc()
		seconds := int(math.Ceil(wait.Seconds()))
		w.Header().Set("Retry-After", strconv.Itoa(seconds))
		response.Error(w, http.StatusTooManyRequests, fmt.Sprintf("too many dashboard queries: %d a minute for each person on this server; the next in %d s", l.perMinute, seconds))
		return false
	}
	return true
}

// wholeSeconds reads the parameter name as whole seconds ("1764140000", or "1764140000.000" as a client that writes a
// float sends it): given false when it is not there, an error for anything else (a fraction, a date, a duration, a
// negative number), where the console's route reads its default instead.
func wholeSeconds(q url.Values, name string) (int64, bool, error) {
	v := strings.TrimSpace(q.Get(name))
	if v == "" {
		return 0, false, nil
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil || f != math.Trunc(f) || f < 0 || f > 1<<53 {
		return 0, true, fmt.Errorf("%s must be whole seconds (got %q)", name, v)
	}
	return int64(f), true, nil
}

// PoolPrometheusQuery backs the query pool's GET /api/v1/prometheus/query: PrometheusQuery's answer, at time when the
// request names one (Prometheus's own parameter and forms, instantTime) and at the store's now otherwise, cut at
// queryPoolMaxSeries series.
func (h *Handler) PoolPrometheusQuery(w http.ResponseWriter, r *http.Request) {
	h.poolPrometheusQuery(w, r, nil)
}

// poolPrometheusQuery is PoolPrometheusQuery with the pool's options (p, nil: none): with NamespaceScope a grant
// limited to namespaces reads its namespaces' series (QueryPool.promRead).
func (h *Handler) poolPrometheusQuery(w http.ResponseWriter, r *http.Request, p *QueryPool) {
	ctx := r.Context()
	q := r.URL.Query()
	query := q.Get("query")
	if query == "" {
		response.JSON(w, http.StatusBadRequest, map[string]string{"detail": "query parameter required"})
		return
	}
	at, atGiven, err := instantTime(q)
	if err != nil {
		response.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	if !h.svc.PrometheusAvailable(ctx) {
		response.JSON(w, http.StatusOK, map[string]interface{}{"available": false, "results": []interface{}{}})
		return
	}
	ctx, scope, ok := p.promRead(w, r)
	if !ok {
		return
	}
	ctx = k8s.WithStoreTimeout(ctx, QueryPoolStoreTimeout())
	ctx = k8s.WithSlowRead(ctx, slowPoolRead("query", query))
	cut, err := h.svc.PrometheusInstantCut(ctx, query, at, atGiven, queryPoolMaxSeries)
	if err != nil {
		h.handleError(w, err)
		return
	}
	// the items are built without the histograms, which are then written without a map a bucket
	series := withoutHistograms(cut.Series)
	var items []map[string]interface{}
	if atGiven {
		items = instantItems(series)
	} else {
		results := make([]k8s.PrometheusQueryResult, len(series))
		for i, s := range series {
			results[i] = k8s.PrometheusQueryResult(s)
		}
		items = queryResultItems(results)
	}
	for i := range items {
		withKeptHistograms(items[i], cut.Series[i].Histogram, cut.Series[i].Histograms)
	}
	answer := cutAnswer(items, cut.More)
	withWarnings(answer, cut.Warnings)
	withInfos(answer, cut.Infos)
	p.scoped(ctx, answer, scope, query)
	response.JSON(w, http.StatusOK, answer)
}

// PoolPrometheusQueryRange backs the query pool's GET /api/v1/prometheus/query_range: PrometheusQueryRange's answer,
// with start, end and step required in whole seconds (no default range), at most queryPoolMaxSteps steps, cut at
// queryPoolMaxSeries series. The times are sent as given: the screen aligns them to the step in the dashboard's time
// zone, so the same panel of everyone looking at it is one key of the service's query cache within a step.
func (h *Handler) PoolPrometheusQueryRange(w http.ResponseWriter, r *http.Request) {
	h.poolPrometheusQueryRange(w, r, nil)
}

// poolPrometheusQueryRange is PoolPrometheusQueryRange with the pool's options (p, nil: none).
func (h *Handler) poolPrometheusQueryRange(w http.ResponseWriter, r *http.Request, p *QueryPool) {
	ctx := r.Context()
	q := r.URL.Query()
	query := q.Get("query")
	if query == "" {
		response.JSON(w, http.StatusBadRequest, map[string]string{"detail": "query parameter required"})
		return
	}
	start, end, step, ok := poolRange(w, q)
	if !ok {
		return
	}
	if !h.svc.PrometheusAvailable(ctx) {
		response.JSON(w, http.StatusOK, map[string]interface{}{"available": false, "results": []interface{}{}})
		return
	}
	ctx, scope, ok := p.promRead(w, r)
	if !ok {
		return
	}
	ctx = k8s.WithStoreTimeout(ctx, QueryPoolStoreTimeout())
	ctx = k8s.WithSlowRead(ctx, slowPoolRead("query_range", query, "range_seconds", end-start, "step_seconds", step))
	cut, err := h.svc.PrometheusQueryRangeCut(ctx, query, time.Unix(start, 0), time.Unix(end, 0), int(step), queryPoolMaxSeries)
	if err != nil {
		h.handleError(w, err)
		return
	}
	items := make([]map[string]interface{}, 0, len(cut.Series))
	for _, res := range cut.Series {
		item := map[string]interface{}{"metric": res.Metric, "points": withoutNonFinite(res.Points)}
		withKeptHistograms(item, nil, res.Histograms)
		items = append(items, item)
	}
	answer := cutAnswer(items, cut.More)
	withWarnings(answer, cut.Warnings)
	withInfos(answer, cut.Infos)
	if cut.Samples >= 0 {
		// what the store says it read for this answer; absent when it does not say, which the screen shows as unknown
		answer["samples"] = cut.Samples
	}
	p.scoped(ctx, answer, scope, query)
	response.JSON(w, http.StatusOK, answer)
}

// poolRange reads a range read's start, end and step, each required in whole seconds, at most queryPoolMaxSteps steps;
// ok false: refused with a 400 in its words, answered.
func poolRange(w http.ResponseWriter, q url.Values) (start, end, step int64, ok bool) {
	var times [3]int64
	for i, name := range []string{"start", "end", "step"} {
		n, given, err := wholeSeconds(q, name)
		if err == nil && !given {
			err = fmt.Errorf("%s is required, in whole seconds", name)
		}
		if err != nil {
			response.Error(w, http.StatusBadRequest, err.Error())
			return 0, 0, 0, false
		}
		times[i] = n
	}
	start, end, step = times[0], times[1], times[2]
	switch {
	case step < 1:
		response.Error(w, http.StatusBadRequest, "step must be 1 second or more")
		return 0, 0, 0, false
	case end < start:
		response.Error(w, http.StatusBadRequest, "end must not be before start")
		return 0, 0, 0, false
	case (end-start)/step > int64(QueryPoolMaxSteps()):
		queryPoolRefusals.WithLabelValues("points").Inc()
		response.Error(w, http.StatusBadRequest, fmt.Sprintf("the range is %d steps and Prometheus takes at most %d: take a longer step", (end-start)/step, QueryPoolMaxSteps()))
		return 0, 0, 0, false
	}
	return start, end, step, true
}

// cutAnswer is the answer of items the store's answer was already cut to (k8s.PrometheusQueryRangeCut): the series
// kept, and "more", the number the cut left out, when it left any out.
func cutAnswer(items []map[string]interface{}, more int) map[string]interface{} {
	answer := map[string]interface{}{"available": true, "results": items}
	if more > 0 {
		queryPoolSeriesCut.Inc()
		answer["more"] = more
	}
	return answer
}

// withWarnings puts what the store said about the answer under "warnings"; no key when it said nothing.
func withWarnings(answer map[string]interface{}, warnings []string) {
	if len(warnings) > 0 {
		answer["warnings"] = warnings
	}
}

// withInfos puts the store's remarks on the query under "infos", apart from the warnings; no key when it gave none.
func withInfos(answer map[string]interface{}, infos []string) {
	if len(infos) > 0 {
		answer["infos"] = infos
	}
}

// withoutNonFinite is points without the samples whose value is NaN or an infinity (a range answer leaves them out).
// The slice is the answer's own, which others may hold: it is returned as it is when there is nothing to leave out.
func withoutNonFinite(points []k8s.PrometheusRangePoint) []k8s.PrometheusRangePoint {
	for i, p := range points {
		if promJSONValue(p.V) != nil {
			continue
		}
		out := make([]k8s.PrometheusRangePoint, i, len(points))
		copy(out, points[:i])
		for _, q := range points[i+1:] {
			if promJSONValue(q.V) != nil {
				out = append(out, q)
			}
		}
		return out
	}
	if points == nil {
		return []k8s.PrometheusRangePoint{}
	}
	return points
}
