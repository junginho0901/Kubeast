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
// memory of a read does not grow with the number of series the store answers. It uses encoding/json's Decoder only, and
// it stands apart from the rest of the package so the console's range route can take it as it is.

// errAnswerTooLarge is a store's answer that went on past the bytes a read may take (a guard of time, not of memory).
var errAnswerTooLarge = errors.New("the answer is larger than a read may take")

// maxAnswerBytes is how many bytes of one answer a read takes.
const maxAnswerBytes = 512 << 20

// maxHeldSamples is how many samples (a native histogram's buckets counted as one each) the series a read keeps may hold
// together: 500 000, so the queries the 0.9.0 screens make are answered (Explore over 12 hours to 2 days, a new
// dashboard's 6 hours, a panel wider than about 1 234 px, 174 series and more); 200 series of the 11 001 steps a range
// may have are 2.2 million, which take 242 MB of heap.
const maxHeldSamples = 500000

// maxRowBytes is how many bytes one element of "result" may take of the decoder's buffer, which holds the element whole
// before its samples are read (a row of maxHeldSamples samples is about 12 to 16 MB).
const maxRowBytes = 32 << 20

// ErrTooManySamples is an answer whose kept series hold more than maxHeldSamples samples: the caller's request, which
// asks for more than a read holds (a shorter range, a longer step or a narrower query answers).
var ErrTooManySamples = errors.New("the answer holds more than 500,000 samples: take a longer step or a narrower query")

// heldSamples is what keeping s takes of maxHeldSamples.
func heldSamples(s *PrometheusInstantSeries) int {
	n := len(s.Points)
	for i := range s.Histograms {
		n += 1 + len(s.Histograms[i].Buckets)
	}
	if s.Histogram != nil {
		n += 1 + len(s.Histogram.Buckets)
	}
	return n
}

// answerReader reads r up to limit bytes and remembers the first error of r that was not its end, so a read that failed
// on the way can be told from an answer that is not JSON.
type answerReader struct {
	r     io.Reader
	left  int64
	cause error
	// read is what r gave so far, rowFrom where the element being read began (-1 between elements): an element that
	// takes more than maxRowBytes ends the read as an answer of too many samples.
	read    int64
	rowFrom int64
	// row is told the bytes of the element being read as they come in; its error ends the read
	row func(int64) error
}

func (a *answerReader) Read(p []byte) (int, error) {
	if a.left <= 0 {
		a.cause = errAnswerTooLarge
		return 0, errAnswerTooLarge
	}
	if int64(len(p)) > a.left {
		p = p[:a.left]
	}
	if a.rowFrom >= 0 {
		room := a.rowFrom + maxRowBytes + 1 - a.read
		if room <= 0 {
			a.cause = ErrTooManySamples
			return 0, ErrTooManySamples
		}
		if int64(len(p)) > room {
			p = p[:room]
		}
	}
	n, err := a.r.Read(p)
	a.left -= int64(n)
	a.read += int64(n)
	if a.row != nil && a.rowFrom >= 0 && n > 0 {
		if rerr := a.row(a.read - a.rowFrom); rerr != nil {
			a.cause = rerr
			return 0, rerr
		}
	}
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
	over bool
	pts  []PrometheusRangePoint
}

