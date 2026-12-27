package k8s

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/proxypath"
	"golang.org/x/sync/singleflight"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// ========== Prometheus Client ==========
//
// Discovers Prometheus in the TARGET cluster (the one pointed to by kubeconfig)
// and queries it via the K8s API server service proxy. This works regardless of
// whether this service runs inside or outside the target cluster.
//
// Path format: /api/v1/namespaces/{ns}/services/{svc}:{port}/proxy/...
//
// If Prometheus is not found, all queries gracefully return empty results.

// PrometheusQueryResult represents a single result from a Prometheus instant query.
type PrometheusQueryResult struct {
	Metric map[string]interface{} // label set
	Value  float64                // scalar value
	// the samples of a range-vector expression (x[5m]), nil for an instant vector
	Points []PrometheusRangePoint
	// the text of a string expression, nil for every other
	Text *string
	// a native histogram sample (the API's "histogram"), nil for every other
	Histogram *PrometheusHistogramSample
	// the native histogram samples of a range-vector expression (the API's "histograms")
	Histograms []PrometheusHistogramSample
}

// prometheusResponse represents the JSON response from Prometheus query API.
type prometheusResponse struct {
	Status string `json:"status"`
	Data   struct {
		ResultType string                   `json:"resultType"`
		Result     []map[string]interface{} `json:"result"`
		// Stats: what a store that was asked with stats=all says it read (Prometheus; others may leave it out).
		Stats *struct {
			Samples struct {
				TotalQueryableSamples *int64 `json:"totalQueryableSamples"`
			} `json:"samples"`
		} `json:"stats"`
	} `json:"data"`
	// Warnings: what a store that answered with part of the data says it left out (Thanos with partial_response on,
	// its default, when a store did not answer).
	Warnings []string `json:"warnings"`
	// IsPartial: VictoriaMetrics' cluster mark of the same (promPartialWarning).
	IsPartial bool `json:"isPartial"`
}

// promServiceInfo holds the discovered Prometheus service location; Path is
// where the API sits on it ("" for Prometheus, "/select/0/prometheus" for a
// VictoriaMetrics cluster's vmselect).
type promServiceInfo struct {
	Namespace string
	Name      string
	Port      int32
	Path      string
	// valueNotApplied: the registration names a cluster value or a tenant for this Service, which a query through the
	// API server's proxy does not carry: a grant of the whole cluster reads it with a warning, one limited to
	// namespaces is refused (ErrPrometheusServiceValue).
	valueNotApplied bool
	// refused: the discovery counted it found on the API server's 403 alone, with no answer of its own
	refused bool
	// unanswered: not answering (marked for Kubeast, or the only one there), taken all the same so that its reads say why
	unanswered bool
	// others: the Services beside this one that the same discovery step also took for a candidate
	others int
}

// proxyBase is the API server proxy path to the store's API root.
func (i *promServiceInfo) proxyBase() string {
	return fmt.Sprintf("/api/v1/namespaces/%s/services/%s:%d/proxy%s", i.Namespace, i.Name, i.Port, i.Path)
}

// same says a and b are one Service port.
func (i *promServiceInfo) same(o *promServiceInfo) bool {
	return i.Namespace == o.Namespace && i.Name == o.Name && i.Port == o.Port
}

// ref is the Service as the settings write it.
func (i *promServiceInfo) ref() string {
	return fmt.Sprintf("%s/%s:%d%s", i.Namespace, i.Name, i.Port, i.Path)
}

// promCache holds Prometheus discovery state for a single cluster. One lives on
// each clientBundle, so one cluster's discovered Prometheus location can never
// leak into another (a real bug when the picker switches to a cluster without
// Prometheus: the stale location 500s against the new cluster's API proxy).
type promCache struct {
	mu  sync.RWMutex
	svc *promServiceInfo
	// unanswered: svc did not answer the last discovery and is still there, so it is kept and looked for again soon
	unanswered bool
	probed     bool
	probedAt   time.Time
	search     singleflight.Group // searchOnce
}

// A cluster's promCache lives on its clientBundle, so a kubeconfig rotation that
// rebuilds the bundle (see Service.Invalidate) drops the cache automatically —
// the next query re-discovers Prometheus in the fresh cluster.

const (
	promCacheTTL = 10 * time.Minute
	// promMissTTL is for a discovery that found nothing, failed or ran out of time: a Prometheus starting up shows within it.
	promMissTTL = time.Minute
)

// discoveryTime is how long one discovery (Prometheus, OpenCost) may take.
var discoveryTime = 8 * time.Second

// fresh says whether the remembered discovery still answers at now.
func (c *promCache) fresh(now time.Time) bool {
	if !c.probed {
		return false
	}
	ttl := promMissTTL
	if c.svc != nil && !c.unanswered {
		ttl = promCacheTTL
	}
	return now.Sub(c.probedAt) < ttl
}

// last is the Service last found, nil when none is known, and whether it still answers at now.
func (c *promCache) last(now time.Time) (*promServiceInfo, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.svc, c.fresh(now)
}

