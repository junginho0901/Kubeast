package handler

import (
	"encoding/json"
	"math"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

func histFixture() k8s.PrometheusHistogramSample {
	return k8s.PrometheusHistogramSample{T: 100, Count: 5, Sum: 9, Buckets: []k8s.PrometheusHistogramBucket{
		{Rule: 0, Lower: 1, Upper: 2, Count: 2},
		{Rule: 0, Lower: 2, Upper: math.Inf(1), Count: 3},
		{Rule: 0, Lower: 5, Upper: 6, Count: math.NaN()},
	}}
}

// The answers carry the histogram as JSON the screens read; an infinite end is null and the series stays JSON-safe.
func TestInstantAnswersCarryTheHistogram(t *testing.T) {
	h := histFixture()
	for name, items := range map[string][]map[string]interface{}{
		"console": queryResultItems([]k8s.PrometheusQueryResult{{Metric: map[string]interface{}{"a": "b"}, Histogram: &h}}),
		"at time": instantItems([]k8s.PrometheusInstantSeries{{Metric: map[string]interface{}{"a": "b"}, Histogram: &h}}),
	} {
		raw, err := json.Marshal(items)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		var back []struct {
			Value     *float64 `json:"value"`
			Histogram struct {
				T       float64 `json:"t"`
				Count   float64 `json:"count"`
				Buckets []struct {
					Rule  int      `json:"rule"`
					Lower *float64 `json:"lower"`
					Upper *float64 `json:"upper"`
					Count float64  `json:"count"`
				} `json:"buckets"`
			} `json:"histogram"`
		}
		if err := json.Unmarshal(raw, &back); err != nil || len(back) != 1 {
			t.Fatalf("%s: %s %v", name, raw, err)
		}
		g := back[0].Histogram
		if back[0].Value != nil || g.T != 100 || g.Count != 5 || len(g.Buckets) != 2 || g.Buckets[1].Upper != nil || *g.Buckets[1].Lower != 2 || g.Buckets[1].Count != 3 {
			t.Errorf("%s: %s", name, raw)
		}
	}
}

func TestRangeAnswersCarryTheHistograms(t *testing.T) {
	h := histFixture()
	items := instantItems([]k8s.PrometheusInstantSeries{{Metric: map[string]interface{}{}, Points: []k8s.PrometheusRangePoint{}, Histograms: []k8s.PrometheusHistogramSample{h, h}}})
	hs, ok := items[0]["histograms"].([]map[string]interface{})
	if !ok || len(hs) != 2 {
		t.Fatalf("%v", items[0])
	}
	if _, ok := items[0]["histogram"]; ok {
		t.Errorf("a matrix item has no single histogram: %v", items[0])
	}
}

// A float answer has no histogram keys.
func TestFloatAnswersHaveNoHistogramKeys(t *testing.T) {
	items := queryResultItems([]k8s.PrometheusQueryResult{{Value: 1}})
	if _, ok := items[0]["histogram"]; ok {
		t.Errorf("%v", items[0])
	}
	if _, ok := items[0]["histograms"]; ok {
		t.Errorf("%v", items[0])
	}
}

// The own routes (the AI's tools read them) keep a series to 120 samples of 24 buckets, the pool's routes keep it whole.
func TestOwnRoutesCutNativeHistogramsToTheSizeFloatAnswersHad(t *testing.T) {
	buckets := make([]k8s.PrometheusHistogramBucket, 40)
	for i := range buckets {
		buckets[i] = k8s.PrometheusHistogramBucket{Rule: 0, Lower: float64(i), Upper: float64(i + 1), Count: float64(i%7 + 1)}
	}
	samples := make([]k8s.PrometheusHistogramSample, 480)
	for i := range samples {
		samples[i] = k8s.PrometheusHistogramSample{T: float64(1000 + i), Count: 100, Sum: 50, Buckets: buckets}
	}
	build := func() []map[string]interface{} {
		item := map[string]interface{}{"metric": map[string]interface{}{}, "points": []map[string]float64{}}
		withHistograms(item, nil, samples)
		return []map[string]interface{}{item}
	}
	whole := build()
	if got := len(whole[0]["histograms"].([]map[string]interface{})); got != 480 {
		t.Fatalf("the pool's answer keeps %d samples, want 480", got)
	}
	items := build()
	capOwnHistograms(items)
	hs := items[0]["histograms"].([]map[string]interface{})
	if len(hs) != ownHistogramSamples || items[0]["samples_total"] != 480 {
		t.Fatalf("%d samples, samples_total %v", len(hs), items[0]["samples_total"])
	}
	if hs[0]["t"] != 1000.0 || hs[len(hs)-1]["t"] != 1479.0 {
		t.Errorf("first and last kept: %v %v", hs[0]["t"], hs[len(hs)-1]["t"])
	}
	for _, h := range hs {
		if b := h["buckets"].([]map[string]interface{}); len(b) != ownHistogramBuckets || h["buckets_total"] != 40 {
			t.Fatalf("%d buckets, buckets_total %v", len(b), h["buckets_total"])
		}
	}
	// neighbours are merged, not cut: the observations add up to what the 40 buckets held
	want := 0.0
	for _, b := range buckets {
		want += b.Count
	}
	if got := bucketCountSum(hs[0]); got != want {
		t.Errorf("the merged buckets hold %v observations, the 40 held %v", got, want)
	}
	if items[0]["histogram_cut"] != true {
		t.Errorf("an item whose buckets were merged says so: %v", items[0]["histogram_cut"])
	}
	raw, _ := json.Marshal(items)
	if len(raw) > 1<<20 {
		t.Errorf("a series of native histograms is %d bytes", len(raw))
	}
}
