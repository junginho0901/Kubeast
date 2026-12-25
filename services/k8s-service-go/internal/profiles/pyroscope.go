package profiles

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"time"
)

const querierService = "/querier.v1.QuerierService/"

// pyroscope reads Pyroscope's HTTP API.
type pyroscope struct{ rd reader }

// do is send with Pyroscope's meaning of the status: 200 is the answer, 404 a method it does not serve.
func (p pyroscope) do(ctx context.Context, req *http.Request) ([]byte, error) {
	a, err := p.rd.send(ctx, req)
	if err != nil {
		return nil, err
	}
	switch {
	case a.status == http.StatusOK:
		// refused whole, before any of it is decoded
		if overMarks(a.body, maxMarks) {
			return nil, errManyValues
		}
		return a.body, nil
	case a.status == http.StatusNotFound:
		return nil, ErrNotServed
	}
	return nil, &StoreError{Status: a.status, Body: message(a.body)}
}

// call posts a JSON body to one of the querier's methods.
func (p pyroscope) call(ctx context.Context, method string, in interface{}) ([]byte, error) {
	b, _ := json.Marshal(in)
	req, err := http.NewRequest(http.MethodPost, p.rd.url+querierService+method, bytes.NewReader(b))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Connect-Protocol-Version", "1")
	return p.do(ctx, req)
}

func ms(t time.Time) string { return strconv.FormatInt(t.UnixMilli(), 10) }

func (p pyroscope) types(ctx context.Context, start, end time.Time) ([]ProfileType, error) {
	// the type list is the store's, not a series' (Pyroscope's ProfileTypes takes no matcher); it names no label value
	body, err := p.call(ctx, "ProfileTypes", map[string]string{"start": ms(start), "end": ms(end)})
	if err != nil {
		return nil, err
	}
	var out struct {
		ProfileTypes []struct {
			ID         string `json:"ID"`
			Name       string `json:"name"`
			SampleType string `json:"sampleType"`
			SampleUnit string `json:"sampleUnit"`
		} `json:"profileTypes"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, fmt.Errorf("profile store: unreadable answer: %w", err)
	}
	res := make([]ProfileType, 0, len(out.ProfileTypes))
	for _, t := range out.ProfileTypes {
		// no read takes a longer ID, and each of the others is written into the list too
		if max(len(t.ID), len(t.Name), len(t.SampleType), len(t.SampleUnit)) > maxTypeID {
			continue
		}
		res = append(res, ProfileType{ID: t.ID, Name: t.Name, SampleType: t.SampleType, SampleUnit: t.SampleUnit})
	}
	return res, nil
}

func (p pyroscope) names(ctx context.Context, method string, in map[string]interface{}) ([]string, error) {
	body, err := p.call(ctx, method, in)
	if err != nil {
		return nil, err
	}
	var out struct {
		Names []string `json:"names"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, fmt.Errorf("profile store: unreadable answer: %w", err)
	}
	return out.Names, nil
}

func namesAsk(matchers []string, start, end time.Time) map[string]interface{} {
	return map[string]interface{}{"start": ms(start), "end": ms(end), "matchers": []string{selectorText(matchers)}}
}

// Pyroscope's label lists take no profile type.
func (p pyroscope) labelNames(ctx context.Context, matchers []string, _ string, start, end time.Time) ([]string, error) {
	return p.names(ctx, "LabelNames", namesAsk(matchers, start, end))
}

func (p pyroscope) labelValues(ctx context.Context, matchers []string, _, label string, start, end time.Time) ([]string, error) {
	in := namesAsk(matchers, start, end)
	in["name"] = label
	return p.names(ctx, "LabelValues", in)
}

func (p pyroscope) ready(ctx context.Context) error {
	req, err := http.NewRequest(http.MethodGet, p.rd.url+"/ready", nil)
	if err != nil {
		return err
	}
	_, err = p.do(ctx, req)
	return err
}

