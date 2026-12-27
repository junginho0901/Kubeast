package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"math/rand"
	"net/http"
	"reflect"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"testing"
	"testing/iotest"
	"time"
)

func cutOf(t *testing.T, body string, keep int) ([]PrometheusInstantSeries, int, int64, []string, error) {
	t.Helper()
	return decodeSeriesCut(strings.NewReader(body), keep)
}

// The stats that come after the result, the warnings, a scalar and a string answer, and the NaN of a sample are read as
// readPromAnswer and the conversions after it read them.
func TestDecodeSeriesCutReadsWhatTheTreeReadsWhereverItsPartsLie(t *testing.T) {
	kept, more, samples, warnings, err := cutOf(t, `{"status":"success","data":{"resultType":"matrix","result":[`+
		`{"values":[[1796255940,"1"],[1796256000,"NaN"],[1796256060,"+Inf"],[1796256120,"-Inf"]],"metric":{"pod":"a"}},`+
		`{"metric":{"pod":"b"},"values":[]}],"stats":{"samples":{"totalQueryableSamples":42}}},"warnings":["store x did not answer"]}`, 10)
	if err != nil || more != 0 || samples != 42 || len(kept) != 2 || !reflect.DeepEqual(warnings, []string{"store x did not answer"}) {
		t.Fatalf("%v %d %d %d %v", err, more, samples, len(kept), warnings)
	}
	p := kept[0].Points
	if len(p) != 4 || p[0] != (PrometheusRangePoint{T: 1796255940, V: 1}) || !math.IsNaN(p[1].V) || !math.IsInf(p[2].V, 1) || !math.IsInf(p[3].V, -1) {
		t.Fatalf("points %v", p)
	}
	if kept[1].Points == nil || len(kept[1].Points) != 0 {
		t.Fatalf("a matrix row with no samples holds %v", kept[1].Points)
	}
	// stats before the result, and none
	if _, _, samples, _, err := cutOf(t, `{"status":"success","data":{"stats":{"samples":{"totalQueryableSamples":7}},"resultType":"vector","result":[]}}`, 5); err != nil || samples != 7 {
		t.Fatalf("stats first: %v %d", err, samples)
	}
	if _, _, samples, _, err := cutOf(t, answerBodies["vector"], 5); err != nil || samples != SamplesUnknown {
		t.Fatalf("no stats: %v %d", err, samples)
	}
	// scalar and string answers: one series without labels
	kept, _, _, _, err = cutOf(t, answerBodies["scalar"], 5)
	if err != nil || len(kept) != 1 || kept[0].Value != 42 || len(kept[0].Metric) != 0 || kept[0].Text != nil {
		t.Fatalf("scalar: %v %+v", err, kept)
	}
	kept, _, _, _, err = cutOf(t, answerBodies["string"], 5)
	if err != nil || len(kept) != 1 || kept[0].Text == nil || *kept[0].Text != "hello" {
		t.Fatalf("string: %v %+v", err, kept)
	}
	// every answer of answerBodies gives the series of the tree's reading
	for name, body := range answerBodies {
		rows, _, rerr := readPromAnswer([]byte(body), true)
		kept, _, _, _, err := cutOf(t, body, 5)
		if (rerr == nil) != (err == nil) {
			t.Errorf("%s: tree error %v, stream error %v", name, rerr, err)
			continue
		}
		if rerr != nil {
			continue
		}
		var want []PrometheusQueryResult
		for _, r := range rows {
			metric, _ := r["metric"].(map[string]interface{})
			switch {
			case r["values"] != nil:
				want = append(want, PrometheusQueryResult{Metric: metric, Points: rangePoints(r["values"].([]interface{}))})
			case r["string"] != nil:
				text, _ := r["string"].([]interface{})[1].(string)
				want = append(want, PrometheusQueryResult{Metric: metric, Text: &text})
			default:
				want = append(want, PrometheusQueryResult{Metric: metric, Value: extractPrometheusValue(r)})
			}
		}
		if len(want) != len(kept) {
			t.Errorf("%s: tree %d series, stream %d", name, len(want), len(kept))
			continue
		}
		for i := range want {
			if kept[i].Histogram != nil || len(kept[i].Histograms) > 0 {
				continue
			}
			got := PrometheusQueryResult(kept[i])
			g, w := fmt.Sprintf("%+v", got), fmt.Sprintf("%+v", want[i])
			if got.Text != nil && want[i].Text != nil {
				g, w = fmt.Sprint(got.Metric, *got.Text), fmt.Sprint(want[i].Metric, *want[i].Text)
			}
			if g != w {
				t.Errorf("%s series %d: %s, tree %s", name, i, g, w)
			}
		}
	}
}

