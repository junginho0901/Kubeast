package k8s

import (
	"container/list"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/flight"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/proxypath"
	"github.com/junginho0901/kubeast/services/pkg/response"
	"k8s.io/client-go/rest"
)

// An answer cut at some series (decodeSeriesCut), read from the store as it arrives: the query pool's reads. What a read
// holds does not depend on how many series the store has.

// promCutAnswer is a read cut at keep series; samples is the store's count, SamplesUnknown when it gave none.
type promCutAnswer struct {
	series  []PrometheusInstantSeries
	more    int
	samples int64
	bytes   int
	// warnings is what the store said about the answer (at most promCutMaxWarnings, each cut at promCutWarningRunes)
	warnings []string
	// infos is the store's "infos" about the query (Prometheus), kept apart and bounded as warnings are
	infos []string
}

const (
	promCutMaxWarnings  = 5
	promCutWarningRunes = 300
)

// promInfoPrefix begins the text of a Prometheus annotation that is an info; Prometheus before 2.54, and Thanos, write it
// among the warnings.
const promInfoPrefix = "PromQL info: "

// promInfosApart moves the infos a store wrote among its warnings to infos; any other text stays a warning.
func promInfosApart(warnings, infos []string) ([]string, []string) {
	var kept []string
	for _, w := range warnings {
		if strings.HasPrefix(w, promInfoPrefix) {
			infos = append(infos, w)
		} else {
			kept = append(kept, w)
		}
	}
	return kept, infos
}

// promCutWarnings is warnings kept for the answer: the first promCutMaxWarnings, each cut to promCutWarningRunes.
func promCutWarnings(warnings []string) []string {
	if len(warnings) == 0 {
		return nil
	}
	if len(warnings) > promCutMaxWarnings {
		warnings = warnings[:promCutMaxWarnings]
	}
	out := make([]string, len(warnings))
	for i, w := range warnings {
		w = response.Answer(w)
		if r := []rune(w); len(r) > promCutWarningRunes {
			w = string(r[:promCutWarningRunes]) + "…"
		}
		out[i] = w
	}
	return out
}

func promWarningsBytes(warnings []string) int {
	n := 0
	for _, w := range warnings {
		n += 16 + allocBytes(len(w))
	}
	return n
}

// PrometheusRangeCut is a range answer cut at some series: the kept ones, how many were left out, and the samples the
// store says it read (SamplesUnknown when it does not say, 0 for an answer the store was not read for).
type PrometheusRangeCut struct {
	Series  []PrometheusRangeSeries
	More    int
	Samples int64
	// Warnings are the store's own warnings about the answer, as promCutWarnings keeps them
	Warnings []string
	Infos    []string
}

// PrometheusInstantCut is an instant answer cut at some series.
type PrometheusInstantCut struct {
	Series []PrometheusInstantSeries
	More   int
	// Warnings are the store's own warnings about the answer, as promCutWarnings keeps them
	Warnings []string
	Infos    []string
}

// promCutBytes is what keeping a cut answer takes, rounded up: 16 bytes a sample, the labels, the histograms.
func promCutBytes(key string, series []PrometheusInstantSeries) int {
	n := promCacheEntryOverhead + allocBytes(len(key)) + allocBytes(80*cap(series))
	for _, s := range series {
		n += jsonMapBytes(s.Metric) + allocBytes(16*cap(s.Points))
		for _, h := range s.Histograms {
			n += 64 + allocBytes(32*cap(h.Buckets))
		}
		if s.Histogram != nil {
			n += 64 + allocBytes(32*cap(s.Histogram.Buckets))
		}
		if s.Text != nil {
			n += 16 + allocBytes(len(*s.Text))
		}
	}
	return n
}

// promCutCache is promQueryCache for answers that are cut: the same coalescing, time to live and bounds, kept apart
// since what it holds is typed.
type promCutCache struct {
	ttl        time.Duration
	maxEntries int
	maxBytes   int
	now        func() time.Time
	reads      flight.Group[*promCutRead]
	mu         sync.Mutex
	m          map[string]*list.Element
	order      list.List
	bytes      int
}

type promCutEntry struct {
	key    string
	ans    *promCutAnswer
	expiry time.Time
}