// down says the Service kept did not answer the last discovery.
func (c *promCache) down() bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.unanswered
}

// keep remembers what a discovery that ended at now found.
func (c *promCache) keep(svc *promServiceInfo, now time.Time) { c.remember(svc, false, now) }

// keepUnanswered remembers that a discovery that ended at now did not hear from svc, which is still there.
func (c *promCache) keepUnanswered(svc *promServiceInfo, now time.Time) { c.remember(svc, true, now) }

func (c *promCache) remember(svc *promServiceInfo, unanswered bool, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.svc, c.unanswered, c.probed, c.probedAt = svc, unanswered, true, now
}

// PrometheusFeatureEnabled reports whether the operator has explicitly
// enabled Prometheus integration via the PROMETHEUS_ENABLED env var
// (wired through the helm ConfigMap). When unset the integration is
// considered enabled so local-dev (no helm) keeps auto-discovery.
func PrometheusFeatureEnabled() bool {
	raw := strings.TrimSpace(os.Getenv("PROMETHEUS_ENABLED"))
	if raw == "" {
		return true
	}
	b, err := strconv.ParseBool(raw)
	if err != nil {
		return true
	}
	return b
}

// PrometheusAvailable returns true if a Prometheus service was discovered
// AND the integration has been enabled by the operator. When disabled all
// query methods short-circuit so the UI never sees Prometheus data.
func (s *Service) PrometheusAvailable(ctx context.Context) bool {
	if !PrometheusFeatureEnabled() {
		return false
	}
	return s.getPromSource(ctx) != nil
}

// PrometheusStatus says where this cluster's metrics come from and whether
// that source answers: external (URL, auth set, cluster label) or proxy
// (Service found in the cluster), or none.
func (s *Service) PrometheusStatus(ctx context.Context) map[string]interface{} {
	if !PrometheusFeatureEnabled() {
		return map[string]interface{}{
			"available": false,
			"source":    "none",
			"message":   "Prometheus integration disabled (features.prometheus.enabled=false)",
		}
	}
	src := s.getPromSource(ctx)
	if src == nil {
		msg, reason := "Prometheus not found in target cluster", "not_found"
		if !PrometheusDiscoverEnabled() {
			msg, reason = "No Prometheus URL registered for this cluster (features.prometheus.discover=false)", "discover_off"
		}
		// reason is the screen's catalog key for message (cluster.edit.prometheus.reason.<reason>)
		return map[string]interface{}{"available": false, "source": "none", "message": msg, "reason": reason}
	}
	if src.ext != nil {
		ok, msg := src.ext.healthy(ctx)
		out := map[string]interface{}{
			"available":     ok,
			"source":        "external",
			"endpoint":      src.ext.baseURL,
			"auth":          src.ext.authHeader != "",
			"cluster_label": src.ext.labelValue,
			"label_name":    src.ext.clusterLabelName(),
		}
		if flavor := s.prometheusFlavor(ctx, src); ok && flavor != "" {
			out["flavor"] = flavor
		}
		if !ok {
			out["message"] = msg
		}
		return out
	}
	out := map[string]interface{}{
		"available":  true,
		"source":     "proxy",
		"endpoint":   src.proxy.ref() + " (via K8s API proxy)",
		"configured": src.configured,
	}
	if !src.configured && src.proxy.others > 0 {
		out["others"] = src.proxy.others
	}
	// kept although it did not answer: "available" stays true, or the screens would read it as no Prometheus at all
	if b := s.bundleForCtx(ctx); !src.configured && b != nil && b.prom != nil && b.prom.down() {
		out["unanswered"] = true
	}
	if flavor := s.prometheusFlavor(ctx, src); flavor != "" {
		out["flavor"] = flavor
	}
	// A discovered Service was verified when found; a named one is checked here,
	// so a typo shows up instead of empty charts.
	if src.configured {
		ok, refused, msg := checkConfiguredService(ctx, s.discoveryClient(ctx), src.proxy)
		if !ok {
			out["available"] = false
			out["message"] = msg
		}
		if refused {
			out["unverified"] = true
		}
	} else if src.proxy.refused {
		// "there" on the API server's refusal alone: nothing says it answers
		out["unverified"] = true
	}
	return out
}

// checkConfiguredService tells whether a Service named in the settings exists
// with that port and answers /-/healthy. Existence comes first: the proxy check
// alone counts a refusal (403) as "there", which only holds for a Service the
// discovery listed.
func checkConfiguredService(ctx context.Context, cs kubernetes.Interface, info *promServiceInfo) (ok, refused bool, msg string) {
	ref := info.ref()
	if cs == nil {
		return false, false, "no client for this cluster"
	}
	svc, err := cs.CoreV1().Services(info.Namespace).Get(ctx, info.Name, metav1.GetOptions{})
	if err != nil {
		return false, false, fmt.Sprintf("Prometheus Service %s: %v", ref, err)
	}
	hasPort := false
	for _, p := range svc.Spec.Ports {
		hasPort = hasPort || p.Port == info.Port
	}
	if !hasPort {
		return false, false, fmt.Sprintf("Prometheus Service %s/%s has no port %d", info.Namespace, info.Name, info.Port)
	}
	found, refused := probePrometheus(ctx, cs, info)
	if !found {
		return false, false, fmt.Sprintf("Prometheus Service %s does not answer through the API server proxy", ref)
	}
	return true, refused, ""
}