// A store's error answer, an answer that is cut short and one that is not JSON are errors, in the words readPromAnswer
// uses where it has them.
func TestDecodeSeriesCutRefusesWhatReadPromAnswerRefuses(t *testing.T) {
	_, _, _, _, err := cutOf(t, answerBodies["status error"], 5)
	if err == nil || err.Error() != "prometheus query returned status: error" {
		t.Errorf("status error: %v", err)
	}
	whole := `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"a":"b"},"values":[[1,"2"],[3,"4"]]},{"metric":{"a":"c"},"values":[[1,"2"]]}]}}`
	for _, cutAt := range []int{10, 60, len(whole) - 8, len(whole) - 1} {
		if _, _, _, _, err := cutOf(t, whole[:cutAt], 5); err == nil || !strings.HasPrefix(err.Error(), "parse prometheus response: ") {
			t.Errorf("cut at %d: %v", cutAt, err)
		}
	}
	if _, _, _, _, err := cutOf(t, answerBodies["not JSON"], 5); err == nil || !strings.HasPrefix(err.Error(), "parse prometheus response: ") {
		t.Errorf("not JSON: %v", err)
	}
	// a body that fails to be read to its end says that, not a parse error
	broken := errors.New("connection reset")
	r := iotest.ErrReader(broken)
	if _, _, _, _, err := decodeSeriesCut(r, 5); !errors.Is(err, broken) {
		t.Errorf("a failed read: %v", err)
	}
	if err := upstreamIfRead(errAnswerTooLarge); !errors.Is(err, ErrPrometheusUpstream) {
		t.Errorf("too large: %v", err)
	}
	if err := upstreamIfRead(ErrTooManySamples); errors.Is(err, ErrPrometheusUpstream) {
		t.Errorf("too many samples is the answer's own size, not the store's failure: %v", err)
	}
}

// A native histogram is the sample the tree's reading makes of it, in a vector and in a matrix.
func TestDecodeSeriesCutReadsNativeHistograms(t *testing.T) {
	h := `[1796256000,{"count":"3","sum":"4.5","buckets":[[0,"1","2","1"],[3,"-Inf","+Inf","2"]]}]`
	body := `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"a":"b"},"histogram":` + h + `}]}}`
	kept, _, _, _, err := cutOf(t, body, 5)
	rows, _, _ := readPromAnswer([]byte(body), true)
	want := instantHistogram(rows[0])
	if err != nil || len(kept) != 1 || kept[0].Histogram == nil || !reflect.DeepEqual(kept[0].Histogram, want) {
		t.Fatalf("%v %+v want %+v", err, kept, want)
	}
	body = `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"a":"b"},"values":[[1,"2"]],"histograms":[` + h + `,` + h + `]}]}}`
	kept, _, _, _, err = cutOf(t, body, 5)
	rows, _, _ = readPromAnswer([]byte(body), true)
	if err != nil || len(kept) != 1 || !reflect.DeepEqual(kept[0].Histograms, rangeHistograms(rows[0])) || len(kept[0].Histograms) != 2 || len(kept[0].Points) != 1 {
		t.Fatalf("%v %+v", err, kept)
	}
	body = `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{},"histograms":[` + h + `]}]}}`
	kept, _, _, _, err = cutOf(t, body, 5)
	if err != nil || len(kept) != 1 || kept[0].Points == nil || len(kept[0].Points) != 0 || len(kept[0].Histograms) != 1 {
		t.Fatalf("a histogram-only matrix row: %v %+v", err, kept)
	}
}

// A sample list of another shape than [[t,"v"],…] is read as rangePoints reads it.
func TestSampleListFallsBackToRangePointsForOtherShapes(t *testing.T) {
	for _, values := range []string{
		`[[1,"2"]]`, ` [ [ 1.5 , "2e3" ] , [ 2 , "x" ] ] `, `[[1,"2",3],[4]]`, `[[1,2]]`, `[[1,"a\u0062"]]`, `null`, `[]`,
	} {
		var l sampleList
		if err := l.UnmarshalJSON([]byte(values)); err != nil {
			t.Errorf("%s: %v", values, err)
			continue
		}
		var generic []interface{}
		if values != "null" {
			if err := jsonUnmarshalForTest(values, &generic); err != nil {
				t.Fatal(err)
			}
		}
		want := rangePoints(generic)
		if len(want) == 0 && len(l.pts) == 0 {
			continue
		}
		if !reflect.DeepEqual(l.pts, want) {
			t.Errorf("%s: %v, rangePoints %v", values, l.pts, want)
		}
	}
}