type promCutRead struct {
	ans     *promCutAnswer
	ran     bool
	counted atomic.Bool
}

func newPromCutCache(ttl time.Duration) *promCutCache {
	return &promCutCache{ttl: ttl, maxEntries: promQueryCacheMaxEntries, maxBytes: promQueryCacheMaxBytes, now: time.Now, m: map[string]*list.Element{}}
}

func (c *promCutCache) remove(el *list.Element) {
	e := c.order.Remove(el).(*promCutEntry)
	delete(c.m, e.key)
	c.bytes -= e.ans.bytes
}

func (c *promCutCache) dropEnded(now time.Time) {
	for el := c.order.Front(); el != nil && now.After(el.Value.(*promCutEntry).expiry); el = c.order.Front() {
		c.remove(el)
	}
}

func (c *promCutCache) get(key string) (*promCutAnswer, bool) {
	if c == nil || c.ttl <= 0 {
		return nil, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	c.dropEnded(now)
	el, ok := c.m[key]
	if !ok {
		return nil, false
	}
	return el.Value.(*promCutEntry).ans, true
}

// set keeps ans under key and says whether it did: not with the cache off, nor for an answer alone larger than maxBytes.
func (c *promCutCache) set(key string, ans *promCutAnswer) bool {
	if c == nil || c.ttl <= 0 {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	if el, ok := c.m[key]; ok {
		c.remove(el)
	}
	c.dropEnded(now)
	if ans.bytes > c.maxBytes {
		return false
	}
	c.m[key] = c.order.PushBack(&promCutEntry{key: key, ans: ans, expiry: now.Add(c.ttl)})
	c.bytes += ans.bytes
	for c.order.Len() > 1 && (c.order.Len() > c.maxEntries || c.bytes > c.maxBytes) {
		c.remove(c.order.Front())
	}
	promCacheBytes.WithLabelValues("cut").Set(float64(c.bytes))
	promCacheEntries.WithLabelValues("cut").Set(float64(c.order.Len()))
	return true
}

func (c *promCutCache) clear() {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.m = map[string]*list.Element{}
	c.order.Init()
	c.bytes = 0
	promCacheBytes.WithLabelValues("cut").Set(0)
	promCacheEntries.WithLabelValues("cut").Set(0)
	c.mu.Unlock()
}

// doCtxRan is promQueryCache.doCtxRan for a cut answer; a nil cache only reads.
func (c *promCutCache) doCtxRan(ctx context.Context, key string, fetch func(context.Context) (*promCutAnswer, error)) (*promCutAnswer, bool, error) {
	if c == nil {
		a, err := fetch(ctx)
		return a, err == nil, err
	}
	if a, ok := c.get(key); ok {
		observePromRead(ctx, "cut", false, false)
		return a, false, nil
	}
	r, _, err := c.reads.Do(ctx, key, func(ctx context.Context) (*promCutRead, error) {
		if a, ok := c.get(key); ok {
			return &promCutRead{ans: a}, nil
		}
		a, err := fetch(ctx)
		if err != nil {
			return nil, err
		}
		a.bytes = promCutBytes(key, a.series) + promWarningsBytes(a.warnings) + promWarningsBytes(a.infos)
		if c.set(key, a) {
			observePromCache(ctx, "cut", "store")
		}
		return &promCutRead{ans: a, ran: true}, nil
	})
	if err != nil {
		return nil, false, err
	}
	counted := r.ran && r.counted.CompareAndSwap(false, true)
	observePromRead(ctx, "cut", r.ran, counted)
	return r.ans, counted, nil
}

// promCutKeyTail ends the cache key of an answer cut at keep series.
func promCutKeyTail(keep int) string { return "|cut:" + strconv.Itoa(keep) }

// promFetchCut is promFetchRan for a read cut at keep series.
func (s *Service) promFetchCut(ctx context.Context, src *promSource, promPath string, keep int) (*promCutAnswer, bool, error) {
	if err := promExternalRead(ctx, src); err != nil {
		return nil, false, err
	}
	key := promCacheKey(ctx, src, promPath) + promCutKeyTail(keep)
	ctx = withPromKind(ctx, src)
	ans, ran, err := s.promCut.doCtxRan(ctx, key, func(ctx context.Context) (*promCutAnswer, error) {
		var (
			kept     []PrometheusInstantSeries
			more     int
			samples  int64
			warnings []string
			infos    []string
			err      error
		)
		if room := ReadRoomOf(ctx); room != nil {
			// the room is the first caller's: it stays while the read goes on for those who joined it
			defer room.Pin()()
			if err := room.Admit(ctx); err != nil {
				return nil, err
			}
		}
		began := ReadClock()
		if src.ext != nil {
			kept, more, samples, warnings, err = s.prometheusExternalCut(ctx, src.ext, promPath, keep, &infos)
		} else {
			kept, more, samples, warnings, err = s.prometheusProxyCut(ctx, src.proxy, promPath, keep, &infos)
		}
		warnings, infos = promInfosApart(warnings, infos)
		if src.ext != nil && err == nil && len(warnings) > 0 {
			logStoreWarnings(ctxClusterID(ctx), promPath, warnings, time.Now())
		}
		// once for the read the store was asked, whatever number of callers wait on it
		observeStoreRead(ctx, began, samples, len(kept)+more, err)
		if err != nil {
			return nil, lateForRoom(ctx, err)
		}
		return &promCutAnswer{series: kept, more: more, samples: samples, warnings: promCutWarnings(warnings), infos: promCutWarnings(infos)}, nil
	})
	if room := ReadRoomOf(ctx); room != nil && err == nil {
		samples, histogram := seriesSamples(ans.series)
		if err := room.Hold(ctx, samples, histogram); err != nil {
			return nil, false, err
		}
	}
	return ans, ran, err
}

// growRoomOf grows the room of ctx's read as its answer arrives; nil where ctx has none.
func growRoomOf(ctx context.Context) func(int) error {
	room := ReadRoomOf(ctx)
	if room == nil {
		return nil
	}
	return func(samples int) error { return room.Grow(ctx, samples) }
}

// prometheusExternalCut reads one API call of the external store as it arrives.
func (s *Service) prometheusExternalCut(ctx context.Context, e *promExternal, promPath string, keep int, infos *[]string) ([]PrometheusInstantSeries, int, int64, []string, error) {
	resp, err := e.send(ctx, promPath)
	if err != nil {
		return nil, 0, SamplesUnknown, nil, fmt.Errorf("%w: prometheus request failed: %v", ErrPrometheusUpstream, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		if limit := queryLimitError(ctx, resp.StatusCode, string(body)); limit != nil {
			return nil, 0, SamplesUnknown, nil, limit
		}
		return nil, 0, SamplesUnknown, nil, fmt.Errorf("%w: prometheus request failed (status %d): %s", ErrPrometheusUpstream, resp.StatusCode, storeBody(body, 200))
	}
	kept, more, samples, warnings, err := decodeSeriesCutGrowing(resp.Body, keep, growRoomOf(ctx), infos)
	return kept, more, samples, warnings, upstreamIfRead(err)
}

// upstreamIfRead says an answer too large or a body that could not be read to its end is the store failing.
func upstreamIfRead(err error) error {
	if err == nil || errors.Is(err, ErrTooManySamples) || errors.Is(err, ErrReadRoom) || strings.HasPrefix(err.Error(), "parse prometheus response") || strings.HasPrefix(err.Error(), "prometheus query returned status") {
		return err
	}
	if errors.Is(err, errAnswerTooLarge) {
		return fmt.Errorf("%w: prometheus answer is too large (over %d MiB)", ErrPrometheusUpstream, maxAnswerBytes>>20)
	}
	return fmt.Errorf("%w: prometheus request failed: %v", ErrPrometheusUpstream, err)
}

// prometheusProxyCut reads one API call of the Prometheus Service through the API server proxy as it arrives.
func (s *Service) prometheusProxyCut(ctx context.Context, info *promServiceInfo, promPath string, keep int, infos *[]string) ([]PrometheusInstantSeries, int, int64, []string, error) {
	rc, err := s.proxyClientCtx(ctx)
	if err != nil {
		return nil, 0, SamplesUnknown, nil, err
	}
	body, a := proxyStream(ctx, rc, promProxyRequest(rc, info, promPath))
	if a.err != nil {
		if !a.cluster && proxypath.NotFollowed(a.err) == nil {
			if limit := queryLimitError(ctx, a.code, a.bodyText()); limit != nil {
				return nil, 0, SamplesUnknown, nil, limit
			}
		}
		return nil, 0, SamplesUnknown, nil, promProxyError(info, a)
	}
	defer body.Close()
	kept, more, samples, warnings, err := decodeSeriesCutGrowing(body, keep, growRoomOf(ctx), infos)
	return kept, more, samples, warnings, upstreamIfRead(err)
}

// promProxyRequest is the request for promPath ("/api/v1/query?query=up") of the Service info on rc.
func promProxyRequest(rc *rest.RESTClient, info *promServiceInfo, promPath string) *rest.Request {
	req := rc.Get().AbsPath(info.proxyBase())
	if idx := strings.Index(promPath, "?"); idx >= 0 {
		req = req.Suffix(promPath[:idx])
		params, _ := url.ParseQuery(promPath[idx+1:])
		for k, vals := range params {
			for _, v := range vals {
				req = req.Param(k, v)
			}
		}
		return req
	}
	return req.Suffix(promPath)
}

// PrometheusQueryRangeCut is PrometheusQueryRangeStats reading the answer as it arrives and keeping the first keep
// series in the order of their labels, with how many more there were.
func (s *Service) PrometheusQueryRangeCut(ctx context.Context, query string, start, end time.Time, stepSeconds, keep int) (PrometheusRangeCut, error) {
	none := PrometheusRangeCut{Samples: SamplesUnknown}
	if !PrometheusFeatureEnabled() {
		return none, nil
	}
	src := s.getPromSource(ctx)
	if src == nil {
		return none, nil
	}
	query, err := src.scoped(ctx, query)
	if err != nil {
		return none, err
	}
	if stepSeconds <= 0 {
		stepSeconds = 60
	}
	params := url.Values{}
	params.Set("query", query)
	params.Set("start", strconv.FormatInt(start.Unix(), 10))
	params.Set("end", strconv.FormatInt(end.Unix(), 10))
	params.Set("step", strconv.Itoa(stepSeconds))
	params.Set("stats", "all")
	addStoreTimeout(ctx, params)
	ans, ran, err := s.promFetchCut(ctx, src, "/api/v1/query_range?"+params.Encode(), keep)
	if err != nil {
		return none, err
	}
	warnings, infos := s.warnedInfos(ctx, src, ans.warnings, ans.infos)
	out := PrometheusRangeCut{Series: make([]PrometheusRangeSeries, len(ans.series)), More: ans.more, Samples: ans.samples, Warnings: warnings, Infos: infos}
	if out.Samples >= 0 && !ran {
		out.Samples = 0
	}
	for i, r := range ans.series {
		out.Series[i] = PrometheusRangeSeries{Metric: r.Metric, Points: r.Points, Histograms: r.Histograms}
	}
	return out, nil
}

// PrometheusInstantCut is an instant query (at the store's now, or at the time given) read as it arrives and cut at
// keep series, each as PrometheusQueryAtMilli reads it.
func (s *Service) PrometheusInstantCut(ctx context.Context, query string, at time.Time, atGiven bool, keep int) (PrometheusInstantCut, error) {
	if !PrometheusFeatureEnabled() {
		return PrometheusInstantCut{}, nil
	}
	src := s.getPromSource(ctx)
	if src == nil {
		return PrometheusInstantCut{}, nil
	}
	query, err := src.scoped(ctx, query)
	if err != nil {
		return PrometheusInstantCut{}, err
	}
	path := "/api/v1/query?query=" + url.QueryEscape(query)
	if atGiven {
		path += "&time=" + milliSecondsText(at.UnixMilli())
	}
	if d, _ := ctx.Value(storeTimeoutKey{}).(time.Duration); d > 0 {
		timeout := url.Values{}
		addStoreTimeout(ctx, timeout)
		path += "&" + timeout.Encode()
	}
	ans, _, err := s.promFetchCut(ctx, src, path, keep)
	if err != nil {
		return PrometheusInstantCut{}, err
	}
	warnings, infos := s.warnedInfos(ctx, src, ans.warnings, ans.infos)
	return PrometheusInstantCut{Series: ans.series, More: ans.more, Warnings: warnings, Infos: infos}, nil
}