// PrometheusQuery runs an instant query and returns parsed results.
// Returns (nil, nil) if Prometheus is unavailable.
func (s *Service) PrometheusQuery(ctx context.Context, query string) ([]PrometheusQueryResult, error) {
	if !PrometheusFeatureEnabled() {
		return nil, nil
	}
	src := s.getPromSource(ctx)
	if src == nil {
		return nil, nil
	}
	query, err := src.scoped(ctx, query)
	if err != nil {
		return nil, err
	}
	raw, err := s.promFetchAnyType(ctx, src, "/api/v1/query?query="+url.QueryEscape(query))
	if err != nil {
		return nil, err
	}

	results := make([]PrometheusQueryResult, 0, len(raw))
	for _, r := range raw {
		metric, _ := r["metric"].(map[string]interface{})
		if h := instantHistogram(r); h != nil {
			results = append(results, PrometheusQueryResult{Metric: metric, Histogram: h})
			continue
		}
		if values, ok := r["values"].([]interface{}); ok {
			results = append(results, PrometheusQueryResult{Metric: metric, Points: rangePoints(values), Histograms: rangeHistograms(r)})
			continue
		}
		if hs := rangeHistograms(r); hs != nil {
			results = append(results, PrometheusQueryResult{Metric: metric, Points: []PrometheusRangePoint{}, Histograms: hs})
			continue
		}
		if sample, ok := r["string"].([]interface{}); ok && len(sample) == 2 {
			text, _ := sample[1].(string)
			results = append(results, PrometheusQueryResult{Metric: metric, Text: &text})
			continue
		}
		results = append(results, PrometheusQueryResult{Metric: metric, Value: extractPrometheusValue(r)})
	}
	return results, nil
}

// PrometheusQueryAt runs an instant query evaluated at at (the API's time parameter), parsed as PrometheusQuery parses.
// Returns (nil, nil) if Prometheus is unavailable.
func (s *Service) PrometheusQueryAt(ctx context.Context, query string, at time.Time) ([]PrometheusQueryResult, error) {
	if !PrometheusFeatureEnabled() {
		return nil, nil
	}
	src := s.getPromSource(ctx)
	if src == nil {
		return nil, nil
	}
	query, err := src.scoped(ctx, query)
	if err != nil {
		return nil, err
	}
	raw, err := s.promFetch(ctx, src, "/api/v1/query?query="+url.QueryEscape(query)+"&time="+strconv.FormatInt(at.Unix(), 10))
	if err != nil {
		return nil, err
	}
	results := make([]PrometheusQueryResult, 0, len(raw))
	for _, r := range raw {
		metric, _ := r["metric"].(map[string]interface{})
		results = append(results, PrometheusQueryResult{Metric: metric, Value: extractPrometheusValue(r)})
	}
	return results, nil
}

// PrometheusInstantSeries is a series of an instant query read at a time (PrometheusQueryAtMilli): an instant vector's
// value, or the samples of an expression that is a range vector (x[5m]), which Prometheus answers as a matrix. An
// expression that is a scalar (scalar(…), time(), a number) is one series without labels holding its value, and one
// that is a string ("text") one series without labels holding its text.
type PrometheusInstantSeries struct {
	Metric map[string]interface{}
	Value  float64
	// the samples of a range vector, nil for an instant vector
	Points []PrometheusRangePoint
	// the text of a string expression, nil for every other
	Text *string
	// a native histogram sample (the API's "histogram"), nil for every other
	Histogram *PrometheusHistogramSample
	// the native histogram samples of a range vector (the API's "histograms")
	Histograms []PrometheusHistogramSample
}