// Past keep series the kept are the first in the order of their labels, and the others are counted.
func TestDecodeSeriesCutKeepsTheFirstInTheOrderOfTheirLabels(t *testing.T) {
	var parts []string
	for _, i := range []int{5, 3, 9, 0, 7, 1, 8, 2, 6, 4} {
		parts = append(parts, fmt.Sprintf(`{"metric":{"pod":"p%d"},"values":[[1,"%d"]]}`, i, i))
	}
	body := `{"status":"success","data":{"resultType":"matrix","result":[` + strings.Join(parts, ",") + `]}}`
	kept, more, _, _, err := cutOf(t, body, 4)
	if err != nil || more != 6 || len(kept) != 4 {
		t.Fatalf("%v %d %d", err, more, len(kept))
	}
	for i, s := range kept {
		if s.Metric["pod"] != fmt.Sprintf("p%d", i) || s.Points[0].V != float64(i) {
			t.Fatalf("series %d is %v %v", i, s.Metric, s.Points)
		}
	}
	kept, more, _, _, _ = cutOf(t, body, 0)
	if more != 0 || len(kept) != 10 || kept[0].Metric["pod"] != "p5" {
		t.Fatalf("no limit: %d kept, more %d, first %v", len(kept), more, kept[0].Metric)
	}
}

// The series kept, and their order, are those the whole answer's cut made: all in the order they came up to keep, past
// it the first keep by labels (equal labels in the order they came), for random answers whose labels repeat.
func TestDecodeSeriesCutKeepsWhatTheWholeAnswersCutKept(t *testing.T) {
	rng := rand.New(rand.NewSource(20261210))
	names := []string{"pod", "namespace", "container", "job", "a_b", "__name__"}
	for round := 0; round < 40; round++ {
		n := rng.Intn(501)
		if round < 4 {
			n = []int{0, 200, 201, 500}[round]
		}
		keys := make([]string, n)
		parts := make([]string, n)
		for i := range parts {
			labels := map[string]interface{}{}
			var lb []string
			for _, name := range names {
				if rng.Intn(3) == 0 {
					v := strconv.Itoa(rng.Intn(40))
					labels[name] = v
					lb = append(lb, `"`+name+`":"`+v+`"`)
				}
			}
			keys[i] = seriesLabelsKey(labels)
			metric := `{` + strings.Join(lb, ",") + `}`
			if rng.Intn(2) == 0 {
				parts[i] = `{"values":[[1764140000,"` + strconv.Itoa(i) + `"]],"metric":` + metric + `}`
			} else {
				parts[i] = `{"metric":` + metric + `,"values":[[1764140000,"` + strconv.Itoa(i) + `"]]}`
			}
		}
		order := make([]int, n)
		for i := range order {
			order[i] = i
		}
		wantMore := 0
		if n > 200 {
			sort.SliceStable(order, func(a, b int) bool { return keys[order[a]] < keys[order[b]] })
			order, wantMore = order[:200], n-200
		}
		body := `{"status":"success","data":{"resultType":"matrix","result":[` + strings.Join(parts, ",") + `]}}`
		kept, more, _, _, err := cutOf(t, body, 200)
		if err != nil || more != wantMore || len(kept) != len(order) {
			t.Fatalf("round %d (%d series): %v, %d kept, more %d; want %d, %d", round, n, err, len(kept), more, len(order), wantMore)
		}
		for i, idx := range order {
			if int(kept[i].Points[0].V) != idx {
				t.Fatalf("round %d series %d: the %.0f-th, want the %d-th", round, i, kept[i].Points[0].V, idx)
			}
		}
	}
}

