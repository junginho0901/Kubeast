package profiles

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

const seriesType = "process_cpu:cpu:nanoseconds:cpu:nanoseconds"

func seriesRead(t *testing.T, answer string, status int) (SeriesResult, error, string) {
	t.Helper()
	var asked string
	s, _ := newTestStore(t, func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		asked = r.URL.Path + " " + string(b)
		if strings.HasSuffix(r.URL.Path, "/LabelValues") {
			_, _ = w.Write([]byte(`{"names":["b","a"]}`))
			return
		}
		w.WriteHeader(status)
		_, _ = w.Write([]byte(answer))
	})
	res, err := s.Series(context.Background(), Scope{Cluster: "c1", Namespace: "shop"}, Filter{Type: seriesType, Service: "api"}, "pod", time.Now().Add(-time.Hour), time.Now())
	return res, err, asked
}

func TestSeriesSortsByShareAndAsksOnceGroupedByTheLabel(t *testing.T) {
	res, err, asked := seriesRead(t, `{"series":[
	  {"labels":[{"name":"pod","value":"b"}],"points":[{"value":"10"},{"value":30}]},
	  {"labels":[{"name":"pod","value":"a"}],"points":[{"value":120}]},
	  {"labels":[{"name":"pod","value":"c"}],"points":[{"value":40}]}]}`, 200)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Items) != 3 || res.Items[0].Value != "a" || res.Items[0].Total != 120 || res.Items[0].Pct != 60 || res.Items[1].Value != "b" || res.Items[2].Value != "c" {
		t.Fatalf("%+v", res)
	}
	if !strings.Contains(asked, "SelectSeries") || !strings.Contains(asked, `"groupBy":["pod"]`) || !strings.Contains(asked, `service_name=\"api\"`) || res.Units != "nanoseconds" {
		t.Fatalf("asked %q units %q", asked, res.Units)
	}
}

// The step asked is a hundredth of the range. The store's point at the range's start holds the step before it and is
// not summed, nor is a point outside the range; the point at the range's end holds the range's last step and is.
func TestSeriesAsksForAStepShorterThanTheRangeAndCountsOnlyThePointsInIt(t *testing.T) {
	end := time.UnixMilli(1_800_000_000_000)
	start := end.Add(-time.Hour)
	var asked string
	s, _ := newTestStore(t, func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		asked = string(b)
		in := end.Add(-2 * time.Minute).UnixMilli()
		before := start.Add(-time.Minute).UnixMilli()
		after := end.Add(time.Minute).UnixMilli()
		_, _ = w.Write([]byte(fmt.Sprintf(`{"series":[{"labels":[{"name":"pod","value":"a"}],"points":[
		  {"timestamp":"%d","value":900},{"timestamp":"%d","value":40},{"timestamp":"%d","value":100},
		  {"timestamp":"%d","value":7},{"timestamp":"%d","value":800}]}]}`,
			before, start.UnixMilli(), in, end.UnixMilli(), after)))
	})
	res, err := s.Series(context.Background(), Scope{Cluster: "c1", Namespace: "shop"}, Filter{Type: seriesType, Service: "api"}, "pod", start, end)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(asked, `"step":36}`) {
		t.Fatalf("a step of a hundredth of the range (36 s) was not asked: %s", asked)
	}
	if len(res.Items) != 1 || res.Items[0].Total != 107 || res.Items[0].Pct != 100 {
		t.Fatalf("only the points after the start and up to the end count: %+v", res)
	}
}

// A value whose points are all outside the range is not in the range: it is no item, not an item of total 0.
func TestSeriesLeavesOutAValueWithNoPointInTheRange(t *testing.T) {
	end := time.UnixMilli(1_800_000_000_000)
	start := end.Add(-time.Hour)
	s, _ := newTestStore(t, func(w http.ResponseWriter, r *http.Request) {
		in := end.Add(-2 * time.Minute).UnixMilli()
		before := start.Add(-time.Minute).UnixMilli()
		_, _ = w.Write([]byte(fmt.Sprintf(`{"series":[
		  {"labels":[{"name":"pod","value":"a"}],"points":[{"timestamp":"%d","value":5}]},
		  {"labels":[{"name":"pod","value":"b"}],"points":[{"timestamp":"%d","value":7}]},
		  {"labels":[{"name":"pod","value":"c"}],"points":[{"timestamp":"%d","value":3}]}]}`, before, in, start.UnixMilli())))
	})
	res, err := s.Series(context.Background(), Scope{Cluster: "c1", Namespace: "shop"}, Filter{Type: seriesType, Service: "api"}, "pod", start, end)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Items) != 1 || res.Items[0].Value != "b" || res.Items[0].Total != 7 || res.Items[0].Pct != 100 {
		t.Fatalf("only b has a point in the range: %+v", res)
	}
}