func (l *sampleList) UnmarshalJSON(b []byte) error {
	l.set = true
	l.over = false
	l.pts = l.pts[:0]
	if bytes.Equal(bytes.TrimSpace(b), []byte("null")) {
		return nil
	}
	if l.fast(b) {
		if l.over {
			l.pts = l.pts[:0]
			return ErrTooManySamples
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
		t, _ := strconv.ParseFloat(string(b[start:i]), 64)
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
		v, _ := strconv.ParseFloat(string(b[start:i]), 64)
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
	Metric     map[string]interface{} `json:"metric"`
	Values     sampleList             `json:"values"`
	Value      []interface{}          `json:"value"`
	Histogram  json.RawMessage        `json:"histogram"`
	Histograms json.RawMessage        `json:"histograms"`
}

func (r *streamRow) reset() {
	r.Metric, r.Value, r.Histogram, r.Histograms = nil, nil, nil, nil
	r.Values.set, r.Values.pts = false, r.Values.pts[:0]
}

// series is the row as the series of an instant or a range answer, its points copied out of the reader's buffer. The
// native histograms are read one bucket at a time (streamHistogramSample) and end the read with ErrTooManySamples when
// the row holds more than maxHeldSamples samples with its points.
func (r *streamRow) series() (PrometheusInstantSeries, error) {
	s := PrometheusInstantSeries{Metric: r.Metric}
	used := len(r.Values.pts)
	if !isJSONNull(r.Histogram) {
		h, ok, err := streamHistogramSample(r.Histogram, &used)
		if err != nil {
			return s, err
		}
		if ok {
			s.Histogram = &h
			return s, nil
		}
	}
	hs, err := streamHistograms(r.Histograms, &used)
	if err != nil {
		return s, err
	}
	if r.Values.set {
		s.Points = make([]PrometheusRangePoint, len(r.Values.pts))
		copy(s.Points, r.Values.pts)
		s.Histograms = hs
		return s, nil
	}
	if hs != nil {
		s.Points, s.Histograms = []PrometheusRangePoint{}, hs
		return s, nil
	}
	if len(r.Value) >= 2 {
		text, _ := r.Value[1].(string)
		s.Value, _ = strconv.ParseFloat(text, 64)
	}
	return s, nil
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
	value PrometheusInstantSeries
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
// every one when keep < 1) and how many more there were; the points of the others are read and dropped. samples is the
// store's totalQueryableSamples, SamplesUnknown when it gives none. An answer that is not "success" is the same
// error readPromAnswer gives.
func decodeSeriesCut(r io.Reader, keep int) (kept []PrometheusInstantSeries, more int, samples int64, warnings []string, err error) {
	return decodeSeriesCutGrowing(r, keep, nil, nil)
}

// rowBytesPerSample is how many bytes of an element still being read count as one sample: a byte takes about 5 of the
// heap until the series is made (the decoder's buffer, its copy, the values).
const rowBytesPerSample = 40

// decodeSeriesCutGrowing is decodeSeriesCut telling grow, after each series and as the bytes of one come in, what is
// held counts for; its error ends the read. infos, when it is not nil, is given what the store said under "infos".
func decodeSeriesCutGrowing(r io.Reader, keep int, grow func(int) error, infos *[]string) (kept []PrometheusInstantSeries, more int, samples int64, warnings []string, err error) {
	return decodeAnswerCut(r, keep, grow, nil, infos)
}

// answerShape is what decodeAnswerCut saw of an answer beyond the series it gives: a rule's evaluation takes an answer
// only when all of it says what a store says to an instant query.
type answerShape struct {
	resultType     string
	listed         bool // "result" is a list
	rows, elements int  // of the list: its objects, and the rest
	unreadable     bool // a row or an element whose value cannot be read, or text after the answer
	scalar         bool // the two elements are a time and a number
}

// instant says the answer is a vector, of no or some rows, or a scalar, each value of it read.
func (s *answerShape) instant() bool {
	switch {
	case !s.listed || s.unreadable:
		return false
	case s.resultType == "vector":
		return s.elements == 0
	}
	return s.resultType == "scalar" && s.rows == 0 && s.scalar
}

// instantValue says v is [time, value]: a number and the text of one.
func instantValue(v []interface{}) bool {
	if len(v) != 2 {
		return false
	}
	if _, ok := v[0].(float64); !ok {
		return false
	}
	text, ok := v[1].(string)
	if !ok {
		return false
	}
	_, err := strconv.ParseFloat(text, 64)
	return err == nil
}

// decodeAnswerCut is decodeSeriesCutGrowing also filling shape, when it is not nil.
func decodeAnswerCut(r io.Reader, keep int, grow func(int) error, shape *answerShape, infos *[]string) (kept []PrometheusInstantSeries, more int, samples int64, warnings []string, err error) {
	src := &answerReader{r: r, left: maxAnswerBytes, rowFrom: -1}
	samples = SamplesUnknown
	fail := func(err error) error {
		if errors.Is(err, ErrTooManySamples) || errors.Is(err, ErrReadRoom) {
			return err
		}
		if src.cause != nil {
			return src.cause
		}
		return fmt.Errorf("parse prometheus response: %w", err)
	}
	dec := json.NewDecoder(src)
	if err = expectDelim(dec, '{'); err != nil {
		return nil, 0, SamplesUnknown, nil, fail(err)
	}
	var (
		status, resultType string
		scalar             []interface{}
		held               seriesHeap
		total              int
		row                streamRow
		partial            bool
	)
	heldCost := 0
	if grow != nil {
		// one series of native histograms may be tens of MiB: it is counted before it is whole
		src.row = func(n int64) error { return grow(heldCost + len(held) + int(n/rowBytesPerSample)) }
	}
	add := func(s PrometheusInstantSeries) error {
		it := keptSeries{key: seriesLabelsKey(s.Metric), idx: total, value: s}
		total++
		switch {
		case keep < 1 || len(held) < keep:
			heldCost += heldSamples(&it.value)
			heap.Push(&held, it)
		case it.before(&held[0]):
			heldCost += heldSamples(&it.value) - heldSamples(&held[0].value)
			held[0] = it
			heap.Fix(&held, 0)
		}
		if heldCost > maxHeldSamples {
			return ErrTooManySamples
		}
		if grow != nil {
			return grow(heldCost + len(held))
		}
		return nil
	}
	for dec.More() {
		key, kerr := stringToken(dec)
		if kerr != nil {
			return nil, 0, SamplesUnknown, nil, fail(kerr)
		}
		switch key {
		case "status":
			if err = dec.Decode(&status); err != nil {
				return nil, 0, SamplesUnknown, nil, fail(err)
			}
			if status != "success" {
				return nil, 0, SamplesUnknown, nil, fmt.Errorf("prometheus query returned status: %s", status)
			}
		case "warnings":
			if err = dec.Decode(&warnings); err != nil {
				return nil, 0, SamplesUnknown, nil, fail(err)
			}
		case "infos":
			// remarks only: one that is no list of texts is left out, the answer stands
			var said json.RawMessage
			if err = dec.Decode(&said); err != nil {
				return nil, 0, SamplesUnknown, nil, fail(err)
			}
			var texts []string
			if infos != nil && json.Unmarshal(said, &texts) == nil {
				*infos = texts
			}
		case "isPartial":
			var p bool
			if err = dec.Decode(&p); err != nil {
				return nil, 0, SamplesUnknown, nil, fail(err)
			}
			partial = partial || p
		case "data":
			if err = expectDelim(dec, '{'); err != nil {
				return nil, 0, SamplesUnknown, nil, fail(err)
			}
			for dec.More() {
				dkey, derr := stringToken(dec)
				if derr != nil {
					return nil, 0, SamplesUnknown, nil, fail(derr)
				}
				switch dkey {
				case "resultType":
					err = dec.Decode(&resultType)
				case "stats":
					var st struct {
						Samples struct {
							Total *int64 `json:"totalQueryableSamples"`
						} `json:"samples"`
					}
					if err = dec.Decode(&st); err == nil && st.Samples.Total != nil {
						samples = *st.Samples.Total
					}
				case "result":
					err = readResult(dec, src, &row, &scalar, shape, add)
				default:
					var skip json.RawMessage
					err = dec.Decode(&skip)
				}
				if err != nil {
					return nil, 0, SamplesUnknown, nil, fail(err)
				}
			}
			if _, err = dec.Token(); err != nil {
				return nil, 0, SamplesUnknown, nil, fail(err)
			}
		default:
			var skip json.RawMessage
			if err = dec.Decode(&skip); err != nil {
				return nil, 0, SamplesUnknown, nil, fail(err)
			}
		}
	}
	if _, err = dec.Token(); err != nil {
		return nil, 0, SamplesUnknown, nil, fail(err)
	}
	if status != "success" {
		return nil, 0, SamplesUnknown, nil, fmt.Errorf("prometheus query returned status: %s", status)
	}
	if len(scalar) > 0 {
		if (resultType != "scalar" && resultType != "string") || len(scalar) != 2 {
			return nil, 0, SamplesUnknown, nil, fail(fmt.Errorf("a %s result of %d elements, not [time, value]", resultType, len(scalar)))
		}
		s := PrometheusInstantSeries{Metric: map[string]interface{}{}}
		text, _ := scalar[1].(string)
		if resultType == "string" {
			s.Text = &text
		} else {
			s.Value, _ = strconv.ParseFloat(text, 64)
		}
		if err = add(s); err != nil {
			return nil, 0, SamplesUnknown, nil, err
		}
	}
	if shape != nil {
		shape.resultType, shape.elements, shape.scalar = resultType, len(scalar), instantValue(scalar)
		if _, e := dec.Token(); e != io.EOF {
			shape.unreadable = true
		}
	}
	more = total - len(held)
	if more == 0 {
		sort.Slice(held, func(i, j int) bool { return held[i].idx < held[j].idx })
	} else {
		sort.Slice(held, func(i, j int) bool { return held[i].before(&held[j]) })
	}
	kept = make([]PrometheusInstantSeries, len(held))
	for i := range held {
		kept[i] = held[i].value
	}
	if partial {
		// first, so that a list cut to the warnings an answer keeps (promCutWarnings) never drops it
		warnings = append([]string{promPartialWarning}, warnings...)
	}
	return kept, more, samples, warnings, nil
}

// promPartialWarning stands for the "isPartial": true a VictoriaMetrics cluster puts on an answer made without all of
// its storage nodes (docs.victoriametrics.com, cluster version, "Cluster availability").
const promPartialWarning = "the metrics store answered with part of the data (isPartial): not all of its storage nodes answered, so values may be too low or series missing"

// readResult reads the "result" array: an object is a series (add), anything else a part of a scalar or string answer.
func readResult(dec *json.Decoder, src *answerReader, row *streamRow, scalar *[]interface{}, shape *answerShape, add func(PrometheusInstantSeries) error) error {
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
	if shape != nil {
		shape.listed = true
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
			s, err := row.series()
			if err != nil {
				return err
			}
			if shape != nil {
				shape.rows++
				if !isJSONNull(row.Histogram) || !isJSONNull(row.Histograms) || row.Values.set || !instantValue(row.Value) {
					shape.unreadable = true
				}
			}
			if err := add(s); err != nil {
				return err
			}
			continue
		}
		var x interface{}
		if err := json.Unmarshal(e, &x); err != nil {
			return err
		}
		// a scalar or a string is [time, value]: a list of numbers is not read on into memory
		if len(*scalar) == 2 {
			return fmt.Errorf("the result holds more than the 2 elements of [time, value]")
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