// PrometheusQueryAtMilli runs an instant query evaluated at at to the millisecond, the precision Prometheus evaluates
// at: the time goes as Unix seconds with its milliseconds after the point when it has any ("1764140000.5"), a whole
// second as PrometheusQueryAt writes it. Each series is an instant vector's value or a range vector's samples; a
// scalar or a string answer is read too (promFetchAnyType), as one series without labels.
// Returns (nil, nil) if Prometheus is unavailable.
func (s *Service) PrometheusQueryAtMilli(ctx context.Context, query string, at time.Time) ([]PrometheusInstantSeries, error) {
	if !PrometheusFeatureEnabled() {
		return nil, nil
	}
	src := s.getPromSource(ctx)
	if src == nil {
		return nil, nil
	}
	query, err := src.scoped(ctx, query)
	if err != nil {
		return nil, err
	}
	raw, err := s.promFetchAnyType(ctx, src, "/api/v1/query?query="+url.QueryEscape(query)+"&time="+milliSecondsText(at.UnixMilli()))
	if err != nil {
		return nil, err
	}
	results := make([]PrometheusInstantSeries, 0, len(raw))
	for _, r := range raw {
		metric, _ := r["metric"].(map[string]interface{})
		if h := instantHistogram(r); h != nil {
			results = append(results, PrometheusInstantSeries{Metric: metric, Histogram: h})
			continue
		}
		if values, ok := r["values"].([]interface{}); ok {
			results = append(results, PrometheusInstantSeries{Metric: metric, Points: rangePoints(values), Histograms: rangeHistograms(r)})
			continue
		}
		if hs := rangeHistograms(r); hs != nil {
			results = append(results, PrometheusInstantSeries{Metric: metric, Points: []PrometheusRangePoint{}, Histograms: hs})
			continue
		}
		if sample, ok := r["string"].([]interface{}); ok && len(sample) == 2 {
			text, _ := sample[1].(string)
			results = append(results, PrometheusInstantSeries{Metric: metric, Text: &text})
			continue
		}
		results = append(results, PrometheusInstantSeries{Metric: metric, Value: extractPrometheusValue(r)})
	}
	return results, nil
}

// milliSecondsText is ms milliseconds since 1970 as Unix seconds, the milliseconds after the point only when there are
// any, without trailing zeros: 1764140000000 is "1764140000", 1764140000500 "1764140000.5", -1500 "-1.5".
func milliSecondsText(ms int64) string {
	sign, abs := "", ms
	if ms < 0 {
		sign, abs = "-", -ms
	}
	text := sign + strconv.FormatInt(abs/1000, 10)
	if rest := abs % 1000; rest != 0 {
		text += "." + strings.TrimRight(fmt.Sprintf("%03d", rest), "0")
	}
	return text
}

// PrometheusQueryRaw runs an instant query and returns raw Prometheus result maps.
func (s *Service) PrometheusQueryRaw(ctx context.Context, query string) ([]map[string]interface{}, error) {
	if !PrometheusFeatureEnabled() {
		return nil, nil
	}
	src := s.getPromSource(ctx)
	if src == nil {
		return nil, nil
	}
	query, err := src.scoped(ctx, query)
	if err != nil {
		return nil, err
	}
	return s.promFetch(ctx, src, "/api/v1/query?query="+url.QueryEscape(query))
}

// PrometheusRangeSeries is one labelled time series returned by a range query.
// Points are ordered chronologically; each pair is (unix_seconds, value).
type PrometheusRangeSeries struct {
	Metric map[string]interface{} `json:"metric"`
	Points []PrometheusRangePoint `json:"points"`
	// the native histogram samples of the series (the API's "histograms"), empty for a float series
	Histograms []PrometheusHistogramSample `json:"-"`
}

// PrometheusRangePoint is a single (timestamp, value) sample.
type PrometheusRangePoint struct {
	T float64 `json:"t"` // unix seconds (Prometheus native)
	V float64 `json:"v"`
}

// PrometheusQueryRange runs a Prometheus /api/v1/query_range request and
// returns one PrometheusRangeSeries per label set. Returns (nil, nil) if
// the feature is disabled or Prometheus was not discovered.
//
// step is the resolution in seconds (e.g. 300 = one sample every 5 minutes).
func (s *Service) PrometheusQueryRange(ctx context.Context, query string, start, end time.Time, stepSeconds int) ([]PrometheusRangeSeries, error) {
	series, _, err := s.queryRange(ctx, query, start, end, stepSeconds, false)
	return series, err
}

// promStatsRow is the key of the one row readPromAnswer adds to an answer a store gave stats for: the samples it read.
const promStatsRow = "__samples"

// SamplesUnknown is PrometheusQueryRangeStats' samples when the store did not say how many it read.
const SamplesUnknown int64 = -1

// PrometheusQueryRangeStats is PrometheusQueryRange asking the store for stats=all, and the number of samples it says
// it read (totalQueryableSamples), SamplesUnknown when it does not say. The stats are asked of the store in the same
// read, so they are kept with the answer for everyone who shares it.
func (s *Service) PrometheusQueryRangeStats(ctx context.Context, query string, start, end time.Time, stepSeconds int) ([]PrometheusRangeSeries, int64, error) {
	return s.queryRange(ctx, query, start, end, stepSeconds, true)
}

func (s *Service) queryRange(ctx context.Context, query string, start, end time.Time, stepSeconds int, stats bool) ([]PrometheusRangeSeries, int64, error) {
	if !PrometheusFeatureEnabled() {
		return nil, SamplesUnknown, nil
	}
	src := s.getPromSource(ctx)
	if src == nil {
		return nil, SamplesUnknown, nil
	}
	query, err := src.scoped(ctx, query)
	if err != nil {
		return nil, SamplesUnknown, err
	}
	if stepSeconds <= 0 {
		stepSeconds = 60
	}
	params := url.Values{}
	params.Set("query", query)
	params.Set("start", strconv.FormatInt(start.Unix(), 10))
	params.Set("end", strconv.FormatInt(end.Unix(), 10))
	params.Set("step", strconv.Itoa(stepSeconds))
	if stats {
		params.Set("stats", "all")
	}
	raw, ran, err := s.promFetchRan(ctx, src, "/api/v1/query_range?"+params.Encode(), false)
	if err != nil {
		return nil, SamplesUnknown, err
	}
	results, samples := rangeAnswerOf(raw, ran)
	return results, samples, nil
}

