package handler

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

func bucketCountSum(h map[string]interface{}) float64 {
	sum := 0.0
	for _, b := range h["buckets"].([]map[string]interface{}) {
		sum += b["count"].(float64)
	}
	return sum
}

// bucketQuantile is a quantile of one sample's buckets, read inside the bucket by linear interpolation.
func bucketQuantile(h map[string]interface{}, q float64) float64 {
	buckets := h["buckets"].([]map[string]interface{})
	rank := q * bucketCountSum(h)
	seen := 0.0
	for _, b := range buckets {
		lower, upper := bucketBounds(b)
		c := b["count"].(float64)
		if seen+c >= rank {
			return lower + (upper-lower)*(rank-seen)/c
		}
		seen += c
	}
	_, upper := bucketBounds(buckets[len(buckets)-1])
	return upper
}

// positiveBuckets are n buckets of schema 3's boundaries 2^(i/8), from the one numbered first, each holding count.
func positiveBuckets(first, n int, count float64) []k8s.PrometheusHistogramBucket {
	out := make([]k8s.PrometheusHistogramBucket, 0, n)
	for i := first; i < first+n; i++ {
		out = append(out, k8s.PrometheusHistogramBucket{Rule: 0, Lower: math.Pow(2, float64(i)/8), Upper: math.Pow(2, float64(i+1)/8), Count: count})
	}
	return out
}

func instantItemOf(buckets []k8s.PrometheusHistogramBucket) map[string]interface{} {
	item := map[string]interface{}{"metric": map[string]interface{}{}}
	withHistograms(item, &k8s.PrometheusHistogramSample{T: 1, Count: 1, Sum: 1, Buckets: buckets}, nil)
	return item
}

// A sample with more buckets than the AI's routes keep has its neighbours merged: the observations add up and the tail
// stays, so a quantile read from it is the one the whole sample gives (cutting the 24 busiest took 23% of the
// observations and read p99 76 times too low).
func TestOwnBucketsMergeNeighboursAndKeepTheTailOfABimodalDistribution(t *testing.T) {
	buckets := append(positiveBuckets(0, 30, 300), positiveBuckets(60, 20, 15)...)
	whole := instantItemOf(buckets)["histogram"].(map[string]interface{})
	wantP99, wantP50 := bucketQuantile(whole, 0.99), bucketQuantile(whole, 0.5)
	if wantP99 < 500 {
		t.Fatalf("the fixture's p99 is %v, in its slow mode (above 2^(60/8) = 181)", wantP99)
	}
	item := instantItemOf(buckets)
	capOwnHistograms([]map[string]interface{}{item})
	h := item["histogram"].(map[string]interface{})
	got := h["buckets"].([]map[string]interface{})
	if len(got) > ownHistogramBuckets || h["buckets_total"] != 50 {
		t.Fatalf("%d buckets, buckets_total %v", len(got), h["buckets_total"])
	}
	if bucketCountSum(h) != 9300 {
		t.Errorf("the merged buckets hold %v observations, want 9300", bucketCountSum(h))
	}
	if _, last := bucketBounds(got[len(got)-1]); last != buckets[49].Upper {
		t.Errorf("the tail ends at %v, want %v", last, buckets[49].Upper)
	}
	if p99 := bucketQuantile(h, 0.99); math.Abs(p99-wantP99)/wantP99 > 0.03 {
		t.Errorf("p99 %v after merging, %v before", p99, wantP99)
	}
	if p50 := bucketQuantile(h, 0.5); math.Abs(p50-wantP50)/wantP50 > 0.1 {
		t.Errorf("p50 %v after merging, %v before", p50, wantP50)
	}
	if item["histogram_cut"] != true {
		t.Errorf("an answer whose buckets were merged says so, on an instant sample too: %v", item)
	}
}

// The zero bucket and the two sides of zero are never merged into one another.
func TestOwnBucketsNeverMergeAcrossZero(t *testing.T) {
	var buckets []k8s.PrometheusHistogramBucket
	// the neighbours start exactly where the zero bucket ends (as the client library's ±2^-128 and its next bucket do),
	// so only the check of the sides keeps them from being merged into it
	for k := 29; k >= 0; k-- {
		buckets = append(buckets, k8s.PrometheusHistogramBucket{Rule: 1, Lower: -1e-9 * math.Pow(2, float64(k+1)/8), Upper: -1e-9 * math.Pow(2, float64(k)/8), Count: 2})
	}
	buckets = append(buckets, k8s.PrometheusHistogramBucket{Rule: 3, Lower: -1e-9, Upper: 1e-9, Count: 7})
	for k := 0; k < 30; k++ {
		buckets = append(buckets, k8s.PrometheusHistogramBucket{Rule: 0, Lower: 1e-9 * math.Pow(2, float64(k)/8), Upper: 1e-9 * math.Pow(2, float64(k+1)/8), Count: 2})
	}
	item := instantItemOf(buckets)
	capOwnHistograms([]map[string]interface{}{item})
	h := item["histogram"].(map[string]interface{})
	if bucketCountSum(h) != 127 {
		t.Errorf("%v observations, want 127", bucketCountSum(h))
	}
	zero := 0
	for _, b := range h["buckets"].([]map[string]interface{}) {
		lower, upper := bucketBounds(b)
		if lower < 0 && upper > 0 {
			zero++
			if lower != -1e-9 || upper != 1e-9 || b["count"] != 7.0 {
				t.Errorf("the zero bucket was changed: %v", b)
			}
		}
	}
	if zero != 1 {
		t.Errorf("%d buckets hold zero, want the zero bucket alone", zero)
	}
	if n := len(h["buckets"].([]map[string]interface{})); n > ownHistogramBuckets {
		t.Errorf("%d buckets", n)
	}
}

