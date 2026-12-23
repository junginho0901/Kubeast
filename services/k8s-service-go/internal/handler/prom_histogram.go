package handler

import (
	"encoding/json"
	"math"
	"slices"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// histogramJSON is a native histogram sample as the screens read it: {t, count, sum, buckets: [{rule, lower, upper,
// count}]}. rule is the Prometheus API's boundary rule (0 open left, 1 open right, 2 open both, 3 closed both). A
// boundary that is infinite is null (an open end, as a custom-bucket histogram's last bucket), a sum or count that is
// not a number is null, and a bucket whose count is not a number is left out.
func histogramJSON(s k8s.PrometheusHistogramSample) map[string]interface{} {
	buckets := make([]map[string]interface{}, 0, len(s.Buckets))
	for _, b := range s.Buckets {
		if math.IsNaN(b.Count) || math.IsInf(b.Count, 0) {
			continue
		}
		buckets = append(buckets, map[string]interface{}{"rule": b.Rule, "lower": promJSONValue(b.Lower), "upper": promJSONValue(b.Upper), "count": b.Count})
	}
	return map[string]interface{}{"t": s.T, "count": promJSONValue(s.Count), "sum": promJSONValue(s.Sum), "buckets": buckets}
}

// histogramsJSON is a series' native histogram samples, in the answer's order.
func histogramsJSON(samples []k8s.PrometheusHistogramSample) []map[string]interface{} {
	out := make([]map[string]interface{}, 0, len(samples))
	for _, s := range samples {
		out = append(out, histogramJSON(s))
	}
	return out
}

// withHistograms adds a series' native histogram answer to its item: "histogram" for an instant vector's sample,
// "histograms" for a matrix's samples. A series with neither is left as it was, so float answers do not change.
func withHistograms(item map[string]interface{}, one *k8s.PrometheusHistogramSample, many []k8s.PrometheusHistogramSample) {
	if one != nil {
		item["value"] = nil
		item["histogram"] = histogramJSON(*one)
	}
	if len(many) > 0 {
		item["histograms"] = histogramsJSON(many)
	}
}

// histogramWire and histogramBucketWire write what histogramJSON writes, byte for byte, without a map for each sample
// and bucket: the query pool's routes, which keep native histograms whole, would hold hundreds of bytes a bucket. The
// fields are in the order a map's keys are written; a nil number is written null, as promJSONValue gives it.
type histogramWire struct {
	Buckets []histogramBucketWire `json:"buckets"`
	Count   *float64              `json:"count"`
	Sum     *float64              `json:"sum"`
	T       float64               `json:"t"`
}

type histogramBucketWire struct {
	Count float64  `json:"count"`
	Lower *float64 `json:"lower"`
	Rule  int      `json:"rule"`
	Upper *float64 `json:"upper"`
}

// finiteOrNil is v, nil where promJSONValue gives null. It points into the kept answer, which is only read.
func finiteOrNil(v *float64) *float64 {
	if math.IsNaN(*v) || math.IsInf(*v, 0) {
		return nil
	}
	return v
}

func histogramWireOf(s *k8s.PrometheusHistogramSample) histogramWire {
	buckets := make([]histogramBucketWire, 0, len(s.Buckets))
	for i := range s.Buckets {
		b := &s.Buckets[i]
		if finiteOrNil(&b.Count) == nil {
			continue
		}
		buckets = append(buckets, histogramBucketWire{Count: b.Count, Lower: finiteOrNil(&b.Lower), Rule: b.Rule, Upper: finiteOrNil(&b.Upper)})
	}
	return histogramWire{Buckets: buckets, Count: finiteOrNil(&s.Count), Sum: finiteOrNil(&s.Sum), T: s.T}
}

// withKeptHistograms is withHistograms for an answer written whole.
func withKeptHistograms(item map[string]interface{}, one *k8s.PrometheusHistogramSample, many []k8s.PrometheusHistogramSample) {
	if one != nil {
		item["value"] = nil
		item["histogram"] = histogramWireOf(one)
	}
	if len(many) > 0 {
		out := make([]histogramWire, len(many))
		for i := range many {
			out[i] = histogramWireOf(&many[i])
		}
		item["histograms"] = out
	}
}

// withoutHistograms is series without their histograms, a copy: what is kept is not changed.
func withoutHistograms(series []k8s.PrometheusInstantSeries) []k8s.PrometheusInstantSeries {
	out := slices.Clone(series)
	for i := range out {
		out[i].Histogram, out[i].Histograms = nil, nil
	}
	return out
}

// The own routes (GET /prometheus/query and /prometheus/query_range, which the AI's tools read) keep a series' native
// histograms to as many samples as its points are kept to, each sample to ownHistogramBuckets buckets by merging
// neighbours (the counts add up, the tail stays), and the histograms of one answer to ownHistogramBytes, so an answer
// stays under the size the AI's tool reads. The query pool's routes (the dashboards) keep them whole. An item whose
// histograms were merged or left out says histogram_cut, which the tool turns into truncated.
const (
	ownHistogramSamples = 120
	ownHistogramBuckets = 24
	ownHistogramBytes   = 768 << 10
)

// bucketBounds reads a bucket's ends; null is an open end.
func bucketBounds(b map[string]interface{}) (float64, float64) {
	lower, upper := math.Inf(-1), math.Inf(1)
	if v, ok := b["lower"].(float64); ok {
		lower = v
	}
	if v, ok := b["upper"].(float64); ok {
		upper = v
	}
	return lower, upper
}

// bucketSide is -1 for a bucket below zero, 1 for one above, 0 for one that holds zero (the zero bucket), which is never
// merged and nothing is merged across.
func bucketSide(b map[string]interface{}) int {
	lower, upper := bucketBounds(b)
	switch {
	case lower <= 0 && upper >= 0:
		return 0
	case upper < 0:
		return -1
	}
	return 1
}

// mergeable is whether a and b are neighbours on the same side of zero.
func mergeable(a, b map[string]interface{}) bool {
	side := bucketSide(a)
	if side == 0 || side != bucketSide(b) {
		return false
	}
	_, upper := bucketBounds(a)
	lower, _ := bucketBounds(b)
	return upper == lower
}

// mergeBuckets is the two buckets as one: a's lower end with its rule, b's upper end with its rule, the counts added.
func mergeBuckets(a, b map[string]interface{}) map[string]interface{} {
	ra, _ := a["rule"].(int)
	rb, _ := b["rule"].(int)
	leftClosed := ra == 1 || ra == 3
	rightClosed := rb == 0 || rb == 3
	rule := 2
	switch {
	case leftClosed && rightClosed:
		rule = 3
	case leftClosed:
		rule = 1
	case rightClosed:
		rule = 0
	}
	ca, _ := a["count"].(float64)
	cb, _ := b["count"].(float64)
	return map[string]interface{}{"rule": rule, "lower": a["lower"], "upper": b["upper"], "count": ca + cb}
}

// mergeDown merges neighbouring buckets until there are at most ownHistogramBuckets, spreading the merges over the
// whole range. It returns the buckets unchanged when they are few enough or nothing more can be merged.
func mergeDown(buckets []map[string]interface{}) []map[string]interface{} {
	for len(buckets) > ownHistogramBuckets {
		need := len(buckets) - ownHistogramBuckets
		var pairs []int
		for i := 0; i+1 < len(buckets); i++ {
			if mergeable(buckets[i], buckets[i+1]) {
				pairs = append(pairs, i)
				i++
			}
		}
		if len(pairs) == 0 {
			return buckets
		}
		chosen := map[int]bool{}
		if need >= len(pairs) {
			for _, p := range pairs {
				chosen[p] = true
			}
		} else {
			for j := 0; j < need; j++ {
				chosen[pairs[j*len(pairs)/need]] = true
			}
		}
		next := make([]map[string]interface{}, 0, len(buckets)-len(chosen))
		for i := 0; i < len(buckets); i++ {
			if chosen[i] {
				next = append(next, mergeBuckets(buckets[i], buckets[i+1]))
				i++
				continue
			}
			next = append(next, buckets[i])
		}
		buckets = next
	}
	return buckets
}

// ownBuckets merges a sample's buckets down to ownHistogramBuckets; buckets_total says how many there were. It reports
// whether it merged any.
func ownBuckets(h map[string]interface{}) bool {
	buckets, _ := h["buckets"].([]map[string]interface{})
	if len(buckets) <= ownHistogramBuckets {
		return false
	}
	merged := mergeDown(buckets)
	if len(merged) == len(buckets) {
		return false
	}
	h["buckets"] = merged
	h["buckets_total"] = len(buckets)
	return true
}

// capOwnHistograms cuts the histograms withHistograms wrote into items to the own routes' size: at most
// ownHistogramSamples samples a series, evenly spaced with the first and the last kept (samples_total says how many
// there were), each with at most ownHistogramBuckets buckets (histogram_cut when any were merged). A series whose
// histograms would take the answer past ownHistogramBytes is left without them (histogram_cut, histogram_dropped).
func capOwnHistograms(items []map[string]interface{}) {
	used := 0
	for _, item := range items {
		if h, ok := item["histogram"].(map[string]interface{}); ok {
			if ownBuckets(h) {
				item["histogram_cut"] = true
			}
		}
		if hs, ok := item["histograms"].([]map[string]interface{}); ok {
			if len(hs) > ownHistogramSamples {
				picked := make([]map[string]interface{}, 0, ownHistogramSamples)
				for i := 0; i < ownHistogramSamples; i++ {
					picked = append(picked, hs[i*(len(hs)-1)/(ownHistogramSamples-1)])
				}
				item["samples_total"] = len(hs)
				hs = picked
				item["histograms"] = hs
			}
			for _, h := range hs {
				if ownBuckets(h) {
					item["histogram_cut"] = true
				}
			}
		}
		size := 0
		for _, key := range []string{"histogram", "histograms"} {
			if v, ok := item[key]; ok {
				raw, _ := json.Marshal(v)
				size += len(raw)
			}
		}
		if used+size > ownHistogramBytes {
			delete(item, "histogram")
			delete(item, "histograms")
			item["histogram_cut"] = true
			item["histogram_dropped"] = true
			continue
		}
		used += size
	}
}
