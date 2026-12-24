package k8s

import (
	"math"
	"strconv"
)

// A native histogram sample as the query API answers it (Prometheus HTTP API, "histogram" of an instant vector,
// "histograms" of a matrix): [time, {"count": "n", "sum": "s", "buckets": [[rule, "lower", "upper", "count"], …]}].

// PrometheusHistogramBucket is one bucket of a native histogram. Rule is the API's boundary rule: 0 open left (lower
// excluded, upper included), 1 open right, 2 open both, 3 closed both. Lower and Upper may be infinite.
type PrometheusHistogramBucket struct {
	Rule  int
	Lower float64
	Upper float64
	Count float64
}

// PrometheusHistogramSample is a native histogram at a time T (Unix seconds).
type PrometheusHistogramSample struct {
	T       float64
	Count   float64
	Sum     float64
	Buckets []PrometheusHistogramBucket
}

// histogramSample reads [time, {…}]; ok false for anything else.
func histogramSample(v interface{}) (PrometheusHistogramSample, bool) {
	pair, ok := v.([]interface{})
	if !ok || len(pair) < 2 {
		return PrometheusHistogramSample{}, false
	}
	t, _ := pair[0].(float64)
	body, ok := pair[1].(map[string]interface{})
	if !ok {
		return PrometheusHistogramSample{}, false
	}
	s := PrometheusHistogramSample{T: t, Count: promNumber(body["count"]), Sum: promNumber(body["sum"])}
	buckets, _ := body["buckets"].([]interface{})
	s.Buckets = make([]PrometheusHistogramBucket, 0, len(buckets))
	for _, b := range buckets {
		row, ok := b.([]interface{})
		if !ok || len(row) < 4 {
			continue
		}
		rule, _ := row[0].(float64)
		s.Buckets = append(s.Buckets, PrometheusHistogramBucket{Rule: int(rule), Lower: promNumber(row[1]), Upper: promNumber(row[2]), Count: promNumber(row[3])})
	}
	return s, true
}

// promNumber reads the API's quoted number ("1.5", "+Inf", "NaN"); anything else is NaN.
func promNumber(v interface{}) float64 {
	if s, ok := v.(string); ok {
		if f, err := strconv.ParseFloat(s, 64); err == nil {
			return f
		}
	}
	return math.NaN()
}

// instantHistogram is the "histogram" of an instant vector row, nil when it has none.
func instantHistogram(row map[string]interface{}) *PrometheusHistogramSample {
	raw, ok := row["histogram"]
	if !ok {
		return nil
	}
	s, ok := histogramSample(raw)
	if !ok {
		return nil
	}
	return &s
}

// rangeHistograms is the "histograms" of a matrix row in time order of the answer, nil when it has none.
func rangeHistograms(row map[string]interface{}) []PrometheusHistogramSample {
	list, _ := row["histograms"].([]interface{})
	if len(list) == 0 {
		return nil
	}
	out := make([]PrometheusHistogramSample, 0, len(list))
	for _, v := range list {
		if s, ok := histogramSample(v); ok {
			out = append(out, s)
		}
	}
	return out
}