// A float answer and a sample with few buckets are not marked.
func TestOwnHistogramsWithFewBucketsAreNotMarkedAsCut(t *testing.T) {
	item := instantItemOf(positiveBuckets(0, ownHistogramBuckets, 1))
	capOwnHistograms([]map[string]interface{}{item})
	if _, ok := item["histogram_cut"]; ok {
		t.Errorf("%v", item)
	}
	if _, ok := item["histogram"].(map[string]interface{})["buckets_total"]; ok {
		t.Errorf("%v", item)
	}
}

// One answer's histograms are kept to ownHistogramBytes: 100 series of 121 samples of 40 buckets leave the series past
// the budget with no histograms and say so.
func TestOwnHistogramsOfManySeriesStayUnderTheAnswerSize(t *testing.T) {
	samples := make([]k8s.PrometheusHistogramSample, 121)
	for i := range samples {
		samples[i] = k8s.PrometheusHistogramSample{T: float64(1000 + i), Count: 1, Sum: 1, Buckets: positiveBuckets(0, 40, 3)}
	}
	items := make([]map[string]interface{}, 100)
	for i := range items {
		items[i] = map[string]interface{}{"metric": map[string]interface{}{"pod": fmt.Sprint("p", i)}, "points": []map[string]float64{}}
		withHistograms(items[i], nil, samples)
	}
	capOwnHistograms(items)
	raw, err := json.Marshal(map[string]interface{}{"available": true, "results": items})
	if err != nil || len(raw) > 1<<20 {
		t.Fatalf("%d bytes, %v", len(raw), err)
	}
	if _, ok := items[0]["histograms"]; !ok {
		t.Errorf("the first series keeps its histograms")
	}
	dropped := 0
	for _, item := range items {
		if item["histogram_dropped"] == true {
			dropped++
			if _, ok := item["histograms"]; ok || item["histogram_cut"] != true {
				t.Errorf("a series left without histograms says so and holds none: %v", item)
			}
		}
	}
	if dropped == 0 || dropped == len(items) {
		t.Errorf("%d of 100 series dropped", dropped)
	}
}

// bucketsBody is the JSON of n 2^(i/8) buckets in Prometheus's API, each holding 3.
func bucketsBody(n int) string {
	var b strings.Builder
	for i := 0; i < n; i++ {
		if i > 0 {
			b.WriteString(",")
		}
		fmt.Fprintf(&b, `[0,"%s","%s","3"]`, strconv.FormatFloat(math.Pow(2, float64(i)/8), 'g', -1, 64), strconv.FormatFloat(math.Pow(2, float64(i+1)/8), 'g', -1, 64))
	}
	return b.String()
}

func histogramRangeBody(series, samples, buckets int) string {
	one := bucketsBody(buckets)
	var b strings.Builder
	b.WriteString(`{"status":"success","data":{"resultType":"matrix","result":[`)
	for s := 0; s < series; s++ {
		if s > 0 {
			b.WriteString(",")
		}
		fmt.Fprintf(&b, `{"metric":{"pod":"p%d"},"histograms":[`, s)
		for i := 0; i < samples; i++ {
			if i > 0 {
				b.WriteString(",")
			}
			fmt.Fprintf(&b, `[%d,{"count":"%d","sum":"1","buckets":[%s]}]`, 1764140000+i, 3*buckets, one)
		}
		b.WriteString(`]}`)
	}
	b.WriteString(`]}}`)
	return b.String()
}

func histogramInstantBody(buckets int) string {
	return `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"job":"api"},"histogram":[1764140000,{"count":"120","sum":"1","buckets":[` + bucketsBody(buckets) + `]}]}]}}`
}

type ownReply struct {
	Results []struct {
		Histogram *struct {
			Buckets      []json.RawMessage `json:"buckets"`
			BucketsTotal int               `json:"buckets_total"`
		} `json:"histogram"`
		Histograms []struct {
			Buckets      []json.RawMessage `json:"buckets"`
			BucketsTotal int               `json:"buckets_total"`
		} `json:"histograms"`
		SamplesTotal     int  `json:"samples_total"`
		HistogramCut     bool `json:"histogram_cut"`
		HistogramDropped bool `json:"histogram_dropped"`
	} `json:"results"`
}