// rangeAnswerOf is the series of a store's range answer and its samples: the store's count when the store was read for
// this caller, 0 for an answer from the cache or from another caller's read (the store read nothing for it, which is
// not the store failing to say), SamplesUnknown when the answer holds no count.
func rangeAnswerOf(raw []map[string]interface{}, ran bool) ([]PrometheusRangeSeries, int64) {
	samples := SamplesUnknown
	results := make([]PrometheusRangeSeries, 0, len(raw))
	for _, r := range raw {
		if n, ok := r[promStatsRow].(int64); ok {
			if ran {
				samples = n
			} else {
				samples = 0
			}
			continue
		}
		metric, _ := r["metric"].(map[string]interface{})
		values, _ := r["values"].([]interface{})
		results = append(results, PrometheusRangeSeries{Metric: metric, Points: rangePoints(values), Histograms: rangeHistograms(r)})
	}
	return results, samples
}

// rangePoints is the samples of a matrix series ("values": [[t, "v"], …]); a sample that is not a pair is left out.
func rangePoints(values []interface{}) []PrometheusRangePoint {
	points := make([]PrometheusRangePoint, 0, len(values))
	for _, pt := range values {
		pair, ok := pt.([]interface{})
		if !ok || len(pair) < 2 {
			continue
		}
		t, _ := pair[0].(float64)
		strVal, _ := pair[1].(string)
		var v float64
		fmt.Sscanf(strVal, "%f", &v)
		points = append(points, PrometheusRangePoint{T: t, V: v})
	}
	return points
}

// ========== Internal ==========

// getPromService returns the cached Prometheus service info or triggers
// discovery. The cache is per-cluster (on the ctx's clientBundle), so a
// Prometheus discovered in one cluster is never reused against another.
func (s *Service) getPromService(ctx context.Context) *promServiceInfo {
	b := s.bundleForCtx(ctx)
	if b == nil || b.prom == nil {
		return nil
	}
	c := b.prom
	svc, fresh := c.last(time.Now())
	// A request that has ended or sends the cluster no other read starts no search; the last one found stands.
	if fresh || ctx.Err() != nil || readsHeld(ctx, b.id) {
		return svc
	}
	searchOnce(ctx, &c.search, func(ctx context.Context) {
		prev, fresh := c.last(time.Now())
		if fresh {
			return
		}
		found := s.discoverPrometheus(ctx)
		// a Service found before that no longer answers is down, not gone: the queries go on saying it did not answer.
		// Another one the API server only refused to reach is no reason to leave one that did answer.
		if prev != nil && (found == nil || (found.unanswered || found.refused && !prev.refused) && !found.same(prev)) && !s.serviceGone(ctx, prev) {
			// a refused one is found only when the search met none that answers, and it may not have met prev
			if found != nil && !found.unanswered {
				if ok, refused := s.askPrometheus(ctx, prev); ok && !refused {
					c.keep(prev, time.Now())
					return
				}
			}
			c.keepUnanswered(prev, time.Now())
			return
		}
		if found != nil && found.unanswered {
			c.keepUnanswered(found, time.Now())
			return
		}
		c.keep(found, time.Now())
	})
	svc, _ = c.last(time.Now())
	return svc
}

