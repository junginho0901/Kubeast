package logsearch

import (
	"errors"
	"strings"
	"testing"
)

// An instant metric answer as Loki writes it: a vector's samples are a point each at the time Loki read, a sample JSON
// cannot hold has none, a scalar is one series of no labels, and log lines are not a metric answer.
func TestAnInstantAnswerIsReadAsAVector(t *testing.T) {
	res, err := readVector([]byte(`{"status":"success","data":{"resultType":"vector","result":[
		{"metric":{"app":"web"},"value":[1764140000.5,"2.5"]},
		{"metric":{"app":"api"},"value":[1764140000.5,"NaN"]},
		{"metric":{},"value":[1764140000.5,"+Inf"]}]}}`), "q")
	if err != nil || res.ResultType != "vector" || res.SeriesTotal != 3 || len(res.Series) != 3 || res.Truncated {
		t.Fatalf("%+v %v", res, err)
	}
	if p := res.Series[0].Points; len(p) != 1 || p[0].T != 1764140000.5 || p[0].V != 2.5 || res.Series[0].Metric["app"] != "web" {
		t.Fatalf("first %+v", res.Series[0])
	}
	if len(res.Series[1].Points) != 0 || len(res.Series[2].Points) != 0 || res.Series[2].Metric == nil {
		t.Fatalf("a sample JSON cannot hold: %+v", res.Series[1:])
	}
	res, err = readVector([]byte(`{"data":{"resultType":"scalar","result":[1764140000,"7"]}}`), "q")
	if err != nil || len(res.Series) != 1 || len(res.Series[0].Points) != 1 || res.Series[0].Points[0].V != 7 || len(res.Series[0].Metric) != 0 {
		t.Fatalf("scalar %+v %v", res, err)
	}
	_, err = readVector([]byte(`{"data":{"resultType":"streams","result":[]}}`), "q")
	if !errors.Is(err, ErrNotMetricQuery) || !strings.Contains(err.Error(), `"streams"`) {
		t.Fatalf("streams: %v", err)
	}
	if _, err = readVector([]byte(`not json`), "q"); err == nil {
		t.Fatal("an answer that is not JSON read")
	}
}

// Past MaxSeries series an instant answer keeps the first ones and counts them all.
func TestAnInstantAnswerKeepsMaxSeries(t *testing.T) {
	var b strings.Builder
	b.WriteString(`{"data":{"resultType":"vector","result":[`)
	for i := 0; i < MaxSeries+5; i++ {
		if i > 0 {
			b.WriteString(",")
		}
		b.WriteString(`{"metric":{"i":"x"},"value":[1,"1"]}`)
	}
	b.WriteString(`]}}`)
	res, err := readVector([]byte(b.String()), "q")
	if err != nil || len(res.Series) != MaxSeries || res.SeriesTotal != MaxSeries+5 || !res.Truncated {
		t.Fatalf("%d of %d, truncated %v, %v", len(res.Series), res.SeriesTotal, res.Truncated, err)
	}
}