// What a failed read through the API server proxy is, is the same for a read that is streamed: the API server's own
// Status from the Service's answer, a refusal from an error, a redirect not followed.
func TestStreamedProxyReadsTellTheAPIServersAnswersFromTheStores(t *testing.T) {
	ctx := context.Background()
	cases := map[string]answer{
		"store 401":             storeText(http.StatusUnauthorized, "Unauthorized"),
		"store 403":             storeText(http.StatusForbidden, "Forbidden (user=x, verb=get)"),
		"API server 403":        apiStatus(http.StatusForbidden, "Forbidden", `services \"prometheus:9\" is forbidden`),
		"API server 404":        apiStatus(http.StatusNotFound, "NotFound", `services \"prometheus\" not found`),
		"API server 503":        apiStatus(http.StatusServiceUnavailable, "ServiceUnavailable", `no endpoints available for service \"prometheus:9\"`),
		"store 400":             {code: http.StatusBadRequest, contentType: "application/json", body: `{"status":"error","errorType":"bad_data","error":"parse error"}`},
		"store 422 text":        storeText(http.StatusUnprocessableEntity, "expression cannot be evaluated"),
		"store 500":             storeText(http.StatusInternalServerError, "boom"),
		"redirect outside":      {location: "/api/v1/namespaces/kube-system/secrets"},
		"success is not failed": {code: http.StatusOK, contentType: "application/json", body: promAnswer},
	}
	for name, a := range cases {
		s, _ := proxyAPIServer(t, map[string]answer{promProxy + "/api/v1/query": a, promProxy + "/api/v1/query_range": a})
		_, errOld := s.PrometheusQuery(ctx, "up")
		now := time.Now()
		cut, errCut := s.PrometheusQueryRangeCut(ctx, "up", now.Add(-time.Hour), now, 15, 200)
		if (errOld == nil) != (errCut == nil) {
			t.Errorf("%s: read whole: %v, streamed: %v", name, errOld, errCut)
			continue
		}
		if errOld != nil && errOld.Error() != errCut.Error() {
			t.Errorf("%s:\n whole   %v\n streamed %v", name, errOld, errCut)
		}
		if errOld != nil && errors.Is(errOld, ErrPrometheusUpstream) != errors.Is(errCut, ErrPrometheusUpstream) {
			t.Errorf("%s: upstream %v, streamed %v", name, errors.Is(errOld, ErrPrometheusUpstream), errors.Is(errCut, ErrPrometheusUpstream))
		}
		if errOld == nil && len(cut.Series) != 1 {
			t.Errorf("%s: %d series streamed", name, len(cut.Series))
		}
	}
}

// A cut answer is kept for the TTL under a key of its own and its bytes count: the cache keeps the 16 MiB of bounds.
func TestCutCacheServesAnAnswerForItsTTLAndCountsItsBytes(t *testing.T) {
	c := newPromCutCache(time.Minute)
	now := time.Unix(1000, 0)
	c.now = func() time.Time { return now }
	reads := 0
	fetch := func(context.Context) (*promCutAnswer, error) {
		reads++
		pts := make([]PrometheusRangePoint, 241)
		return &promCutAnswer{series: []PrometheusInstantSeries{{Metric: map[string]interface{}{"pod": "a"}, Points: pts}}, more: 5, samples: 9}, nil
	}
	a, ran, err := c.doCtxRan(context.Background(), "k", fetch)
	if err != nil || !ran || a.more != 5 || a.bytes < 241*16 {
		t.Fatalf("%v %v %+v", err, ran, a)
	}
	if _, ran, _ = c.doCtxRan(context.Background(), "k", fetch); ran || reads != 1 {
		t.Fatalf("second read: ran %v, reads %d", ran, reads)
	}
	now = now.Add(2 * time.Minute)
	if _, ran, _ = c.doCtxRan(context.Background(), "k", fetch); !ran || reads != 2 {
		t.Fatalf("after the TTL: ran %v, reads %d", ran, reads)
	}
	c.maxBytes = 100
	c.doCtxRan(context.Background(), "big", fetch)
	if _, ok := c.get("big"); ok {
		t.Fatal("an answer past the bytes bound was kept")
	}
}

func jsonUnmarshalForTest(s string, v interface{}) error { return json.Unmarshal([]byte(s), v) }

// What a cut answer's bytes count is not less than the heap it holds.
func TestCutCacheBytesAreNotLessThanTheHeapTheyHold(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates some 4 MiB")
	}
	if !inOwnProcess(t) {
		return
	}
	const entries = 40
	keep := make([]*promCutAnswer, 0, entries)
	counted := 0
	before := heapInUse()
	for i := 0; i < entries; i++ {
		series := make([]PrometheusInstantSeries, 0, 20)
		for j := 0; j < 20; j++ {
			metric := map[string]interface{}{"__name__": "container_x", "pod": fmt.Sprintf("pod-%d-%d", i, j), "namespace": "ns", "id": "/kubepods/burstable/pod0000"}
			pts := make([]PrometheusRangePoint, 241)
			series = append(series, PrometheusInstantSeries{Metric: metric, Points: pts})
		}
		a := &promCutAnswer{series: series, more: 1, samples: 1}
		a.bytes = promCutBytes("key", series)
		counted += a.bytes
		keep = append(keep, a)
	}
	after := heapInUse()
	runtime.KeepAlive(keep)
	held := int(after) - int(before)
	t.Logf("%d bytes counted, %d held", counted, held)
	if counted < held || counted > 2*held {
		t.Errorf("%d bytes counted for %d held", counted, held)
	}
	_ = keep[0]
}

