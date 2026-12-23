package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"time"
)

// PrometheusExemplar is one exemplar of a series (Prometheus's GET /api/v1/query_exemplars): when it was taken (Unix
// seconds), its value and its own labels, which hold the trace ID of the request it was taken from.
type PrometheusExemplar struct {
	T      float64
	V      float64
	Labels map[string]string
}

// PrometheusExemplarSeries is the exemplars of one series the query selects, in the store's order.
type PrometheusExemplarSeries struct {
	Metric    map[string]string
	Exemplars []PrometheusExemplar
}

// PrometheusExemplarsMaxBytes is the most of a store's exemplar answer a read takes in: past it the read is refused as
// too broad, before the answer is decoded or kept. A Prometheus keeps 100 000 exemplars by default (storage.exemplars
// max_exemplars), about 15 MB as JSON, so a query whose selectors match most of the store's series meets it.
const PrometheusExemplarsMaxBytes = 8 << 20

// promExemplarsKey ends the cache key of an exemplar read: its answer is not a query result, and a query read of the
// same path (none today) must not take it.
const promExemplarsKey = "|exemplars"

// PrometheusQueryExemplars reads the exemplars of the series query selects between start and end. The query is held to
// this cluster's series on a shared store and to the namespaces of ctx's scope (WithPromNamespaces) as every query is:
// the store finds the series by the selectors of the query as sent (parser.ExtractSelectors), so each of them carries
// the scope's matchers. Identical reads of one identity share one store call and its answer for the cache's TTL
// (promCacheKey, as promFetch). A store that has no such API (VictoriaMetrics) is ErrPrometheusNotServed.
// Returns (nil, nil) if Prometheus is unavailable.
func (s *Service) PrometheusQueryExemplars(ctx context.Context, query string, start, end time.Time) ([]PrometheusExemplarSeries, error) {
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
	params := url.Values{}
	params.Set("query", query)
	params.Set("start", strconv.FormatInt(start.Unix(), 10))
	params.Set("end", strconv.FormatInt(end.Unix(), 10))
	path := "/api/v1/query_exemplars?" + params.Encode()
	if err := promExternalRead(ctx, src); err != nil {
		return nil, err
	}
	rows, err := s.promQ.doCtx(withPromKind(ctx, src), promCacheKey(ctx, src, path)+promExemplarsKey, func(ctx context.Context) ([]map[string]interface{}, error) {
		if room := ReadRoomOf(ctx); room != nil {
			// the first caller's room counts the read, and stays while the read goes on for those who joined it
			defer room.Pin()()
		}
		data, err := s.promGetData(ctx, src, path)
		if err != nil {
			return nil, lateForRoom(ctx, err)
		}
		if len(data) > PrometheusExemplarsMaxBytes {
			return nil, fmt.Errorf("%w: the store's exemplars of this query and range are past %d MiB: narrow the query or the range", ErrBadQuery, PrometheusExemplarsMaxBytes>>20)
		}
		var out []map[string]interface{}
		if err := json.Unmarshal(data, &out); err != nil {
			return nil, fmt.Errorf("%w: exemplars: %v", ErrPrometheusUpstream, err)
		}
		return out, nil
	})
	if err != nil {
		return nil, err
	}
	series := make([]PrometheusExemplarSeries, 0, len(rows))
	for _, row := range rows {
		one := PrometheusExemplarSeries{Metric: stringLabels(row["seriesLabels"])}
		list, _ := row["exemplars"].([]interface{})
		for _, e := range list {
			m, _ := e.(map[string]interface{})
			t, okT := m["timestamp"].(float64)
			text, okV := m["value"].(string)
			v, err := strconv.ParseFloat(text, 64)
			if !okT || !okV || err != nil {
				continue // not an exemplar of the API's shape
			}
			one.Exemplars = append(one.Exemplars, PrometheusExemplar{T: t, V: v, Labels: stringLabels(m["labels"])})
		}
		series = append(series, one)
	}
	return series, nil
}

// stringLabels is a label set as JSON decoded it, its values that are not strings left out.
func stringLabels(v interface{}) map[string]string {
	m, _ := v.(map[string]interface{})
	out := make(map[string]string, len(m))
	for k, x := range m {
		if s, ok := x.(string); ok {
			out[k] = s
		}
	}
	return out
}