// serviceGone says the Service of info is no longer there, or no longer has its port. A read that fails says nothing.
// It has its own time: the search before it may have used all of its own on a candidate that does not answer.
func (s *Service) serviceGone(ctx context.Context, info *promServiceInfo) bool {
	cs := s.discoveryClient(ctx)
	if cs == nil {
		return false
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
	defer cancel()
	svc, err := cs.CoreV1().Services(info.Namespace).Get(ctx, info.Name, metav1.GetOptions{})
	if err != nil {
		return apierrors.IsNotFound(err)
	}
	return !slices.ContainsFunc(svc.Spec.Ports, func(p corev1.ServicePort) bool { return p.Port == info.Port })
}

// askPrometheus asks info again, as the discovery does.
func (s *Service) askPrometheus(ctx context.Context, info *promServiceInfo) (found, refused bool) {
	cs := s.discoveryClient(ctx)
	if cs == nil {
		return false, false
	}
	return probePrometheus(ctx, cs, info)
}

// discoverPrometheus scans the TARGET cluster for a Prometheus service. The
// candidate namespaces are probed concurrently so a cluster WITHOUT Prometheus
// costs one round-trip, not the sum of all of them (this runs at most once per
// cluster per promCacheTTL, or promMissTTL after a miss, but a remote cluster
// makes even one slow). Hits are
// written by index so the namespace preference order is still honoured.
// It runs as the discovery identity (client.go discoveryClient), not the
// caller: the result is remembered for the whole cluster, so a caller who may
// not list a namespace or proxy to the Service must not turn it into "not
// found" for everyone. The queries themselves still go out as the caller.
// ctx is a search's (searchOnce), which ends at discoveryTime.
func (s *Service) discoverPrometheus(ctx context.Context) *promServiceInfo {
	cs := s.discoveryClient(ctx)
	if cs == nil {
		return nil
	}

	// A Service that answers is taken over one the API server only refused to reach: the first of those is kept for when
	// none answers. The one marked for Kubeast was chosen by the operator, so it is taken whether it answers or not.
	var refused, silent *promServiceInfo
	answered := func(info *promServiceInfo, how string) bool {
		if info == nil {
			return false
		}
		if info.refused {
			if refused == nil {
				refused = info
			}
			return false
		}
		slog.Info(how, "namespace", info.Namespace, "service", info.Name, "port", info.Port)
		return true
	}
	// Labels first, in every namespace (Headlamp's order): a Service marked for
	// Kubeast, the prometheus chart's server, the Operator's prometheus-operated.
	if info := markedPrometheus(ctx, cs); info != nil {
		slog.Info("Prometheus discovered by label via K8s API proxy",
			"namespace", info.Namespace, "service", info.Name, "port", info.Port)
		return info
	}
	if info := probeServiceLabels(ctx, cs, PrometheusServiceLabels[1:], &silent); answered(info, "Prometheus discovered by label via K8s API proxy") {
		return info
	}
	// One listing of the common namespaces gives the candidates by name for both.
	byName := namespaceCandidates(ctx, cs, isPrometheusPort, isVictoriaMetricsPort)
	if info := firstVerified(ctx, cs, byName[0], &silent); answered(info, "Prometheus discovered via K8s API proxy") {
		return info
	}
	// No Prometheus that answers: a single-node VictoriaMetrics (the operator's vmsingle, the
	// victoria-metrics-single chart). A VictoriaMetrics cluster's vmselect needs
	// its tenant path, so it is named in the settings instead.
	if info := probeServiceLabels(ctx, cs, VictoriaMetricsServiceLabels, &silent); answered(info, "VictoriaMetrics discovered by label via K8s API proxy") {
		return info
	}
	if info := firstVerified(ctx, cs, byName[1], &silent); answered(info, "VictoriaMetrics discovered via K8s API proxy") {
		return info
	}

	if refused != nil {
		slog.Info("Prometheus discovered via K8s API proxy, which refuses the health read",
			"namespace", refused.Namespace, "service", refused.Name, "port", refused.Port)
		return refused
	}
	// one is there and does not answer: down, not none
	if silent != nil {
		silent.unanswered = true
		slog.Warn("Prometheus Service does not answer",
			"namespace", silent.Namespace, "service", silent.Name, "port", silent.Port)
		return silent
	}
	slog.Warn("Prometheus not found in target cluster")
	return nil
}

// discoveryNamespaces are the namespaces searched by Service name, in preference order.
var discoveryNamespaces = []string{"monitoring", "prometheus", "jupyterhub", "kube-system", "gpu-operator", "observability", "default"}

// namespaceCandidates lists the common namespaces once (at once) and returns, for
// each matcher, the Service ports it accepts (by lower-case Service name and
// port) in discoveryNamespaces order, not yet verified. A missing namespace or
// an RBAC denial gives none.
func namespaceCandidates(ctx context.Context, cs kubernetes.Interface, matchers ...func(name string, port int32) bool) [][]*promServiceInfo {
	lists := make([][]corev1.Service, len(discoveryNamespaces))
	var wg sync.WaitGroup
	for i, ns := range discoveryNamespaces {
		wg.Add(1)
		go func(i int, ns string) {
			defer wg.Done()
			if l, err := cs.CoreV1().Services(ns).List(ctx, metav1.ListOptions{}); err == nil {
				lists[i] = l.Items
			}
		}(i, ns)
	}
	wg.Wait()
	out := make([][]*promServiceInfo, len(matchers))
	for m, match := range matchers {
		for _, items := range lists {
			for _, svc := range items {
				for _, port := range svc.Spec.Ports {
					if match(strings.ToLower(svc.Name), port.Port) {
						out[m] = append(out[m], &promServiceInfo{Namespace: svc.Namespace, Name: svc.Name, Port: port.Port})
					}
				}
			}
		}
	}
	return out
}

// otherCandidates counts the Services among candidates besides chosen's, a "-headless" twin of one of them not counted.
func otherCandidates(candidates []*promServiceInfo, chosen *promServiceInfo) int {
	names := map[string]bool{}
	for _, c := range candidates {
		names[c.Namespace+"/"+c.Name] = true
	}
	n := 0
	for name := range names {
		if base, ok := strings.CutSuffix(name, "-headless"); ok && names[base] {
			continue
		}
		if name != chosen.Namespace+"/"+chosen.Name && name != chosen.Namespace+"/"+strings.TrimSuffix(chosen.Name, "-headless") {
			n++
		}
	}
	return n
}

// firstVerified returns the first candidate that answers through the API server proxy, or else the first the API
// server refused to reach (its refused is set). silent, unless nil, takes the first that did not answer at all.
func firstVerified(ctx context.Context, cs kubernetes.Interface, candidates []*promServiceInfo, silent **promServiceInfo) *promServiceInfo {
	var held *promServiceInfo
	for _, info := range candidates {
		ok, refused, quiet := probeProxy(ctx, cs, info)
		if quiet && silent != nil && *silent == nil {
			*silent = info
		}
		if ok {
			info.refused, info.others = refused, otherCandidates(candidates, info)
			if !refused {
				return info
			}
			if held == nil {
				held = info
			}
		}
	}
	return held
}

func isPrometheusPort(name string, port int32) bool {
	return strings.Contains(name, "prometheus") && port == 9090
}

func isVictoriaMetricsPort(name string, port int32) bool {
	return (strings.Contains(name, "vmsingle") || strings.Contains(name, "victoria-metrics")) && port == 8428
}

// PrometheusServiceLabels are the label selectors discovery tries, in order,
// across all namespaces.
var PrometheusServiceLabels = []string{
	"kubeast.io/prometheus=true",
	"app.kubernetes.io/name=prometheus,app.kubernetes.io/component=server",
	"operated-prometheus=true",
}

// VictoriaMetricsServiceLabels are tried, in order, when no Prometheus is found:
// the VM operator's single-node Service and the victoria-metrics-single chart's.
var VictoriaMetricsServiceLabels = []string{
	"app.kubernetes.io/name=vmsingle",
	"app.kubernetes.io/name=victoria-metrics-single",
}

// probeServiceLabels returns the first Service matching one of selectors (in
// order) that answers on one of its ports, else the first the API server refused
// to reach, or nil (listing every namespace refused counts as nothing found: the
// namespace probe follows).
func probeServiceLabels(ctx context.Context, cs kubernetes.Interface, selectors []string, silent **promServiceInfo) *promServiceInfo {
	var held *promServiceInfo
	for _, selector := range selectors {
		list, err := cs.CoreV1().Services("").List(ctx, metav1.ListOptions{LabelSelector: selector})
		if err != nil {
			slog.Debug("Prometheus label discovery: list failed", "selector", selector, "err", err)
			continue
		}
		var candidates []*promServiceInfo
		for _, svc := range list.Items {
			for _, port := range svc.Spec.Ports {
				candidates = append(candidates, &promServiceInfo{Namespace: svc.Namespace, Name: svc.Name, Port: port.Port})
			}
		}
		info := firstVerified(ctx, cs, candidates, silent)
		if info != nil && !info.refused {
			return info
		}
		if held == nil {
			held = info
		}
	}
	return held
}

// markedPrometheus is the Service marked for Kubeast (PrometheusServiceLabels' first), or nil when none is (or the list
// failed). Of several the first that answers or is refused; when none does, the first on port 9090, else the first, with
// unanswered set: another Prometheus is not read in its place.
func markedPrometheus(ctx context.Context, cs kubernetes.Interface) *promServiceInfo {
	list, err := cs.CoreV1().Services("").List(ctx, metav1.ListOptions{LabelSelector: PrometheusServiceLabels[0]})
	if err != nil {
		slog.Debug("Prometheus label discovery: list failed", "selector", PrometheusServiceLabels[0], "err", err)
		return nil
	}
	var candidates []*promServiceInfo
	for _, svc := range list.Items {
		for _, port := range svc.Spec.Ports {
			candidates = append(candidates, &promServiceInfo{Namespace: svc.Namespace, Name: svc.Name, Port: port.Port})
		}
	}
	if len(candidates) == 0 {
		return nil
	}
	if info := firstVerified(ctx, cs, candidates, nil); info != nil {
		return info
	}
	info := candidates[max(0, slices.IndexFunc(candidates, func(c *promServiceInfo) bool { return c.Port == 9090 }))]
	info.unanswered = true
	return info
}

// verifyPrometheusProxy checks if a service is Prometheus by hitting /-/healthy
// via the K8s API proxy. The API server's refusal (403) still counts as found:
// the Service is there, and the cluster decides on each caller's own query, not
// on the discovery identity's. The Service's own 401 or 403 does not: its API
// cannot be read through the proxy.
func verifyPrometheusProxy(ctx context.Context, cs kubernetes.Interface, info *promServiceInfo) bool {
	found, _ := probePrometheus(ctx, cs, info)
	return found
}

// probePrometheus is verifyPrometheusProxy, saying too whether "found" is the refusal and not an answer.
func probePrometheus(ctx context.Context, cs kubernetes.Interface, info *promServiceInfo) (found, refused bool) {
	found, refused, _ = probeProxy(ctx, cs, info)
	return found, refused
}

// probeProxy is probePrometheus, saying too whether nothing answered: no endpoint behind the Service, a time out or no
// answer at all. Any other failure (404, the Service's own 401) is not a Prometheus that is down.
func probeProxy(ctx context.Context, cs kubernetes.Interface, info *promServiceInfo) (found, refused, silent bool) {
	rc, err := proxyClient(cs)
	if err != nil {
		return false, false, false
	}
	a := proxyGet(ctx, rc.Get().AbsPath(info.proxyBase()).Suffix("-", "healthy"))
	if a.err != nil {
		if a.cluster && a.code == http.StatusForbidden {
			return true, true, false
		}
		slog.Debug("Prometheus verify failed", "status", a.code, "err", a.err)
		return false, false, a.code == 0 || a.code == http.StatusServiceUnavailable || a.code == http.StatusGatewayTimeout
	}
	return true, false, false
}

// prometheusViaProxyUncached queries Prometheus through the K8s API server service
// proxy. We use restConfig + http.Client directly because the K8s RESTClient's
// AbsPath does not handle query parameters correctly for service proxy URLs.
func (s *Service) prometheusViaProxyUncached(ctx context.Context, info *promServiceInfo, promPath string) ([]map[string]interface{}, error) {
	return s.prometheusViaProxyRead(ctx, info, promPath, false)
}

// prometheusViaProxyRead is prometheusViaProxyUncached, reading a scalar or a string answer too with anyType
// (readPromAnswer).
func (s *Service) prometheusViaProxyRead(ctx context.Context, info *promServiceInfo, promPath string, anyType bool) ([]map[string]interface{}, error) {
	// Use the K8s RESTClient with proper param handling
	rc, err := s.proxyClientCtx(ctx)
	if err != nil {
		return nil, err
	}
	req := rc.Get().AbsPath(info.proxyBase())
	// Always a GET, however long the query: through the API server's service proxy a POST needs the person's create right on
	// services/proxy, which the Read role does not have (only get); the external store's send is the one that posts long queries.

	// Parse promPath to separate the path and query parts
	// e.g. "/api/v1/query?query=up" → subpath="/api/v1/query", params={"query": "up"}
	if idx := strings.Index(promPath, "?"); idx >= 0 {
		subPath := promPath[:idx]
		queryStr := promPath[idx+1:]
		req = req.Suffix(subPath)
		// Parse and add each query parameter
		params, _ := url.ParseQuery(queryStr)
		for k, vals := range params {
			for _, v := range vals {
				req = req.Param(k, v)
			}
		}
	} else {
		req = req.Suffix(promPath)
	}

	a, err := proxyGetBounded(ctx, rc, req, promPath, nil)
	if err != nil {
		return nil, err
	}
	if a.err != nil {
		return nil, promProxyError(info, a)
	}
	rows, _, err := readPromAnswer(a.body, anyType)
	return rows, err
}

// promProxyError is a failed query of the Prometheus Service through the API server proxy, for the caller. The API
// server's own 401 or 403 stays what it is (the person may not read the Service). The rest of what the store did not
// answer is an upstream error (502), which the cluster's breaker does not count, as the external store's and
// metrics-server's are: a redirect not followed, the API server's other answers (no such Service, no endpoint, the
// Service not answering), the proxy's 5xx or timeout, and the store's own 401 or 403 (an authenticating proxy in front
// of it), which is not the person's sign-in or a refusal of the cluster. The store's other answers stay as client-go
// read them.
func promProxyError(info *promServiceInfo, a proxyAnswer) error {
	switch {
	case proxypath.NotFollowed(a.err) != nil:
		return fmt.Errorf("%w: prometheus proxy request failed: %v", ErrPrometheusUpstream, proxypath.NotFollowed(a.err))
	case a.clusterRefusal():
		return fmt.Errorf("prometheus proxy request failed (status %d): %w", a.code, a.err)
	case a.cluster:
		return fmt.Errorf("%w: prometheus proxy request failed (status %d): the cluster's API server answered for the Prometheus Service %s: %v", ErrPrometheusUpstream, a.code, info.ref(), a.err)
	case a.storeOwnAuth():
		return fmt.Errorf("%w: prometheus proxy request failed (status %d), answered by the Prometheus Service %s itself: %s", ErrPrometheusUpstream, a.code, info.ref(), a.bodyText())
	case a.code >= http.StatusInternalServerError || apierrors.IsServiceUnavailable(a.err) || apierrors.IsTimeout(a.err) || apierrors.IsServerTimeout(a.err):
		return fmt.Errorf("%w: prometheus proxy request failed (status %d): %v", ErrPrometheusUpstream, a.code, a.storeErr())
	}
	return fmt.Errorf("prometheus proxy request failed (status %d): %w", a.code, a.storeErr())
}

// extractPrometheusValue extracts the float64 value from a Prometheus instant query result.
func extractPrometheusValue(result map[string]interface{}) float64 {
	value, _ := result["value"].([]interface{})
	if len(value) < 2 {
		return 0
	}
	strVal, _ := value[1].(string)
	var f float64
	fmt.Sscanf(strVal, "%f", &f)
	return f
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}
