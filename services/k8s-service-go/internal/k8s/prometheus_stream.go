package k8s

import (
	"bytes"
	"container/heap"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sort"
	"strconv"
	"strings"
)

// This file reads a metrics store's query answer as it arrives and keeps only the first `keep` series in the order of
// their labels (seriesLabelsKey), counting the rest. What it holds is the kept series and the one it is reading, so the
// memory of a read does not grow with the number of series the store answers; the samples it holds are bounded too
// (maxHeldSamples). It uses encoding/json's Decoder only.

// errAnswerTooLarge is a store's answer that went on past the bytes a read may take (a guard of time, not of memory).
var errAnswerTooLarge = errors.New("the answer is larger than a read may take")

// ErrAnswerTooManySamples is an answer whose kept series hold more than maxHeldSamples samples: a 422 to the caller.
var ErrAnswerTooManySamples = errors.New("the answer holds more than 250,000 samples: take a longer step or a narrower query")

// maxAnswerBytes is how many bytes of one answer a read takes.
const maxAnswerBytes = 512 << 20

// maxRowBytes is how many bytes one series of an answer may take: the decoder holds a series whole before it reads its
// samples, so one series of millions of samples would otherwise take the memory the budget is there to keep. 250,000
// samples as a store writes them are about 12 MB.
const maxRowBytes = 32 << 20

// maxHeldSamples is how many samples the series a read keeps may hold together: the 200 series of 1 250 steps of a wide
// panel. The answer of a full budget with long labels is about 8.4 MB, a little over the 8 MiB (8,388,608 B) tool-server
// reads of an answer, so the AI's read of an answer that large (from about 200,000 to 250,000 samples) is "unreadable".
const maxHeldSamples = 250000

// answerReader reads r up to limit bytes and remembers the first error of r that was not its end, so a read that failed
// on the way can be told from an answer that is not JSON. While rowFrom is not negative it is where in the answer the
// series being read began: one that goes on past maxRowBytes ends the read with ErrAnswerTooManySamples.
type answerReader struct {
	r       io.Reader
	left    int64
	cause   error
	read    int64
	rowFrom int64
}

func (a *answerReader) Read(p []byte) (int, error) {
	if a.left <= 0 {
		a.cause = errAnswerTooLarge
		return 0, errAnswerTooLarge
	}
	if a.rowFrom >= 0 && a.read-a.rowFrom > maxRowBytes {
		a.cause = ErrAnswerTooManySamples
		return 0, ErrAnswerTooManySamples
	}
	if int64(len(p)) > a.left {
		p = p[:a.left]
	}
	n, err := a.r.Read(p)
	a.left -= int64(n)
	a.read += int64(n)
	if err != nil && err != io.EOF && a.cause == nil {
		a.cause = err
	}
	return n, err
}

// rawElem is one element of the "result" array as it lies in the decoder's buffer; it is read before the next Decode.
type rawElem []byte

func (e *rawElem) UnmarshalJSON(b []byte) error {
	*e = b
	return nil
}

// sampleList is the "values" of a matrix row: [[t, "v"], …]. The usual shape is read from the bytes with no
// allocation per sample; any other shape is read as rangePoints reads it.
type sampleList struct {
	set  bool
	over bool // fast stopped at more than maxHeldSamples samples
	pts  []PrometheusRangePoint
}

func (l *sampleList) UnmarshalJSON(b []byte) error {
	l.pts = l.pts[:0]
	l.over = false
	if bytes.Equal(bytes.TrimSpace(b), []byte("null")) {
		l.set = false
		return nil
	}
	l.set = true
	if l.fast(b) {
		if l.over {
			return ErrAnswerTooManySamples
		}
		return nil
	}
	var generic []interface{}
	if err := json.Unmarshal(b, &generic); err != nil {
		return err
	}
	l.pts = append(l.pts[:0], rangePoints(generic)...)
	return nil
}

func skipSpace(b []byte, i int) int {
	for i < len(b) && (b[i] == ' ' || b[i] == '\n' || b[i] == '\t' || b[i] == '\r') {
		i++
	}
	return i
}