// flame reads /pyroscope/render, which does not say whether it cut the graph.
func (p pyroscope) flame(ctx context.Context, matchers []string, typeID string, start, end time.Time, maxNodes int, _ bool) (flamebearer, bool, error) {
	params := url.Values{"query": {typeID + selectorText(matchers)}, "from": {strconv.FormatInt(start.Unix(), 10)}, "until": {strconv.FormatInt(end.Unix(), 10)}, "format": {"json"}, "maxNodes": {strconv.Itoa(maxNodes)}}
	req, err := http.NewRequest(http.MethodGet, p.rd.url+"/pyroscope/render?"+params.Encode(), nil)
	if err != nil {
		return flamebearer{}, false, unsent{err}
	}
	body, err := p.do(ctx, req)
	if err != nil {
		return flamebearer{}, false, err
	}
	fb, err := parseRender(body)
	return fb, false, err
}

// split asks SelectSeries with a step of a hundredth of the range (at least 15 s) and a `limit` of MaxSeriesValues+1
// (its top N series by total value; Pyroscope 1.9 and later). The point at the range's start, which holds the step
// before it, and the points outside the range are not counted. A store that does not serve it (404) gives noTotals.
// The answer holds about a hundred points per series, so the limit keeps it from growing with the number of values.
// An answer of exactly MaxSeriesValues+1 series was cut by the limit: the share's whole is then read once more, grouped
// by nothing and with no limit. That second read failing is the answer's error, since shares of the shown values alone
// would read as shares of the whole.
func (p pyroscope) split(ctx context.Context, matchers []string, typeID, by string, start, end time.Time) (splitSums, error) {
	// about a hundred points over the range, at least 15 s apart (the default scrape interval of Alloy's pyroscope.scrape
	// and the default Minimal step of Grafana's Pyroscope data source). Each point holds the step that ends at it, so
	// parseSeries leaves out the point at the start, the step before the range, and a range that is not a whole number
	// of steps leaves out less than one step at its end
	step := math.Ceil(end.Sub(start).Seconds() / 100)
	if step < seriesMinStep {
		step = seriesMinStep
	}
	ask := map[string]interface{}{
		"profileTypeID": typeID, "labelSelector": selectorText(matchers), "start": ms(start), "end": ms(end), "groupBy": []string{by}, "step": step,
		"limit": MaxSeriesValues + 1,
	}
	body, err := p.call(ctx, "SelectSeries", ask)
	if err != nil {
		if errors.Is(err, ErrNotServed) {
			return splitSums{noTotals: true}, nil
		}
		return splitSums{}, err
	}
	sums, given, err := parseSeries(body, by, start.UnixMilli(), end.UnixMilli())
	if err != nil {
		return splitSums{}, err
	}
	whole := 0.0
	for _, v := range sums {
		whole += v
	}
	cut := given == MaxSeriesValues+1
	if cut {
		// the limit kept the largest values only, so the whole they are a share of is read as one series of everything
		delete(ask, "limit")
		ask["groupBy"] = []string{}
		all, err := p.call(ctx, "SelectSeries", ask)
		if err != nil {
			return splitSums{}, err
		}
		sumsAll, _, err := parseSeries(all, by, start.UnixMilli(), end.UnixMilli())
		if err != nil {
			return splitSums{}, err
		}
		shown := whole
		whole = 0
		for _, v := range sumsAll {
			whole += v
		}
		// the whole cannot be less than the values it holds: an empty or smaller answer would read as 0 % for every value.
		// Sums added in another order differ in their last bits, so a whole short of them by rounding alone is them.
		if whole < shown*(1-1e-9) {
			return splitSums{}, fmt.Errorf("%w: the whole profile is less than the values listed", ErrSeriesShape)
		}
		if whole < shown {
			whole = shown
		}
	}
	return splitSums{values: sums, whole: whole, more: cut}, nil
}
