package k8s

import (
	"bytes"
	"encoding/json"
	"math"
	"strconv"
)

// This file reads the native histograms of one result row as typed values and stops at the sample budget. A histogram
// read with encoding/json into interface{} makes a slice and four values for every bucket before the budget is looked
// at (one series of 7 000 samples of 160 buckets took 359 MB of heap, three at once 935 MB); here the buckets are read
// one at a time into PrometheusHistogramBucket and the read ends with ErrTooManySamples when the row's samples, a
// histogram counted as 1 plus its buckets (heldSamples), pass maxHeldSamples.

func isJSONNull(b []byte) bool {
	b = bytes.TrimSpace(b)
	return len(b) == 0 || bytes.Equal(b, []byte("null"))
}

// streamHistogramSample reads [time, {"count", "sum", "buckets"}] as histogramSample does, ok false for anything else.
// used is the samples the row has held so far; it is raised by 1 and by each bucket, and the read stops past the budget.
func streamHistogramSample(b []byte, used *int) (s PrometheusHistogramSample, ok bool, err error) {
	var pair []json.RawMessage
	if json.Unmarshal(b, &pair) != nil || len(pair) < 2 {
		return s, false, nil
	}
	if *used++; *used > maxHeldSamples {
		return s, false, ErrTooManySamples
	}
	var t float64
	_ = json.Unmarshal(pair[0], &t)
	if body := bytes.TrimSpace(pair[1]); len(body) == 0 || body[0] != '{' {
		return s, false, nil
	}
	var body struct {
		Count   interface{}     `json:"count"`
		Sum     interface{}     `json:"sum"`
		Buckets json.RawMessage `json:"buckets"`
	}
	if json.Unmarshal(pair[1], &body) != nil {
		return s, false, nil
	}
	s = PrometheusHistogramSample{T: t, Count: promNumber(body.Count), Sum: promNumber(body.Sum), Buckets: []PrometheusHistogramBucket{}}
	if raw := bytes.TrimSpace(body.Buckets); len(raw) > 0 && raw[0] == '[' {
		for i := 1; ; {
			i = skipSpace(raw, i)
			if i >= len(raw) || raw[i] == ']' {
				break
			}
			if raw[i] == ',' {
				i++
				continue
			}
			end := valueEnd(raw, i)
			elem := raw[i:end]
			i = end
			bucket, ok := fastBucket(elem)
			if !ok {
				var row []interface{}
				if json.Unmarshal(elem, &row) != nil || len(row) < 4 {
					continue
				}
				rule, _ := row[0].(float64)
				bucket = PrometheusHistogramBucket{Rule: int(rule), Lower: promNumber(row[1]), Upper: promNumber(row[2]), Count: promNumber(row[3])}
			}
			if *used++; *used > maxHeldSamples {
				return PrometheusHistogramSample{}, false, ErrTooManySamples
			}
			s.Buckets = append(s.Buckets, bucket)
		}
	}
	return s, true, nil
}

// valueEnd is where the JSON value that starts at b[i] ends (b is valid JSON, so no value is cut).
func valueEnd(b []byte, i int) int {
	depth := 0
	for j := i; j < len(b); j++ {
		switch b[j] {
		case '"':
			for j++; j < len(b) && b[j] != '"'; j++ {
				if b[j] == '\\' {
					j++
				}
			}
			if depth == 0 {
				return j + 1
			}
		case '[', '{':
			depth++
		case ']', '}':
			depth--
			if depth <= 0 {
				if depth < 0 {
					return j
				}
				return j + 1
			}
		case ',', ' ', '\n', '\t', '\r':
			if depth == 0 {
				return j
			}
		}
	}
	return len(b)
}

func quotedNumber(s string) float64 {
	if f, err := strconv.ParseFloat(s, 64); err == nil {
		return f
	}
	return math.NaN()
}

// fastBucket reads [rule, "lower", "upper", "count"] without an allocation per value; ok false for any other shape.
func fastBucket(b []byte) (PrometheusHistogramBucket, bool) {
	var out PrometheusHistogramBucket
	i := skipSpace(b, 0)
	if i >= len(b) || b[i] != '[' {
		return out, false
	}
	i = skipSpace(b, i+1)
	start := i
	for i < len(b) && b[i] >= '0' && b[i] <= '9' {
		i++
	}
	if i == start {
		return out, false
	}
	rule, _ := strconv.Atoi(string(b[start:i]))
	out.Rule = rule
	var vals [3]float64
	for k := range vals {
		i = skipSpace(b, i)
		if i >= len(b) || b[i] != ',' {
			return out, false
		}
		i = skipSpace(b, i+1)
		if i >= len(b) || b[i] != '"' {
			return out, false
		}
		i++
		start = i
		for i < len(b) && b[i] != '"' && b[i] != '\\' {
			i++
		}
		if i >= len(b) || b[i] != '"' {
			return out, false
		}
		vals[k] = quotedNumber(string(b[start:i]))
		i++
	}
	i = skipSpace(b, i)
	if i >= len(b) || b[i] != ']' || skipSpace(b, i+1) != len(b) {
		return out, false
	}
	out.Lower, out.Upper, out.Count = vals[0], vals[1], vals[2]
	return out, true
}

// streamHistograms reads the "histograms" list of a matrix row as rangeHistograms reads it: nil for no list or an empty
// one, else the samples that read (a list none of whose samples reads is empty and not nil).
func streamHistograms(raw json.RawMessage, used *int) ([]PrometheusHistogramSample, error) {
	if isJSONNull(raw) {
		return nil, nil
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	if tok, err := dec.Token(); err != nil || tok != json.Delim('[') {
		return nil, nil
	}
	var out []PrometheusHistogramSample
	for dec.More() {
		var one json.RawMessage
		if err := dec.Decode(&one); err != nil {
			continue
		}
		if out == nil {
			out = []PrometheusHistogramSample{}
		}
		s, ok, err := streamHistogramSample(one, used)
		if err != nil {
			return nil, err
		}
		if ok {
			out = append(out, s)
		}
	}
	return out, nil
}