func TestSeriesStepIsAtLeastFifteenSeconds(t *testing.T) {
	end := time.UnixMilli(1_800_000_000_000)
	var asked string
	s, _ := newTestStore(t, func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		asked = string(b)
		_, _ = w.Write([]byte(`{}`))
	})
	if _, err := s.Series(context.Background(), Scope{Cluster: "c1", Namespace: "shop"}, Filter{Type: seriesType, Service: "api"}, "pod", end.Add(-5*time.Minute), end); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(asked, `"step":15}`) {
		t.Fatalf("a 5 minute range asks a step of 15 s: %s", asked)
	}
}

func TestSeriesKeepsFiftyValues(t *testing.T) {
	var sb strings.Builder
	sb.WriteString(`{"series":[`)
	for i := 0; i < 60; i++ {
		if i > 0 {
			sb.WriteString(",")
		}
		sb.WriteString(`{"labels":[{"name":"pod","value":"p` + string(rune('A'+i/26)) + string(rune('a'+i%26)) + `"}],"points":[{"value":` + string(rune('1'+i%9)) + `}]}`)
	}
	sb.WriteString(`]}`)
	res, err, _ := seriesRead(t, sb.String(), 200)
	if err != nil || len(res.Items) != MaxSeriesValues || res.More != 10 {
		t.Fatalf("%d items more %d err %v", len(res.Items), res.More, err)
	}
	for i := 1; i < len(res.Items); i++ {
		if res.Items[i-1].Total < res.Items[i].Total {
			t.Fatal("not largest first")
		}
	}
}

// n series named p0..p<n-1>, each of one point of value 10
func seriesBody(n int) string {
	parts := make([]string, n)
	for i := range parts {
		parts[i] = fmt.Sprintf(`{"labels":[{"name":"pod","value":"p%d"}],"points":[{"value":10}]}`, i)
	}
	return `{"series":[` + strings.Join(parts, ",") + `]}`
}

// asksOf answers each SelectSeries with answer(its body) and gives every body it was asked.
func asksOf(t *testing.T, answer func(body string) string) (SeriesResult, error, []string) {
	t.Helper()
	var asked []string
	s, _ := newTestStore(t, func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		asked = append(asked, string(b))
		_, _ = w.Write([]byte(answer(string(b))))
	})
	res, err := s.Series(context.Background(), Scope{Cluster: "c1", Namespace: "shop"}, Filter{Type: seriesType, Service: "api"}, "pod", time.Now().Add(-time.Hour), time.Now())
	return res, err, asked
}

func TestSeriesAsksTheStoreForAtMostOneValueMoreThanItKeeps(t *testing.T) {
	_, err, asked := asksOf(t, func(string) string { return seriesBody(3) })
	if err != nil || len(asked) != 1 || !strings.Contains(asked[0], `"limit":51`) {
		t.Fatalf("%v %q", err, asked)
	}
}