// The samples the kept series hold are bounded at 500 000 (a native histogram's buckets counted); a series that is
// dropped, or that a better one replaced, does not count.
func TestDecodeSeriesCutRefusesWhatHoldsMoreThanTheSampleBudget(t *testing.T) {
	series := func(pod string, points int) string {
		return `{"metric":{"pod":"` + pod + `"},"values":[` + strings.Repeat(`[1,"2"],`, points-1) + `[1,"2"]]}`
	}
	body := func(parts ...string) string {
		return `{"status":"success","data":{"resultType":"matrix","result":[` + strings.Join(parts, ",") + `]}}`
	}
	if _, _, _, _, err := cutOf(t, body(series("a", 300000), series("b", 300000)), 5); !errors.Is(err, ErrTooManySamples) {
		t.Errorf("two series of 300 000: %v", err)
	}
	if _, _, _, _, err := cutOf(t, body(series("a", 300000), series("b", 300000)), 1); err != nil {
		t.Errorf("keep 1 of two series of 300 000: %v", err)
	}
	if _, _, _, _, err := cutOf(t, body(series("b", 300000), series("a", 300000)), 1); err != nil {
		t.Errorf("a better series replaces the held one: %v", err)
	}
	buckets := strings.Repeat(`[0,"1","2","1"],`, 2999) + `[0,"1","2","1"]`
	hist := `{"metric":{"pod":"h"},"histograms":[[1,{"count":"3","sum":"4","buckets":[` + buckets + `]}]]}`
	if _, _, _, _, err := cutOf(t, body(hist, hist, hist), 5); err != nil {
		t.Errorf("3 histograms of 3 000 buckets: %v", err)
	}
	many := strings.Repeat(hist+",", 200) + hist
	if _, _, _, _, err := cutOf(t, body(many), 500); !errors.Is(err, ErrTooManySamples) {
		t.Errorf("201 histograms of 3 000 buckets: %v", err)
	}
}

// One element of the result is held whole in the decoder's buffer before its samples are read: past maxRowBytes the read
// ends as an answer of too many samples, whatever the element holds, and a series of more samples than the budget ends
// the read as soon as the budget is passed, before the rest of its samples are made.
func TestDecodeSeriesCutBoundsOneElementOfTheResult(t *testing.T) {
	var read int64
	counted := func(s string) io.Reader {
		return &countReader{r: strings.NewReader(s), n: &read}
	}
	head := `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"pod":"a"},"values":[`
	one := strings.Repeat(`[1,"2"],`, 2100000-1) + `[1,"2"]]}]}}`
	if _, _, _, _, err := decodeSeriesCut(counted(head+one), 5); !errors.Is(err, ErrTooManySamples) {
		t.Errorf("one series of 2 100 000 samples: %v", err)
	}
	read = 0
	wide := `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"pod":"` + strings.Repeat("a", maxRowBytes+1<<20) + `"},"values":[]}]}}`
	if _, _, _, _, err := decodeSeriesCut(counted(wide), 5); !errors.Is(err, ErrTooManySamples) {
		t.Errorf("one element of %d MiB: %v", len(wide)>>20, err)
	}
	if read > maxRowBytes+8<<20 {
		t.Errorf("one element of %d MiB: %d MiB of it were read", len(wide)>>20, read>>20)
	}
}

// A list of samples stops being read when it is past the budget: no more of its samples are made.
func TestSampleListStopsAtTheSampleBudget(t *testing.T) {
	b := []byte(`[` + strings.Repeat(`[1,"2"],`, 1000000) + `[1,"2"]]`)
	var l sampleList
	var err error
	total := func() uint64 {
		var before, after runtime.MemStats
		runtime.GC()
		runtime.ReadMemStats(&before)
		err = l.UnmarshalJSON(b)
		runtime.ReadMemStats(&after)
		return after.TotalAlloc - before.TotalAlloc
	}()
	if !errors.Is(err, ErrTooManySamples) {
		t.Fatalf("1 000 001 samples: %v", err)
	}
	if cap(l.pts) >= 1000001 {
		t.Errorf("the list kept growing past the budget: capacity %d", cap(l.pts))
	}
	// 500 001 samples of 16 bytes grown by appending take about 40 MiB; the list stops there and makes no more
	if total > 80<<20 {
		t.Errorf("a list past the budget allocated %d MiB", total>>20)
	}
}

type countReader struct {
	r io.Reader
	n *int64
}

func (c *countReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	*c.n += int64(n)
	return n, err
}
