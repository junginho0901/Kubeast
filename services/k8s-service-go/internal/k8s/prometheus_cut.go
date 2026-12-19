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
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/flight"
	"k8s.io/client-go/rest"
)

// An answer cut at some series (decodeSeriesCut), read from the store as it arrives: the console's Prometheus reads.
// What a read holds does not depend on how many series the store has.

// promCutAnswer is a read cut at keep series.
type promCutAnswer struct {
	series   []PrometheusQueryResult
	more     int
	bytes    int
	warnings []string // what the store said of the data it left out (trimStoreWarnings), kept with the answer
}

// PrometheusRangeCut is a range answer cut at some series: the kept ones and how many were left out.
type PrometheusRangeCut struct {
	Series   []PrometheusRangeSeries
	More     int
	Warnings []string
}

// PrometheusInstantCut is an instant answer cut at some series.
type PrometheusInstantCut struct {
	Series   []PrometheusQueryResult
	More     int
	Warnings []string
}

// promCutBytes is what keeping a cut answer takes, rounded up: 16 bytes a sample and the labels.
func promCutBytes(key string, series []PrometheusQueryResult) int {
	n := promCacheEntryOverhead + allocBytes(len(key)) + allocBytes(48*cap(series))
	for _, s := range series {
		n += jsonMapBytes(s.Metric) + allocBytes(16*cap(s.Points))
		if s.Text != nil {
			n += 16 + allocBytes(len(*s.Text))
		}
	}
	return n
}

// promCutCache is promQueryCache for answers that are cut: the same coalescing, time to live and bounds, kept apart
// since what it holds is typed. A nil cache only reads.
type promCutCache struct {
	ttl        time.Duration
	maxEntries int
	maxBytes   int
	now        func() time.Time
	reads      flight.Group[*promCutAnswer]
	mu         sync.Mutex
	m          map[string]*list.Element // its Value is a *promCutEntry
	order      list.List
	bytes      int
}

type promCutEntry struct {
	key    string
	ans    *promCutAnswer
	expiry time.Time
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
	c.dropEnded(c.now())
	el, ok := c.m[key]
	if !ok {
		return nil, false
	}
	return el.Value.(*promCutEntry).ans, true
}

func (c *promCutCache) set(key string, ans *promCutAnswer) {
	if c == nil || c.ttl <= 0 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	if el, ok := c.m[key]; ok {
		c.remove(el)
	}
	c.dropEnded(now)
	if ans.bytes > c.maxBytes {
		return
	}
	c.m[key] = c.order.PushBack(&promCutEntry{key: key, ans: ans, expiry: now.Add(c.ttl)})
	c.bytes += ans.bytes
	for c.order.Len() > 1 && (c.order.Len() > c.maxEntries || c.bytes > c.maxBytes) {
		c.remove(c.order.Front())
	}
}

func (c *promCutCache) clear() {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.m = map[string]*list.Element{}
	c.order.Init()
	c.bytes = 0
	c.mu.Unlock()
}

// do returns the answer for key, coalescing concurrent callers and serving a fresh cached one when there is one.
func (c *promCutCache) do(ctx context.Context, key string, fetch func(context.Context) (*promCutAnswer, error)) (*promCutAnswer, error) {
	if c == nil {
		return fetch(ctx)
	}
	if a, ok := c.get(key); ok {
		return a, nil
	}
	a, _, err := c.reads.Do(ctx, key, func(ctx context.Context) (*promCutAnswer, error) {
		if a, ok := c.get(key); ok {
			return a, nil
		}
		a, err := fetch(ctx)
		if err != nil {
			return nil, err
		}
		a.bytes = promCutBytes(key, a.series)
		c.set(key, a)
		return a, nil
	})
	return a, err
}

// promCutKeyTail ends the cache key of an answer cut at keep series.
func promCutKeyTail(keep int) string { return "|cut:" + strconv.Itoa(keep) }

// promFetchCut is promFetch for a read cut at keep series.
func (s *Service) promFetchCut(ctx context.Context, src *promSource, promPath string, keep int) (*promCutAnswer, error) {
	if err := promExternalRead(ctx, src); err != nil {
		return nil, err
	}
	key := promCacheKey(ctx, src, promPath) + promCutKeyTail(keep)
	return s.promCut.do(ctx, key, func(ctx context.Context) (*promCutAnswer, error) {
		var (
			kept     []PrometheusQueryResult
			more     int
			warnings []string
			err      error
		)
		if src.ext != nil {
			kept, more, warnings, err = s.prometheusExternalCut(ctx, src.ext, promPath, keep)
			if err == nil && len(warnings) > 0 {
				logStoreWarnings(ctxClusterID(ctx), promPath, warnings, time.Now())
			}
		} else {
			kept, more, warnings, err = s.prometheusProxyCut(ctx, src.proxy, promPath, keep)
		}
		if err != nil {
			return nil, err
		}
		return &promCutAnswer{series: kept, more: more, warnings: trimStoreWarnings(warnings)}, nil
	})
}

