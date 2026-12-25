package profiles

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"
)

// MaxSeriesValues is the most values one split answers; More says there are others (their count, or 1 when the store cut its answer).
const MaxSeriesValues = 50

// ErrSeriesShape is an answer of the store's SelectSeries that is not the shape this code was written for. The shape
// was not confirmed against a running Pyroscope, so a different one is named to the person instead of read as "no data".
var ErrSeriesShape = fmt.Errorf("profile store: the split answer is not in the expected shape")

// SeriesItem is one value of the label the profile was split by.
type SeriesItem struct {
	Value string  `json:"value"`
	Total float64 `json:"total"`
	Pct   float64 `json:"pct"`
}

// SeriesResult is a profile split by one label: the values with the largest share first.
type SeriesResult struct {
	Type  string       `json:"type"`
	By    string       `json:"by"`
	Units string       `json:"units,omitempty"`
	Items []SeriesItem `json:"items"`
	// More is the exact number of values left out, or 1 (at least one) when the store cut its answer at the limit.
	More int `json:"more,omitempty"`
	// NoTotals is set when the store could not split the profile (it answered 404) and the values are its label values.
	NoTotals       bool   `json:"noTotals,omitempty"`
	EffectiveQuery string `json:"effectiveQuery"`
}

// unitOf is the unit of a profile type ID name:sample:unit:period:periodUnit.
func unitOf(typeID string) string {
	if p := strings.Split(typeID, ":"); len(p) >= 3 {
		return p[2]
	}
	return ""
}

// flexNumber reads a JSON number or a quoted number (proto3 JSON writes 64-bit values as strings).
type flexNumber float64

func (n *flexNumber) UnmarshalJSON(b []byte) error {
	s := strings.Trim(strings.TrimSpace(string(b)), `"`)
	if s == "" || s == "null" {
		*n = 0
		return nil
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
		return errors.New("not a number")
	}
	*n = flexNumber(f)
	return nil
}

// seriesMinStep is the shortest step, in seconds, asked of the store's SelectSeries.
const seriesMinStep = 15

// parseSeries reads SelectSeries' answer and sums each series' points per value of label by. An answer with no keys
// ({}) is no series (proto3 JSON leaves an empty list out); keys without "series", a series without the label or a
// point that is not a number are ErrSeriesShape. A series that has no such label (a label only some services carry)
// is summed under the value "" — the profiles the label does not name — not a shape the code does not know.
// A point that names its time (milliseconds) counts only when it is after startMs and not after endMs: Pyroscope
// places the points at the start and then a step apart, and sums into each the profiles of the step that ends at it,
// so the point at startMs holds the step before the range. A point with no time counts. A series with no counted
// point is left out: its value is not in the range, so it is not listed as a value of total 0.
// It also answers how many series the store gave, before any is left out for having no point in the range.
func parseSeries(body []byte, by string, startMs, endMs int64) (map[string]float64, int, error) {
	var top map[string]json.RawMessage
	if err := json.Unmarshal(body, &top); err != nil {
		return nil, 0, fmt.Errorf("%w: %v", ErrSeriesShape, err)
	}
	raw, ok := top["series"]
	if !ok {
		if len(top) > 0 {
			return nil, 0, fmt.Errorf("%w: no \"series\" in it", ErrSeriesShape)
		}
		return map[string]float64{}, 0, nil
	}
	var series []struct {
		Labels []struct {
			Name  string `json:"name"`
			Value string `json:"value"`
		} `json:"labels"`
		Points []struct {
			Timestamp *flexNumber `json:"timestamp"`
			Value     flexNumber  `json:"value"`
		} `json:"points"`
	}
	if err := json.Unmarshal(raw, &series); err != nil {
		return nil, 0, fmt.Errorf("%w: %v", ErrSeriesShape, err)
	}
	sums := map[string]float64{}
	for _, s := range series {
		value := ""
		for _, l := range s.Labels {
			if l.Name == by {
				value = l.Value
			}
		}
		sum := 0.0
		counted := false
		for _, p := range s.Points {
			if p.Timestamp != nil && (int64(*p.Timestamp) <= startMs || int64(*p.Timestamp) > endMs) {
				continue
			}
			sum += float64(p.Value)
			counted = true
		}
		if counted {
			sums[value] += sum
		}
	}
	return sums, len(series), nil
}

// Series splits the profile of the filter over a range by the label by and answers the values, the largest share
// first, at most MaxSeriesValues. A store that cannot split answers the values the label has among the filter's profiles,
// with no totals. A store that gave more series than that is counted exactly in More; one that cut its answer gives 1
// (at least one value more).
func (s *Store) Series(ctx context.Context, sc Scope, f Filter, by string, start, end time.Time) (SeriesResult, error) {
	res := SeriesResult{Type: f.Type, By: by, Units: unitOf(f.Type), Items: []SeriesItem{}}
	if !labelName.MatchString(by) {
		return res, fmt.Errorf("%w: label %q", ErrInvalidRequest, by)
	}
	if err := CheckType(f.Type); err != nil {
		return res, err
	}
	b, matchers, err := s.open(ctx, sc, f)
	if err != nil {
		return res, err
	}
	res.EffectiveQuery = f.Type + selectorText(matchers)
	sp, err := b.split(ctx, matchers, f.Type, by, start, end)
	if err != nil {
		return res, err
	}
	if sp.units != "" {
		res.Units = sp.units
	}
	if sp.noTotals {
		if sp.listed != nil {
			return valuesOnly(res, sp.listed), nil
		}
		return seriesValuesOnly(ctx, b, matchers, by, start, end, res)
	}
	for v, t := range sp.values {
		p := 0.0
		if sp.whole > 0 {
			p = float64(int64(t/sp.whole*10000+0.5)) / 100
		}
		res.Items = append(res.Items, SeriesItem{Value: v, Total: t, Pct: p})
	}
	sort.Slice(res.Items, func(i, j int) bool {
		if res.Items[i].Total != res.Items[j].Total {
			return res.Items[i].Total > res.Items[j].Total
		}
		return res.Items[i].Value < res.Items[j].Value
	})
	if len(res.Items) > MaxSeriesValues {
		res.More = len(res.Items) - MaxSeriesValues
		res.Items = res.Items[:MaxSeriesValues]
	}
	if sp.more && res.More == 0 {
		res.More = 1
	}
	return res, nil
}

func seriesValuesOnly(ctx context.Context, b backend, matchers []string, by string, start, end time.Time, res SeriesResult) (SeriesResult, error) {
	// a list the store cut holds far more than a series answer keeps, so More below already says there are more
	values, _, err := listLabels(ctx, b, matchers, res.Type, by, start, end)
	if err != nil {
		return res, err
	}
	return valuesOnly(res, values), nil
}

// valuesOnly is res with the values and no totals, at most MaxSeriesValues.
func valuesOnly(res SeriesResult, values []string) SeriesResult {
	res.NoTotals = true
	for _, v := range values {
		res.Items = append(res.Items, SeriesItem{Value: v})
	}
	if len(res.Items) > MaxSeriesValues {
		res.More = len(res.Items) - MaxSeriesValues
		res.Items = res.Items[:MaxSeriesValues]
	}
	return res
}
