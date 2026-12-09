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
	"sort"
	"strconv"
	"strings"
	"testing"
	"testing/iotest"
	"time"
)

func cutOf(t *testing.T, body string, keep int) ([]PrometheusQueryResult, int, []string, error) {
	t.Helper()
	return decodeSeriesCut(strings.NewReader(body), keep)
}

// The warnings, a scalar and a string answer, and the NaN of a sample are read as the tree's reading read them, wherever
// the answer's parts lie.
func TestDecodeSeriesCutReadsWhatTheTreeReads(t *testing.T) {
	kept, more, warnings, err := cutOf(t, `{"warnings":["store x did not answer"],"status":"success","data":{"stats":{"samples":{"totalQueryableSamples":42}},"result":[`+
		`{"values":[[1796255940,"1"],[1796256000,"NaN"],[1796256060,"+Inf"],[1796256120,"-Inf"]],"metric":{"pod":"a"}},`+
		`{"metric":{"pod":"b"},"values":[]}],"resultType":"matrix"}}`, 10)
	if err != nil || more != 0 || len(kept) != 2 || !reflect.DeepEqual(warnings, []string{"store x did not answer"}) {
		t.Fatalf("%v %d %d %v", err, more, len(kept), warnings)
	}
	p := kept[0].Points
	if len(p) != 4 || p[0] != (PrometheusRangePoint{T: 1796255940, V: 1}) || !math.IsNaN(p[1].V) || !math.IsInf(p[2].V, 1) || !math.IsInf(p[3].V, -1) {
		t.Fatalf("points %v", p)
	}
	if kept[1].Points == nil || len(kept[1].Points) != 0 {
		t.Fatalf("a matrix row with no samples holds %v", kept[1].Points)
	}
	kept, _, _, err = cutOf(t, answerBodies["scalar"], 5)
	if err != nil || len(kept) != 1 || kept[0].Value != 42 || len(kept[0].Metric) != 0 || kept[0].Text != nil {
		t.Fatalf("scalar: %v %+v", err, kept)
	}
	kept, _, _, err = cutOf(t, answerBodies["scalar NaN"], 5)
	if err != nil || len(kept) != 1 || !math.IsNaN(kept[0].Value) {
		t.Fatalf("scalar NaN: %v %+v", err, kept)
	}
	kept, _, _, err = cutOf(t, answerBodies["string"], 5)
	if err != nil || len(kept) != 1 || kept[0].Text == nil || *kept[0].Text != "hello" {
		t.Fatalf("string: %v %+v", err, kept)
	}
	// every answer of answerBodies gives the series PrometheusQuery makes of the tree's reading
	for name, body := range answerBodies {
		rows, _, rerr := readPromAnswer([]byte(body), true)
		kept, _, _, err := cutOf(t, body, 5)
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
			g, w := fmt.Sprintf("%+v", kept[i]), fmt.Sprintf("%+v", want[i])
			if kept[i].Text != nil {
				g, w = fmt.Sprint(kept[i].Metric, *kept[i].Text), fmt.Sprint(want[i].Metric, *want[i].Text)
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
	_, _, _, err := cutOf(t, answerBodies["status error"], 5)
	if err == nil || err.Error() != "prometheus query returned status: error" {
		t.Errorf("status error: %v", err)
	}
	whole := `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"a":"b"},"values":[[1,"2"],[3,"4"]]},{"metric":{"a":"c"},"values":[[1,"2"]]}]}}`
	for _, cutAt := range []int{10, 60, len(whole) - 8, len(whole) - 1} {
		if _, _, _, err := cutOf(t, whole[:cutAt], 5); err == nil || !strings.HasPrefix(err.Error(), "parse prometheus response: ") {
			t.Errorf("cut at %d: %v", cutAt, err)
		}
	}
	if _, _, _, err := cutOf(t, answerBodies["not JSON"], 5); err == nil || !strings.HasPrefix(err.Error(), "parse prometheus response: ") {
		t.Errorf("not JSON: %v", err)
	}
	// a body that fails to be read to its end says that, not a parse error
	broken := errors.New("connection reset")
	if _, _, _, err := decodeSeriesCut(iotest.ErrReader(broken), 5); !errors.Is(err, broken) {
		t.Errorf("a failed read: %v", err)
	}
	if err := upstreamIfRead(errAnswerTooLarge); !errors.Is(err, ErrPrometheusUpstream) {
		t.Errorf("too large: %v", err)
	}
	if err := upstreamIfRead(ErrAnswerTooManySamples); errors.Is(err, ErrPrometheusUpstream) || !errors.Is(err, ErrAnswerTooManySamples) {
		t.Errorf("too many samples: %v", err)
	}
}

// A sample list of another shape than [[t,"v"],…] is read as rangePoints reads it.
func TestSampleListFallsBackToRangePointsForOtherShapes(t *testing.T) {
	for _, values := range []string{
		`[[1,"2"]]`, ` [ [ 1.5 , "2e3" ] , [ 2 , "x" ] ] `, `[[1,"2",3],[4]]`, `[[1,2]]`, `[[1,"a\u0062"]]`, `[[1,"NaN"],[2,"+Inf"]]`, `null`, `[]`,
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
		if fmt.Sprint(l.pts) != fmt.Sprint(want) {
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
	kept, more, _, err := cutOf(t, body, 4)
	if err != nil || more != 6 || len(kept) != 4 {
		t.Fatalf("%v %d %d", err, more, len(kept))
	}
	for i, s := range kept {
		if s.Metric["pod"] != fmt.Sprintf("p%d", i) || s.Points[0].V != float64(i) {
			t.Fatalf("series %d is %v %v", i, s.Metric, s.Points)
		}
	}
	kept, more, _, _ = cutOf(t, body, 0)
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
		kept, more, _, err := cutOf(t, body, 200)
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

// The samples the kept series hold are bounded: 200 series of 2 500 are read, one more sample is not; what is dropped
// does not count, and a series that replaces a kept one counts for the difference.
func TestDecodeSeriesCutBoundsTheSamplesItHolds(t *testing.T) {
	series := func(pod string, samples int) string {
		var sb strings.Builder
		sb.WriteString(`{"metric":{"pod":"` + pod + `"},"values":[`)
		for i := 0; i < samples; i++ {
			if i > 0 {
				sb.WriteByte(',')
			}
			sb.WriteString(`[` + strconv.Itoa(1764140000+i) + `,"1"]`)
		}
		sb.WriteString(`]}`)
		return sb.String()
	}
	body := func(parts ...string) string {
		return `{"status":"success","data":{"resultType":"matrix","result":[` + strings.Join(parts, ",") + `]}}`
	}
	var full []string
	for i := 0; i < 200; i++ {
		full = append(full, series(fmt.Sprintf("p%03d", i), 1250))
	}
	if kept, _, _, err := cutOf(t, body(full...), 200); err != nil || len(kept) != 200 {
		t.Fatalf("200×1250: %v, %d kept", err, len(kept))
	}
	full[199] = series("p199", 1251)
	if _, _, _, err := cutOf(t, body(full...), 200); !errors.Is(err, ErrAnswerTooManySamples) || !strings.Contains(err.Error(), "250,000 samples") {
		t.Fatalf("200×1250+1: %v", err)
	}
	// 200 series of 1 000 and then 7 000 later by their labels with 241: dropped, not counted
	var many []string
	for i := 0; i < 200; i++ {
		many = append(many, series(fmt.Sprintf("a%03d", i), 1000))
	}
	for i := 0; i < 300; i++ {
		many = append(many, series(fmt.Sprintf("z%03d", i), 1250))
	}
	kept, more, _, err := cutOf(t, body(many...), 200)
	if err != nil || len(kept) != 200 || more != 300 {
		t.Fatalf("dropped series counted: %v, %d kept, more %d", err, len(kept), more)
	}
	// instant range vectors and every kept series count, all the same: no cut at all keeps every series
	if _, _, _, err := cutOf(t, body(series("a", 130000), series("b", 130000)), 0); !errors.Is(err, ErrAnswerTooManySamples) {
		t.Fatalf("no limit: %v", err)
	}
}

// One series that holds more samples than the budget ends the read as soon as the budget is passed, and one whose text
// goes on past maxRowBytes before it ends is refused before it is read whole: the decoder holds a series whole, so
// neither may take the memory of the series.
func TestDecodeSeriesCutRefusesAHugeSeriesBeforeHoldingIt(t *testing.T) {
	// 1 series of maxHeldSamples+1 samples: refused by the budget
	var sb strings.Builder
	sb.WriteString(`{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"pod":"a"},"values":[`)
	for i := 0; i <= maxHeldSamples; i++ {
		if i > 0 {
			sb.WriteByte(',')
		}
		sb.WriteString(`[1764140000,"1"]`)
	}
	sb.WriteString(`]}]}}`)
	if _, _, _, err := cutOf(t, sb.String(), 200); !errors.Is(err, ErrAnswerTooManySamples) {
		t.Fatalf("budget+1 samples in one series: %v", err)
	}
	// a series of more than maxRowBytes: refused from the bytes, before its end is read
	head := `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"pod":"a"},"values":[`
	reader := io.MultiReader(strings.NewReader(head), &endlessSamples{left: maxRowBytes + 4<<20})
	if _, _, _, err := decodeSeriesCut(reader, 200); !errors.Is(err, ErrAnswerTooManySamples) {
		t.Fatalf("series past the row bytes: %v", err)
	}
}

// A series list that passes the budget stops being read at the first sample past it: it does not hold the rest of a
// list of millions of samples before the budget refuses it.
func TestSampleListStopsAtTheFirstSamplePastTheBudget(t *testing.T) {
	var sb strings.Builder
	sb.WriteByte('[')
	for i := 0; i < maxHeldSamples+50000; i++ {
		if i > 0 {
			sb.WriteByte(',')
		}
		sb.WriteString(`[1764140000,"1"]`)
	}
	sb.WriteByte(']')
	var l sampleList
	err := l.UnmarshalJSON([]byte(sb.String()))
	if !errors.Is(err, ErrAnswerTooManySamples) {
		t.Fatalf("list past the budget: %v", err)
	}
	if len(l.pts) != maxHeldSamples+1 {
		t.Fatalf("held %d samples, want the budget and one more (%d)", len(l.pts), maxHeldSamples+1)
	}
}

// endlessSamples is the samples of one series, left bytes of them and no end to the list.
type endlessSamples struct{ left int }

func (e *endlessSamples) Read(p []byte) (int, error) {
	if e.left <= 0 {
		return 0, io.EOF
	}
	const one = `[1764140000,"1"],`
	n := 0
	for n+len(one) <= len(p) && e.left > 0 {
		n += copy(p[n:], one)
		e.left -= len(one)
	}
	return n, nil
}

// What a failed read through the API server proxy is, is the same for a read that is streamed: the API server's own
// Status from the Service's answer, a refusal from an error, a redirect not followed. A good answer is the series the
// whole reading makes of it.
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
		old, errOld := s.PrometheusQuery(ctx, "up")
		cut, errCut := s.PrometheusInstantCut(ctx, "up", 200)
		now := time.Now()
		_, errRange := s.PrometheusQueryRangeCut(ctx, "up", now.Add(-time.Hour), now, 15, 200)
		if (errOld == nil) != (errCut == nil) || (errOld == nil) != (errRange == nil) {
			t.Errorf("%s: read whole: %v, streamed: %v, range: %v", name, errOld, errCut, errRange)
			continue
		}
		if errOld != nil && (errOld.Error() != errCut.Error() || errOld.Error() != errRange.Error()) {
			t.Errorf("%s:\n whole   %v\n streamed %v\n range    %v", name, errOld, errCut, errRange)
		}
		if errOld != nil && errors.Is(errOld, ErrPrometheusUpstream) != errors.Is(errCut, ErrPrometheusUpstream) {
			t.Errorf("%s: upstream %v, streamed %v", name, errors.Is(errOld, ErrPrometheusUpstream), errors.Is(errCut, ErrPrometheusUpstream))
		}
		if errOld == nil && (!reflect.DeepEqual(old, cut.Series) || cut.More != 0) {
			t.Errorf("%s: whole %+v, streamed %+v", name, old, cut)
		}
	}
	// each result type, as the instant read has always made it
	for _, name := range []string{"vector", "empty vector", "matrix", "scalar", "scalar NaN", "string", "no result", "warnings"} {
		s, _ := proxyAPIServer(t, map[string]answer{promProxy + "/api/v1/query": {code: http.StatusOK, contentType: "application/json", body: answerBodies[name]}})
		old, errOld := s.PrometheusQuery(ctx, "up")
		cut, errCut := s.PrometheusInstantCut(ctx, "up", 200)
		if errOld != nil || errCut != nil {
			t.Errorf("%s: %v %v", name, errOld, errCut)
			continue
		}
		if len(old) != len(cut.Series) {
			t.Errorf("%s: %d series whole, %d streamed", name, len(old), len(cut.Series))
			continue
		}
		for i := range old {
			if fmt.Sprint(old[i].Metric, old[i].Points) != fmt.Sprint(cut.Series[i].Metric, cut.Series[i].Points) ||
				(old[i].Text == nil) != (cut.Series[i].Text == nil) ||
				(math.IsNaN(old[i].Value) != math.IsNaN(cut.Series[i].Value)) || (!math.IsNaN(old[i].Value) && old[i].Value != cut.Series[i].Value) {
				t.Errorf("%s series %d: whole %+v, streamed %+v", name, i, old[i], cut.Series[i])
			}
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
		return &promCutAnswer{series: []PrometheusQueryResult{{Metric: map[string]interface{}{"pod": "a"}, Points: make([]PrometheusRangePoint, 241)}}, more: 5}, nil
	}
	ctx := context.Background()
	a, err := c.do(ctx, "k", fetch)
	if err != nil || a.more != 5 || a.bytes < 241*16 {
		t.Fatalf("%v %+v", err, a)
	}
	if _, err = c.do(ctx, "k", fetch); err != nil || reads != 1 {
		t.Fatalf("second read: %v, reads %d", err, reads)
	}
	now = now.Add(2 * time.Minute)
	if _, err = c.do(ctx, "k", fetch); err != nil || reads != 2 {
		t.Fatalf("after the TTL: %v, reads %d", err, reads)
	}
	c.maxBytes = 100
	_, _ = c.do(ctx, "big", fetch)
	if _, ok := c.get("big"); ok {
		t.Fatal("an answer past the bytes bound was kept")
	}
	var none *promCutCache
	if _, err = none.do(ctx, "k", fetch); err != nil || reads != 4 {
		t.Fatalf("a nil cache only reads: %v, reads %d", err, reads)
	}
}

func jsonUnmarshalForTest(s string, v interface{}) error { return json.Unmarshal([]byte(s), v) }