// 51 series is what the limit gives when the store cut its answer: the shares are of the whole, read once more by itself.
func TestSeriesReadsTheWholeOnceMoreWhenTheStoreCutItsAnswerAtTheLimit(t *testing.T) {
	res, err, asked := asksOf(t, func(body string) string {
		if strings.Contains(body, `"limit":51`) {
			return seriesBody(51)
		}
		return `{"series":[{"labels":[],"points":[{"value":1000}]}]}`
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(asked) != 2 || !strings.Contains(asked[1], `"groupBy":[]`) || strings.Contains(asked[1], "limit") {
		t.Fatalf("the second read is of everything, with no limit: %q", asked)
	}
	if len(res.Items) != MaxSeriesValues || res.More != 1 || res.Items[0].Pct != 1 {
		t.Fatalf("%d items more %d first %+v", len(res.Items), res.More, res.Items[0])
	}
}

func TestSeriesFailsWhenTheReadOfTheWholeFails(t *testing.T) {
	_, err, asked := asksOf(t, func(body string) string {
		if strings.Contains(body, `"limit":51`) {
			return seriesBody(51)
		}
		return `{"result":[]}`
	})
	if !errors.Is(err, ErrSeriesShape) || len(asked) != 2 {
		t.Fatalf("%v %d", err, len(asked))
	}
}

// a whole that is empty or smaller than the values shown is no 0 % for each of them but an error
func TestSeriesFailsWhenTheWholeIsLessThanTheValuesListed(t *testing.T) {
	for name, whole := range map[string]string{"empty": `{}`, "smaller": `{"series":[{"labels":[],"points":[{"value":5}]}]}`} {
		_, err, asked := asksOf(t, func(body string) string {
			if strings.Contains(body, `"limit":51`) {
				return seriesBody(51)
			}
			return whole
		})
		if !errors.Is(err, ErrSeriesShape) || len(asked) != 2 {
			t.Fatalf("%s: %v %d", name, err, len(asked))
		}
	}
}

// a whole short of the values by rounding alone (sums added in another order) is the values, not an error
func TestSeriesTakesAWholeShortOfTheValuesByRoundingAsTheValues(t *testing.T) {
	res, err, _ := asksOf(t, func(body string) string {
		if strings.Contains(body, `"limit":51`) {
			return seriesBody(51)
		}
		return `{"series":[{"labels":[],"points":[{"value":509.9999999}]}]}`
	})
	if err != nil || len(res.Items) != MaxSeriesValues || res.Items[0].Pct != 1.96 {
		t.Fatalf("%v %+v", err, res.Items)
	}
}

// exactly 50 is the store's whole answer: one read, nothing left out
func TestSeriesWithExactlyFiftyValuesIsOneReadWithNothingMore(t *testing.T) {
	res, err, asked := asksOf(t, func(string) string { return seriesBody(MaxSeriesValues) })
	if err != nil || len(asked) != 1 || res.More != 0 || len(res.Items) != MaxSeriesValues || res.Items[0].Pct != 2 {
		t.Fatalf("%v %d reads more %d items %d", err, len(asked), res.More, len(res.Items))
	}
}

// more than 51 means the store ignored the limit: the exact count, one read.
func TestSeriesCountsExactlyWhenTheStoreIgnoredTheLimit(t *testing.T) {
	res, err, asked := asksOf(t, func(string) string { return seriesBody(60) })
	if err != nil || len(asked) != 1 || res.More != 10 || len(res.Items) != MaxSeriesValues {
		t.Fatalf("%v %d reads more %d", err, len(asked), res.More)
	}
}

func TestSeriesNamesAShapeItDoesNotKnow(t *testing.T) {
	for name, body := range map[string]string{
		"other key":      `{"result":[]}`,
		"text value":     `{"series":[{"labels":[{"name":"pod","value":"a"}],"points":[{"value":"many"}]}]}`,
		"series a map":   `{"series":{"a":1}}`,
		"not json":       `<html>`,
		"a list on top":  `[]`,
		"labels a map":   `{"series":[{"labels":{"pod":"a"},"points":[]}]}`,
		"points a value": `{"series":[{"labels":[{"name":"pod","value":"a"}],"points":5}]}`,
	} {
		_, err, _ := seriesRead(t, body, 200)
		if !errors.Is(err, ErrSeriesShape) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestSeriesEmptyAnswerIsNoValuesNotAnError(t *testing.T) {
	res, err, _ := seriesRead(t, `{}`, 200)
	if err != nil || len(res.Items) != 0 || res.Items == nil {
		t.Fatalf("%+v %v", res, err)
	}
}

func TestSeriesFallsBackToTheLabelValuesWhenTheStoreDoesNotServeIt(t *testing.T) {
	res, err, asked := seriesRead(t, `not found`, http.StatusNotFound)
	// the values are those of the filter's profiles, not of the whole namespace
	if !strings.Contains(asked, "LabelValues") || !strings.Contains(asked, `namespace=\"shop\"`) || !strings.Contains(asked, `service_name=\"api\"`) {
		t.Fatalf("asked %s", asked)
	}
	if err != nil || !res.NoTotals || len(res.Items) != 2 || res.Items[0].Value != "a" || res.Items[0].Total != 0 {
		t.Fatalf("%+v %v", res, err)
	}
	// any other refusal stays a refusal with its reason
	_, err, _ = seriesRead(t, `boom`, http.StatusInternalServerError)
	var se *StoreError
	if !errors.As(err, &se) || se.Status != 500 {
		t.Fatalf("%v", err)
	}
}

func TestSeriesRefusesALabelThatIsNoLabelName(t *testing.T) {
	s, _ := newTestStore(t, func(http.ResponseWriter, *http.Request) { t.Error("the store was asked") })
	for _, by := range []string{"", `a"}`, "a b", "1a", strings.Repeat("a", 101)} {
		if _, err := s.Series(context.Background(), Scope{Cluster: "c1"}, Filter{Type: seriesType}, by, time.Now().Add(-time.Hour), time.Now()); !errors.Is(err, ErrInvalidRequest) {
			t.Errorf("%q: %v", by, err)
		}
	}
}

// A label that only some profiles carry splits into its values and one more value, "", for those without it: the
// answer is not refused as a shape the code does not know.
func TestSeriesGathersTheSeriesWithoutTheLabelUnderOneEmptyValue(t *testing.T) {
	res, err, _ := seriesRead(t, `{"series":[
	  {"labels":[{"name":"pod","value":"a"}],"points":[{"value":30}]},
	  {"labels":[{"name":"service_name","value":"x"}],"points":[{"value":10}]},
	  {"labels":[],"points":[{"value":10}]}]}`, 200)
	if err != nil || len(res.Items) != 2 || res.Items[0].Value != "a" || res.Items[1].Value != "" || res.Items[1].Total != 20 || res.Items[1].Pct != 40 {
		t.Fatalf("%+v %v", res, err)
	}
}