// fast reads [[number, "number"], …]; false for anything else, with the list emptied.
func (l *sampleList) fast(b []byte) bool {
	fail := func() bool { l.pts = l.pts[:0]; return false }
	i := skipSpace(b, 0)
	if i >= len(b) || b[i] != '[' {
		return fail()
	}
	i++
	for {
		i = skipSpace(b, i)
		if i >= len(b) {
			return fail()
		}
		switch b[i] {
		case ']':
			return true
		case ',':
			i++
			continue
		case '[':
		default:
			return fail()
		}
		i = skipSpace(b, i+1)
		start := i
		for i < len(b) && strings.IndexByte("+-0123456789.eE", b[i]) >= 0 {
			i++
		}
		if i == start {
			return fail()
		}
		t, err := strconv.ParseFloat(string(b[start:i]), 64)
		if err != nil {
			return fail()
		}
		i = skipSpace(b, i)
		if i >= len(b) || b[i] != ',' {
			return fail()
		}
		i = skipSpace(b, i+1)
		if i >= len(b) || b[i] != '"' {
			return fail()
		}
		i++
		start = i
		for i < len(b) && b[i] != '"' && b[i] != '\\' {
			i++
		}
		if i >= len(b) || b[i] != '"' {
			return fail()
		}
		v, err := strconv.ParseFloat(string(b[start:i]), 64)
		if err != nil {
			return fail()
		}
		i = skipSpace(b, i+1)
		if i >= len(b) || b[i] != ']' {
			return fail()
		}
		i++
		l.pts = append(l.pts, PrometheusRangePoint{T: t, V: v})
		if len(l.pts) > maxHeldSamples {
			l.over = true
			return true
		}
	}
}

// streamRow is one element of "result" that is an object.
type streamRow struct {
	Metric map[string]interface{} `json:"metric"`
	Values sampleList             `json:"values"`
	Value  []interface{}          `json:"value"`
}

func (r *streamRow) reset() {
	r.Metric, r.Value = nil, nil
	r.Values.set, r.Values.pts = false, r.Values.pts[:0]
}

// series is the row as PrometheusQuery reads it, its points copied out of the reader's buffer.
func (r *streamRow) series() PrometheusQueryResult {
	s := PrometheusQueryResult{Metric: r.Metric}
	if r.Values.set {
		s.Points = make([]PrometheusRangePoint, len(r.Values.pts))
		copy(s.Points, r.Values.pts)
		return s
	}
	if len(r.Value) >= 2 {
		text, _ := r.Value[1].(string)
		s.Value = parsePromFloat(text)
	}
	return s
}

// parsePromFloat reads a sample value as extractPrometheusValue does.
func parsePromFloat(text string) float64 {
	if f, err := strconv.ParseFloat(text, 64); err == nil {
		return f
	}
	var f float64
	fmt.Sscanf(text, "%f", &f)
	return f
}

// seriesLabelsKey is a series' labels as one string in the order of their names.
func seriesLabelsKey(metric map[string]interface{}) string {
	names := make([]string, 0, len(metric))
	for name := range metric {
		names = append(names, name)
	}
	sort.Strings(names)
	var b strings.Builder
	for _, name := range names {
		b.WriteString(name)
		b.WriteByte('=')
		if s, ok := metric[name].(string); ok {
			b.WriteString(s)
		} else {
			fmt.Fprintf(&b, "%v", metric[name])
		}
		b.WriteByte(0)
	}
	return b.String()
}

// keptSeries is a series held while the answer is read: its labels' key and the place it came in.
type keptSeries struct {
	key   string
	idx   int
	value PrometheusQueryResult
}

// before says a comes before b in the answer: the order of the labels, the order they came in for equal labels.
func (a *keptSeries) before(b *keptSeries) bool {
	if a.key != b.key {
		return a.key < b.key
	}
	return a.idx < b.idx
}

// seriesHeap is a max-heap, the series that comes last on top.
type seriesHeap []keptSeries

func (h seriesHeap) Len() int            { return len(h) }
func (h seriesHeap) Less(i, j int) bool  { return h[j].before(&h[i]) }
func (h seriesHeap) Swap(i, j int)       { h[i], h[j] = h[j], h[i] }
func (h *seriesHeap) Push(x interface{}) { *h = append(*h, x.(keptSeries)) }
func (h *seriesHeap) Pop() interface{} {
	old := *h
	n := len(old)
	x := old[n-1]
	*h = old[:n-1]
	return x
}