// prometheusExternalCut reads one API call of the external store as it arrives.
func (s *Service) prometheusExternalCut(ctx context.Context, e *promExternal, promPath string, keep int) ([]PrometheusQueryResult, int, []string, error) {
	resp, err := e.send(ctx, promPath)
	if err != nil {
		return nil, 0, nil, fmt.Errorf("%w: prometheus request failed: %v", ErrPrometheusUpstream, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 200))
		return nil, 0, nil, fmt.Errorf("%w: prometheus request failed (status %d): %s", ErrPrometheusUpstream, resp.StatusCode, strings.TrimSpace(string(body)))
	}
	kept, more, warnings, err := decodeSeriesCut(resp.Body, keep)
	return kept, more, warnings, upstreamIfRead(err)
}

// upstreamIfRead says an answer too large or a body that could not be read to its end is the store failing.
func upstreamIfRead(err error) error {
	if err == nil || errors.Is(err, ErrAnswerTooManySamples) || strings.HasPrefix(err.Error(), "parse prometheus response") || strings.HasPrefix(err.Error(), "prometheus query returned status") {
		return err
	}
	if errors.Is(err, errAnswerTooLarge) {
		return fmt.Errorf("%w: prometheus answer is too large (over %d MiB)", ErrPrometheusUpstream, maxAnswerBytes>>20)
	}
	return fmt.Errorf("%w: prometheus request failed: %v", ErrPrometheusUpstream, err)
}

// prometheusProxyCut reads one API call of the Prometheus Service through the API server proxy as it arrives.
func (s *Service) prometheusProxyCut(ctx context.Context, info *promServiceInfo, promPath string, keep int) ([]PrometheusQueryResult, int, []string, error) {
	rc, err := s.proxyClientCtx(ctx)
	if err != nil {
		return nil, 0, nil, err
	}
	body, a := proxyStream(ctx, rc, promProxyRequest(rc, info, promPath))
	if a.err != nil {
		return nil, 0, nil, promProxyError(info, a)
	}
	defer body.Close()
	kept, more, warnings, err := decodeSeriesCut(body, keep)
	return kept, more, warnings, upstreamIfRead(err)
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

// PrometheusQueryRangeCut is PrometheusQueryRange reading the answer as it arrives and keeping the first keep series in
// the order of their labels, with how many more there were. Returns an empty cut if the feature is disabled or
// Prometheus was not discovered.
func (s *Service) PrometheusQueryRangeCut(ctx context.Context, query string, start, end time.Time, stepSeconds, keep int) (PrometheusRangeCut, error) {
	if !PrometheusFeatureEnabled() {
		return PrometheusRangeCut{}, nil
	}
	src := s.getPromSource(ctx)
	if src == nil {
		return PrometheusRangeCut{}, nil
	}
	query, err := src.scoped(query)
	if err != nil {
		return PrometheusRangeCut{}, err
	}
	if stepSeconds <= 0 {
		stepSeconds = 60
	}
	params := url.Values{}
	params.Set("query", query)
	params.Set("start", strconv.FormatInt(start.Unix(), 10))
	params.Set("end", strconv.FormatInt(end.Unix(), 10))
	params.Set("step", strconv.Itoa(stepSeconds))
	ans, err := s.promFetchCut(ctx, src, "/api/v1/query_range?"+params.Encode(), keep)
	if err != nil {
		return PrometheusRangeCut{}, err
	}
	out := PrometheusRangeCut{Series: make([]PrometheusRangeSeries, len(ans.series)), More: ans.more, Warnings: ans.warnings}
	for i, r := range ans.series {
		out.Series[i] = PrometheusRangeSeries{Metric: r.Metric, Points: r.Points}
	}
	return out, nil
}

// PrometheusInstantCut is PrometheusQuery reading the answer as it arrives and keeping the first keep series in the
// order of their labels, with how many more there were.
func (s *Service) PrometheusInstantCut(ctx context.Context, query string, keep int) (PrometheusInstantCut, error) {
	if !PrometheusFeatureEnabled() {
		return PrometheusInstantCut{}, nil
	}
	src := s.getPromSource(ctx)
	if src == nil {
		return PrometheusInstantCut{}, nil
	}
	query, err := src.scoped(query)
	if err != nil {
		return PrometheusInstantCut{}, err
	}
	ans, err := s.promFetchCut(ctx, src, "/api/v1/query?query="+url.QueryEscape(query), keep)
	if err != nil {
		return PrometheusInstantCut{}, err
	}
	return PrometheusInstantCut{Series: ans.series, More: ans.more, Warnings: ans.warnings}, nil
}