func ownRouteReply(t *testing.T, call func(h *Handler, q string) *httptest.ResponseRecorder, instant, ranged string, q string) (ownReply, int) {
	t.Helper()
	h := promValuesAPI(t, &instant, &ranged)
	w := call(h, q)
	if w.Code != http.StatusOK {
		t.Fatalf("%d %.200s", w.Code, w.Body.String())
	}
	var reply ownReply
	if err := json.Unmarshal(w.Body.Bytes(), &reply); err != nil {
		t.Fatalf("not JSON (%d bytes): %v", w.Body.Len(), err)
	}
	return reply, w.Body.Len()
}

var everyone = auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {"*"}}}

func queryRangeCall(h *Handler, q string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.PrometheusQueryRange(w, logSearchRequestAs("/api/v1/prometheus/query_range?start=1764140000&end=1764140480&step=1&query="+url.QueryEscape(q), "c1", "", everyone))
	return w
}

func queryCall(h *Handler, q string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.PrometheusQuery(w, logSearchRequestAs("/api/v1/prometheus/query?query="+url.QueryEscape(q), "c1", "", everyone))
	return w
}

func queryAtCall(h *Handler, q string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.PrometheusQuery(w, logSearchRequestAs("/api/v1/prometheus/query?time=1764140000&query="+url.QueryEscape(q), "c1", "", everyone))
	return w
}

// The routes the AI's tools read cut a native histogram answer (the handlers call capOwnHistograms).
func TestOwnRangeRouteCutsNativeHistograms(t *testing.T) {
	reply, size := ownRouteReply(t, queryRangeCall, "", histogramRangeBody(1, 480, 40), `rate(own_range_hist[5m])`)
	if len(reply.Results) != 1 || len(reply.Results[0].Histograms) != ownHistogramSamples || reply.Results[0].SamplesTotal != 480 {
		t.Fatalf("%+v", reply.Results)
	}
	if b := reply.Results[0].Histograms[0]; len(b.Buckets) != ownHistogramBuckets || b.BucketsTotal != 40 || !reply.Results[0].HistogramCut {
		t.Errorf("%d buckets, buckets_total %d, cut %v", len(b.Buckets), b.BucketsTotal, reply.Results[0].HistogramCut)
	}
	if size > 1<<20 {
		t.Errorf("%d bytes", size)
	}
}

func TestOwnInstantRoutesCutNativeHistograms(t *testing.T) {
	for name, call := range map[string]func(h *Handler, q string) *httptest.ResponseRecorder{"now": queryCall, "at a time": queryAtCall} {
		reply, _ := ownRouteReply(t, call, histogramInstantBody(40), "", `own_instant_hist_`+strings.ReplaceAll(name, " ", "_"))
		if len(reply.Results) != 1 || reply.Results[0].Histogram == nil {
			t.Fatalf("%s: %+v", name, reply.Results)
		}
		if b := reply.Results[0].Histogram; len(b.Buckets) != ownHistogramBuckets || b.BucketsTotal != 40 || !reply.Results[0].HistogramCut {
			t.Errorf("%s: %d buckets, buckets_total %d, cut %v", name, len(b.Buckets), b.BucketsTotal, reply.Results[0].HistogramCut)
		}
	}
}

// 100 series of 121 samples of 40 buckets used to be a 12.5 MiB answer the AI's tool read as "unexpected end of JSON input".
func TestOwnRangeRouteAnswerOfManySeriesStaysReadable(t *testing.T) {
	reply, size := ownRouteReply(t, queryRangeCall, "", histogramRangeBody(100, 121, 40), `rate(own_range_many_hist[5m])`)
	if size > 1<<20 {
		t.Fatalf("%d bytes", size)
	}
	if len(reply.Results) != 100 {
		t.Fatalf("%d series", len(reply.Results))
	}
	dropped := 0
	for _, r := range reply.Results {
		if r.HistogramDropped {
			dropped++
		}
		if !r.HistogramCut {
			t.Errorf("every series was cut: %+v", r)
		}
	}
	if dropped == 0 {
		t.Errorf("no series was left without histograms")
	}
}

// A merged bucket has the first one's lower end and left rule, the second one's upper end and right rule, and both counts
// (rule 0 open left and closed right, 1 closed left and open right, 2 open both, 3 closed both).
func TestMergedBucketTakesItsEndsAndRulesFromTheTwoItMerges(t *testing.T) {
	bucket := func(rule int, lower, upper, count float64) map[string]interface{} {
		return map[string]interface{}{"rule": rule, "lower": lower, "upper": upper, "count": count}
	}
	for _, c := range []struct{ a, b, want int }{{0, 0, 0}, {1, 1, 1}, {1, 0, 3}, {0, 1, 2}, {2, 3, 0}, {3, 2, 1}, {2, 2, 2}, {3, 3, 3}} {
		got := mergeBuckets(bucket(c.a, 1, 2, 3), bucket(c.b, 2, 4, 5))
		if got["rule"] != c.want || got["lower"] != 1.0 || got["upper"] != 4.0 || got["count"] != 8.0 {
			t.Errorf("rules %d and %d: %v, want rule %d, 1 to 4, count 8", c.a, c.b, got, c.want)
		}
	}
}
