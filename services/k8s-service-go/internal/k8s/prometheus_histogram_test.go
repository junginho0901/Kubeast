package k8s

import (
	"context"
	"math"
	"testing"
	"time"
)

// The bodies follow the Prometheus HTTP API page (querying/api, "Native histograms"): a sample is
// [time, {"count", "sum", "buckets": [[boundary rule, "lower", "upper", "count"], …]}].
const (
	histInstantBody = `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"job":"api"},"histogram":[1435781451.781,{"count":"10","sum":"35.5","buckets":[[1,"-1.5","-1","2"],[3,"-0.001","0.001","1"],[0,"1","1.5","4"],[0,"1.5","+Inf","3"]]}]}]}}`
	histRangeBody   = `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"job":"api"},"histograms":[[1435781430,{"count":"3","sum":"4","buckets":[[0,"1","2","3"]]}],[1435781445,{"count":"5","sum":"7","buckets":[[0,"1","2","5"]]}]]},{"metric":{"job":"web"},"values":[[1435781430,"1"],[1435781445,"2"]]}]}}`
)

func TestPrometheusQueryReadsAHistogram(t *testing.T) {
	got, err := answerStore(t, histInstantBody).PrometheusQuery(context.Background(), "rate(h[5m])")
	if err != nil || len(got) != 1 || got[0].Histogram == nil {
		t.Fatalf("%+v %v, want one series holding a histogram", got, err)
	}
	h := got[0].Histogram
	if h.T != 1435781451.781 || h.Count != 10 || h.Sum != 35.5 || len(h.Buckets) != 4 {
		t.Fatalf("histogram = %+v", h)
	}
	if b := h.Buckets[0]; b.Rule != 1 || b.Lower != -1.5 || b.Upper != -1 || b.Count != 2 {
		t.Errorf("bucket 0 = %+v", b)
	}
	if b := h.Buckets[3]; b.Rule != 0 || b.Lower != 1.5 || !math.IsInf(b.Upper, 1) || b.Count != 3 {
		t.Errorf("bucket 3 = %+v, want an open upper end", b)
	}
}

func TestPrometheusQueryAtMilliReadsAHistogram(t *testing.T) {
	got, err := answerStore(t, histInstantBody).PrometheusQueryAtMilli(context.Background(), "h", time.Unix(1435781451, 0))
	if err != nil || len(got) != 1 || got[0].Histogram == nil || got[0].Histogram.Count != 10 {
		t.Fatalf("%+v %v, want one series holding a histogram", got, err)
	}
}

func TestPrometheusQueryRangeReadsHistograms(t *testing.T) {
	got, err := answerStore(t, histRangeBody).PrometheusQueryRange(context.Background(), "h", time.Unix(1435781430, 0), time.Unix(1435781445, 0), 15)
	if err != nil || len(got) != 2 {
		t.Fatalf("%+v %v, want two series", got, err)
	}
	if len(got[0].Histograms) != 2 || got[0].Histograms[1].T != 1435781445 || got[0].Histograms[1].Buckets[0].Count != 5 || len(got[0].Points) != 0 {
		t.Errorf("histogram series = %+v", got[0])
	}
	if len(got[1].Points) != 2 || got[1].Points[1].V != 2 || len(got[1].Histograms) != 0 {
		t.Errorf("float series = %+v, want its points and no histograms", got[1])
	}
}

// A float answer carries no histogram, and a histogram without buckets is a sample with none.
func TestPrometheusHistogramLeavesFloatAnswersAlone(t *testing.T) {
	got, err := answerStore(t, `{"status":"success","data":{"resultType":"vector","result":[{"metric":{},"value":[1,"0.5"]}]}}`).PrometheusQuery(context.Background(), "up")
	if err != nil || len(got) != 1 || got[0].Value != 0.5 || got[0].Histogram != nil || got[0].Histograms != nil {
		t.Fatalf("%+v %v", got, err)
	}
	got, err = answerStore(t, `{"status":"success","data":{"resultType":"vector","result":[{"metric":{},"histogram":[1,{"count":"0","sum":"0"}]}]}}`).PrometheusQuery(context.Background(), "h")
	if err != nil || len(got) != 1 || got[0].Histogram == nil || len(got[0].Histogram.Buckets) != 0 {
		t.Fatalf("%+v %v", got, err)
	}
}