// decodeSeriesCut reads a query API answer (vector, matrix, scalar or string) from r. Of its series it returns the
// first keep in the order of their labels (all of them in the order they came in when there are no more than keep,
// every one when keep < 1) and how many more there were; a series that is not kept is read and dropped without copying
// its samples. The kept series may hold maxHeldSamples samples together, past which the read ends with
// ErrAnswerTooManySamples. An answer that is not "success" is the same error readPromAnswer gives.
func decodeSeriesCut(r io.Reader, keep int) (kept []PrometheusQueryResult, more int, warnings []string, err error) {
	src := &answerReader{r: r, left: maxAnswerBytes, rowFrom: -1}
	fail := func(err error) error {
		if src.cause != nil {
			return src.cause
		}
		return fmt.Errorf("parse prometheus response: %w", err)
	}
	dec := json.NewDecoder(src)
	if err = expectDelim(dec, '{'); err != nil {
		return nil, 0, nil, fail(err)
	}
	var (
		status, resultType string
		scalar             []interface{}
		held               seriesHeap
		heldSamples        int
		total              int
		row                streamRow
	)
	// consider keeps the series made by build when it is among the first keep by labels; build runs only then.
	consider := func(metric map[string]interface{}, build func() PrometheusQueryResult) error {
		it := keptSeries{key: seriesLabelsKey(metric), idx: total}
		total++
		switch {
		case keep < 1 || len(held) < keep:
			it.value = build()
			heldSamples += len(it.value.Points)
			heap.Push(&held, it)
		case it.before(&held[0]):
			it.value = build()
			heldSamples += len(it.value.Points) - len(held[0].value.Points)
			held[0] = it
			heap.Fix(&held, 0)
		}
		if heldSamples > maxHeldSamples {
			return ErrAnswerTooManySamples
		}
		return nil
	}
	for dec.More() {
		key, kerr := stringToken(dec)
		if kerr != nil {
			return nil, 0, nil, fail(kerr)
		}
		switch key {
		case "status":
			if err = dec.Decode(&status); err != nil {
				return nil, 0, nil, fail(err)
			}
			if status != "success" {
				return nil, 0, nil, fmt.Errorf("prometheus query returned status: %s", status)
			}
		case "warnings":
			if err = dec.Decode(&warnings); err != nil {
				return nil, 0, nil, fail(err)
			}
		case "data":
			if err = expectDelim(dec, '{'); err != nil {
				return nil, 0, nil, fail(err)
			}
			for dec.More() {
				dkey, derr := stringToken(dec)
				if derr != nil {
					return nil, 0, nil, fail(derr)
				}
				switch dkey {
				case "resultType":
					err = dec.Decode(&resultType)
				case "result":
					err = readResult(dec, src, &row, &scalar, consider)
					if errors.Is(err, ErrAnswerTooManySamples) {
						return nil, 0, nil, err
					}
				default:
					var skip json.RawMessage
					err = dec.Decode(&skip)
				}
				if err != nil {
					return nil, 0, nil, fail(err)
				}
			}
			if _, err = dec.Token(); err != nil {
				return nil, 0, nil, fail(err)
			}
		default:
			var skip json.RawMessage
			if err = dec.Decode(&skip); err != nil {
				return nil, 0, nil, fail(err)
			}
		}
	}
	if _, err = dec.Token(); err != nil {
		return nil, 0, nil, fail(err)
	}
	if status != "success" {
		return nil, 0, nil, fmt.Errorf("prometheus query returned status: %s", status)
	}
	if len(scalar) > 0 {
		if (resultType != "scalar" && resultType != "string") || len(scalar) != 2 {
			return nil, 0, nil, fail(fmt.Errorf("a %s result of %d elements, not [time, value]", resultType, len(scalar)))
		}
		metric := map[string]interface{}{}
		text, _ := scalar[1].(string)
		_ = consider(metric, func() PrometheusQueryResult {
			s := PrometheusQueryResult{Metric: metric}
			if resultType == "string" {
				s.Text = &text
			} else {
				s.Value = parsePromFloat(text)
			}
			return s
		})
	}
	more = total - len(held)
	if more == 0 {
		sort.Slice(held, func(i, j int) bool { return held[i].idx < held[j].idx })
	} else {
		sort.Slice(held, func(i, j int) bool { return held[i].before(&held[j]) })
	}
	kept = make([]PrometheusQueryResult, len(held))
	for i := range held {
		kept[i] = held[i].value
	}
	return kept, more, warnings, nil
}

// readResult reads the "result" array: an object is a series (consider), anything else a part of a scalar or string
// answer.
func readResult(dec *json.Decoder, src *answerReader, row *streamRow, scalar *[]interface{}, consider func(map[string]interface{}, func() PrometheusQueryResult) error) error {
	tok, err := dec.Token()
	if err != nil {
		return err
	}
	if tok == nil {
		return nil
	}
	if d, ok := tok.(json.Delim); !ok || d != '[' {
		return fmt.Errorf("the result is not a list")
	}
	for dec.More() {
		var e rawElem
		src.rowFrom = src.read
		err := dec.Decode(&e)
		src.rowFrom = -1
		if err != nil {
			return err
		}
		if b := bytes.TrimSpace(e); len(b) > 0 && b[0] == '{' {
			row.reset()
			if err := json.Unmarshal(b, row); err != nil {
				return err
			}
			if err := consider(row.Metric, row.series); err != nil {
				return err
			}
			continue
		}
		var x interface{}
		if err := json.Unmarshal(e, &x); err != nil {
			return err
		}
		*scalar = append(*scalar, x)
	}
	_, err = dec.Token()
	return err
}

func expectDelim(dec *json.Decoder, want json.Delim) error {
	tok, err := dec.Token()
	if err != nil {
		return err
	}
	if d, ok := tok.(json.Delim); !ok || d != want {
		return fmt.Errorf("expected %q, got %v", rune(want), tok)
	}
	return nil
}

func stringToken(dec *json.Decoder) (string, error) {
	tok, err := dec.Token()
	if err != nil {
		return "", err
	}
	s, ok := tok.(string)
	if !ok {
		return "", fmt.Errorf("expected a key, got %v", tok)
	}
	return s, nil
}
