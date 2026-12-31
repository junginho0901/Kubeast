package profiles

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/apache/arrow-go/v18/arrow"
	"github.com/apache/arrow-go/v18/arrow/array"
	"github.com/apache/arrow-go/v18/arrow/ipc"
	"github.com/apache/arrow-go/v18/arrow/memory"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/readroom"
)

// A flame chart is a profile's stacks on a time axis, one lane per thread (per CPU where a profile names no thread).
// Only Parca answers one, as an Arrow record. The record is the store's, so what reading it may build is bounded here.

const (
	// flameChartMaxRange is what Parca's own screen allows a flame chart.
	flameChartMaxRange = 15 * time.Minute
	flameChartMaxLanes = 200
	flameChartMaxBytes = 256 << 10
	// flameChartMaxLabel is the most bytes of a lane's label value written out.
	flameChartMaxLabel = 253
	// flameChartMaxName is the most bytes of a function's name written out.
	flameChartMaxName = 4 << 10
	// flameChartMaxAllLanes is the most lanes of a record summed up to pick the ones answered: its dictionaries can
	// spell far more than it has bytes for.
	flameChartMaxAllLanes = 100_000

	// arrowMaxAlloc is all one record may make the reader allocate: a compressed buffer names its own size, and the
	// memory for it is taken before it is decompressed.
	arrowMaxAlloc   = 32 << 20
	arrowMaxColumns = 64
	arrowMaxRows    = 1_000_000

	// flameChartSlack is how far outside the range asked for a sample's time may be.
	flameChartSlack = 5 * time.Second

	// flameMaxPieces is the most parts the bars are split into at the edges of the steps.
	flameMaxPieces = 4_000_000

	// flameChartMaxBars is more bars than an answer of flameChartMaxBytes can hold: a bar is at least five digits,
	// four commas, two brackets and the comma after.
	flameChartMaxBars = flameChartMaxBytes / 12
)

var (
	errArrow     = fmt.Errorf("%w: the flame chart record cannot be read", errParcaShape)
	errFlameWide = tooLarge("the outermost calls of this range do not fit in one flame chart: take a shorter time range")
	// The three below name an answer that would otherwise be drawn as no samples, or off the time axis. The screen
	// tells them apart by their words.
	errFlameNoRows = fmt.Errorf("%w: the store counted samples but sent no flame chart rows", errParcaShape)
	errFlameTime   = fmt.Errorf("%w: a flame chart row's time is outside the range asked for, read as nanoseconds since the Unix epoch (the unit pprof writes time in)", errParcaShape)
	errFlameUnit   = fmt.Errorf("%w: the flame chart's amounts are not in nanoseconds", errParcaShape)
	errFlameMoment = fmt.Errorf("%w: this data cannot make a flame chart: stacks of one thread share a moment, so the time is the profile's and not each sample's", errParcaShape)
	errNeedsLane   = fmt.Errorf("%w: a flame chart needs a cpu or thread_id label", ErrInvalidRequest)
)

// ErrFlameMoment is a store's data that no flame chart can be made of: not a failure of the store.
var ErrFlameMoment = errFlameMoment

// flameSteps are the steps a lane's time may be added up in, narrowest first. A range takes the ones that make 10 to
// 180 of it, so a range under 10 seconds takes none.
var flameSteps = []time.Duration{time.Second, 2 * time.Second, 5 * time.Second, 10 * time.Second, 15 * time.Second, 30 * time.Second, time.Minute}

// errNoFlameBars is a record with no bar to draw.
var errNoFlameBars = errors.New("no flame chart bars")

// FlameLane is one row of the chart: the labels its samples share.
type FlameLane struct {
	Labels map[string]string `json:"labels"`
}

// FlameChart is the stacks of a range on a time axis. A bar is [lane, depth, start in nanoseconds from From, length in
// nanoseconds, index in Names]. From and Until are Unix milliseconds.
//
// With StepMs set, a bar is the time its call ran within one step of that length, counted from From: it starts inside
// that step, where it says nothing of when the call ran.
type FlameChart struct {
	Type      string      `json:"type"`
	Units     string      `json:"units"`
	From      int64       `json:"from"`
	Until     int64       `json:"until"`
	Lanes     []FlameLane `json:"lanes"`
	Names     []string    `json:"names"`
	Bars      [][5]int64  `json:"bars"`
	Truncated bool        `json:"truncated"`
	BarsCut   int         `json:"barsCut"`
	LanesCut  int         `json:"lanesCut"`
	StepMs    int64       `json:"stepMs,omitempty"`
	// LevelsCut counts the deepest levels left out of an answer in steps.
	LevelsCut int `json:"levelsCut,omitempty"`
	// Trimmed says the store itself cut samples away before answering.
	Trimmed bool `json:"trimmed,omitempty"`
	// BarsOutside counts the bars left out because their times are outside the range.
	BarsOutside int `json:"barsOutside,omitempty"`
	// NamespaceUnknown says the profiles carry no namespace label, so a lane may hold pods of one name from more than
	// one namespace.
	NamespaceUnknown bool   `json:"namespaceUnknown"`
	EffectiveQuery   string `json:"effectiveQuery"`
}

// checkFlameChart refuses a read a flame chart cannot be made of: a bar's length is the sum of its samples read as
// time, and the thread and CPU numbers of different pods are not the same threads and CPUs.
func checkFlameChart(f Filter, start, end time.Time) error {
	if err := parcaType(f.Type); err != nil {
		return err
	}
	// A count of samples with a period in time is answered multiplied by the period: Parca Agent sends CPU as
	// samples:count:cpu:nanoseconds and nothing else.
	parts := strings.Split(f.Type, ":")
	if !isDelta(f.Type) || parts[2] != "nanoseconds" && !(parts[1] == "samples" && parts[2] == "count" && parts[4] == "nanoseconds") {
		return fmt.Errorf("%w: a flame chart needs a delta profile type measured in nanoseconds, or a count of samples with a period in nanoseconds", ErrInvalidRequest)
	}
	if end.Sub(start) > flameChartMaxRange {
		return fmt.Errorf("%w: a flame chart covers at most %s", ErrInvalidRequest, flameChartMaxRange)
	}
	if f.Pod == "" {
		return fmt.Errorf("%w: a flame chart needs a pod", ErrInvalidRequest)
	}
	return nil
}

// FlameChart reads the flame chart of one pod's profiles.
func (s *Store) FlameChart(ctx context.Context, sc Scope, f Filter, start, end time.Time) (FlameChart, error) {
	if err := checkFlameChart(f, start, end); err != nil {
		return FlameChart{}, err
	}
	b, matchers, err := s.open(ctx, sc, f)
	if err != nil {
		return FlameChart{}, err
	}
	p, ok := b.(parca)
	if !ok {
		return FlameChart{}, fmt.Errorf("%w: a flame chart needs a Parca store", ErrInvalidRequest)
	}
	res, err := p.flameChart(ctx, matchers, s.labelsOf(p.rd).namespace, f.Type, start, end)
	var u unsent
	if errors.As(err, &u) {
		return FlameChart{}, u.error
	}
	return res, err
}

func (p parca) flameChart(ctx context.Context, matchers []string, namespace, typeID string, start, end time.Time) (FlameChart, error) {
	ctx, cancel := p.bounded(ctx)
	defer cancel()
	params := url.Values{
		"mode":        {"MODE_MERGE"},
		"report_type": {"REPORT_TYPE_FLAMECHART"},
		"merge.query": {typeID + selectorText(matchers)},
		"merge.start": rangeParams(start, end)["start"],
		"merge.end":   rangeParams(start, end)["end"],
		// the store adds the timestamp itself
		// the pod is asked for by name, which more than one namespace may have
		"group_by.fields": {"labels.node", "labels." + namespace, "labels.thread_id", "labels.cpu"},
	}
	res := FlameChart{Type: typeID, Units: "nanoseconds", From: start.UnixMilli(), Until: end.UnixMilli(),
		Lanes: []FlameLane{}, Names: []string{}, Bars: [][5]int64{}, EffectiveQuery: typeID + selectorText(matchers)}
	body, err := p.ask(ctx, "query", params, typeID, start, end)
	// Parca's own refusal of two samples of one stack at one time
	var se *StoreError
	if errors.As(err, &se) && strings.Contains(se.Body, "multiple samples for the same timestamp") {
		return res, errFlameMoment
	}
	if err != nil || body == nil {
		return res, err
	}
	var in struct {
		Record  []byte  `json:"record"`
		Unit    string  `json:"unit"`
		Trimmed jsonInt `json:"trimmed"`
	}
	if err := field(body, "flamegraphArrow", &in); err != nil {
		return res, err
	}
	res.Trimmed = in.Trimmed > 0
	res.Truncated = res.Trimmed
	if in.Unit != "" && in.Unit != res.Units {
		return res, errFlameUnit
	}
	var top struct {
		Total *jsonInt `json:"total"`
	}
	// a range with no time counted has no samples, whatever its record holds
	if json.Unmarshal(body, &top) == nil && top.Total != nil && *top.Total == 0 {
		return res, nil
	}
	if len(in.Record) == 0 {
		return res, noFlameRows(body)
	}
	alloc := &cappedAllocator{mem: memory.NewGoAllocator(), limit: arrowMaxAlloc,
		room: func(n int) error { return readroom.Take(ctx, n) }}
	err = readFlameRecord(in.Record, alloc, &res, end.Sub(start), namespace)
	if errors.Is(err, errNoFlameBars) {
		return res, noFlameRows(body)
	}
	return res, err
}

// noFlameRows is nil where the answer, with no row to draw, counted no samples either.
func noFlameRows(body []byte) error {
	var top struct {
		Total jsonInt `json:"total"`
	}
	if err := json.Unmarshal(body, &top); err != nil {
		return fmt.Errorf("%w: its total cannot be read", errParcaShape)
	}
	if top.Total > 0 {
		return errFlameNoRows
	}
	return nil
}

// cappedAllocator panics, before anything is made, on the allocation that would take the total past limit: running out
// of memory cannot be recovered from. Freed memory is not given back to the total. What it takes is told to the
// server's read room, which may refuse it.
type cappedAllocator struct {
	mem   memory.Allocator
	limit int64
	used  atomic.Int64
	over  atomic.Bool
	room  func(int) error
	// refused is the room's error where it gave no room; the reader allocates on the caller's goroutine
	refused error
}

func (a *cappedAllocator) take(size int) {
	if size < 0 || int64(size) > a.limit || a.used.Add(int64(size)) > a.limit {
		a.over.Store(true)
		panic("profile store: the flame chart record is too large")
	}
	if a.room != nil {
		if a.refused = a.room(size); a.refused != nil {
			panic("profile store: no room for the flame chart record")
		}
	}
}

func (a *cappedAllocator) Allocate(size int) []byte {
	a.take(size)
	return a.mem.Allocate(size)
}

func (a *cappedAllocator) Reallocate(size int, b []byte) []byte {
	a.take(size)
	return a.mem.Reallocate(size, b)
}

func (a *cappedAllocator) Free(b []byte) { a.mem.Free(b) }

// flameBars are the bars of a record that an answer may hold: the lanes with the most samples, and of them the depths
// from the top that could fit.
type flameBars struct {
	lanes []FlameLane
	names []string
	bars  [][5]int64
	// lanesCut are the lanes left out, deeper the bars of the kept lanes below the depths kept
	lanesCut, deeper int
	namespaceUnknown bool
}

// readFlameRecord reads an Arrow IPC stream of one record into res, whose range is span long. Row 0 is the root; a label row under it holds the labels of
// what is below it, and every other row is a frame of its parent's stack.
func readFlameRecord(raw []byte, alloc *cappedAllocator, res *FlameChart, span time.Duration, namespace string) (err error) {
	// the library turns a panic of its own reading into an error, so what went over is asked of the allocator
	failed := func() error {
		if alloc.over.Load() {
			return ErrTooLarge
		}
		if alloc.refused != nil {
			return alloc.refused
		}
		return errArrow
	}
	defer func() {
		if v := recover(); v != nil {
			// the type only: the message may hold the store's values
			slog.Warn("flame chart record read panicked", "type", fmt.Sprintf("%T", v))
			err = failed()
		}
	}()
	if err := checkStream(raw); err != nil {
		return err
	}
	r, err := ipc.NewReader(bytes.NewReader(raw), ipc.WithAllocator(alloc),
		ipc.WithBodySizeLimit(int64(len(raw))), ipc.WithMetadataSizeLimit(int64(len(raw))))
	if err != nil {
		return failed()
	}
	defer r.Release()
	if r.Schema().NumFields() > arrowMaxColumns {
		return ErrTooLarge
	}
	if !r.Next() {
		return failed()
	}
	rec := r.RecordBatch()
	rec.Retain()
	defer rec.Release()
	if rec.NumRows() > arrowMaxRows {
		return ErrTooLarge
	}
	if r.Next() || r.Err() != nil {
		return failed()
	}
	return flameRows(rec, res, span, namespace)
}

// column is the record's column of this name, nil where it has none.
func column(rec arrow.RecordBatch, name string) arrow.Array {
	if at := rec.Schema().FieldIndices(name); len(at) == 1 {
		return rec.Column(at[0])
	}
	return nil
}

// ints reads an integer column of any width; a null is 0.
func ints(a arrow.Array) (func(int) int64, bool) {
	var at func(int) int64
	switch v := a.(type) {
	case *array.Int8:
		at = func(i int) int64 { return int64(v.Value(i)) }
	case *array.Int16:
		at = func(i int) int64 { return int64(v.Value(i)) }
	case *array.Int32:
		at = func(i int) int64 { return int64(v.Value(i)) }
	case *array.Int64:
		at = v.Value
	case *array.Uint8:
		at = func(i int) int64 { return int64(v.Value(i)) }
	case *array.Uint16:
		at = func(i int) int64 { return int64(v.Value(i)) }
	case *array.Uint32:
		at = func(i int) int64 { return int64(v.Value(i)) }
	case *array.Uint64:
		at = func(i int) int64 { return int64(v.Value(i)) }
	default:
		return nil, false
	}
	return func(i int) int64 {
		if a.IsNull(i) {
			return 0
		}
		return at(i)
	}, true
}

// texts reads a dictionary column of strings: the dictionary's index at row i, -1 for a null, and the string of an
// index.
type texts struct {
	dict  *array.Dictionary
	value func(int) string
}

func textsOf(a arrow.Array) (texts, bool) {
	d, ok := a.(*array.Dictionary)
	if !ok {
		return texts{}, false
	}
	switch v := d.Dictionary().(type) {
	case *array.Binary:
		return texts{d, v.ValueString}, true
	case *array.String:
		return texts{d, v.Value}, true
	}
	return texts{}, false
}

// at is the dictionary index of row i; false where it points outside the dictionary.
func (t texts) at(i int) (int, bool) {
	if t.dict.IsNull(i) {
		return -1, true
	}
	k := t.dict.GetValueIndex(i)
	return k, k >= 0 && k < t.dict.Dictionary().Len()
}

// laneKey is a lane's node, namespace, thread and CPU as indexes of their columns' dictionaries, -1 for none.
type laneKey [4]int32

// flameRows reads the record twice: first what every lane holds, then only the bars and names that may be answered, so
// that a record of many rows costs little more than itself. Where not every bar can be answered, each lane's time is
// added up in steps if that answers more levels.
func flameRows(rec arrow.RecordBatch, out *FlameChart, span time.Duration, namespace string) error {
	var res flameBars
	n := int(rec.NumRows())
	labelsOnly, ok := column(rec, "labels_only").(*array.Boolean)
	parent, okParent := ints(column(rec, "parent"))
	cumulative, okCum := ints(column(rec, "cumulative"))
	timestamp, okTime := ints(column(rec, "timestamp"))
	address, okAddr := ints(column(rec, "location_address"))
	function, okName := textsOf(column(rec, "function_name"))
	if !ok || !okParent || !okCum || !okTime || !okAddr || !okName {
		return errArrow
	}
	// a label the range's profiles do not carry has no column
	labelNames := [4]string{"node", namespace, "thread_id", "cpu"}
	var labels [4]texts
	for i, name := range labelNames {
		if c := column(rec, "labels."+name); c != nil {
			t, ok := textsOf(c)
			if !ok {
				return errArrow
			}
			labels[i] = t
		}
	}
	res.namespaceUnknown = labels[1].dict == nil

	lane, depth := make([]int32, n), make([]int32, n)
	lanes := map[laneKey]int32{}
	var keys []laneKey
	var sums []int64
	for i := 1; i < n; i++ {
		p := int(parent(i))
		// a parent is before its children, which also keeps a stack from going round
		if p < 0 || p >= i {
			return errArrow
		}
		if labelsOnly.IsValid(i) && labelsOnly.Value(i) {
			key := laneKey{-1, -1, -1, -1}
			for c, t := range labels {
				if t.dict == nil {
					continue
				}
				k, ok := t.at(i)
				if !ok {
					return errArrow
				}
				if k >= 0 && t.value(k) != "" {
					key[c] = int32(k)
				}
			}
			// a thread that moves between CPUs stays one lane
			if key[2] >= 0 {
				key[3] = -1
			} else if key[3] < 0 {
				return errNeedsLane
			}
			at, ok := lanes[key]
			if !ok {
				if len(keys) == flameChartMaxAllLanes {
					return ErrTooLarge
				}
				at = int32(len(keys))
				lanes[key] = at
				keys, sums = append(keys, key), append(sums, 0)
			}
			sums[at] += max(cumulative(i), 0)
			lane[i], depth[i] = at, -1
			continue
		}
		// a frame right under the root is of a sample with none of the grouped labels
		if p == 0 {
			return errNeedsLane
		}
		lane[i], depth[i] = lane[p], depth[p]+1
	}

	order := make([]int32, len(keys))
	for i := range order {
		order[i] = int32(i)
	}
	slices.SortStableFunc(order, func(a, b int32) int { return cmp.Compare(sums[b], sums[a]) })
	if len(order) > flameChartMaxLanes {
		res.lanesCut = len(order) - flameChartMaxLanes
		order = order[:flameChartMaxLanes]
	}
	// to[lane] is its place in the answer plus one, 0 where it is left out
	to := make([]int32, len(keys))
	for i, old := range order {
		to[old] = int32(i + 1)
		l := map[string]string{}
		for c, k := range keys[old] {
			if k >= 0 {
				v := labels[c].value(int(k))
				l[labelNames[c]] = strings.Clone(strings.ToValidUTF8(v[:min(len(v), flameChartMaxLabel)], ""))
			}
		}
		res.lanes = append(res.lanes, FlameLane{l})
	}

	from := out.From * int64(time.Millisecond)
	// framed says the row is a frame of a lane of the answer, shown that it is also a bar: with a length and a time of
	// the range
	framed := func(i int) bool { return depth[i] >= 0 && to[lane[i]] > 0 }
	within := func(at int64) bool {
		return time.Duration(at) >= -flameChartSlack && time.Duration(at) <= span+flameChartSlack
	}
	shown := func(i int) bool { return framed(i) && cumulative(i) > 0 && within(timestamp(i)-from) }
	var perDepth []int
	total, outside := 0, 0
	// two stacks of one lane at one time and depth say the times are a profile's, not each sample's, and drawn over
	// each other the stacks would read as a part of their sum
	moments, shared := map[[3]int64]bool{}, false
	for i := 1; i < n; i++ {
		if !framed(i) || cumulative(i) <= 0 {
			continue
		}
		at := timestamp(i) - from
		if !within(at) {
			outside++
			continue
		}
		for len(perDepth) <= int(depth[i]) {
			perDepth = append(perDepth, 0)
		}
		perDepth[depth[i]]++
		if total++; total <= flameChartMaxBars {
			key := [3]int64{int64(lane[i]), int64(depth[i]), at}
			shared = shared || moments[key]
			moments[key] = true
		}
	}
	switch {
	case total == 0 && outside == 0:
		return errNoFlameBars
	case total == 0:
		return errFlameTime
	case shared:
		return errFlameMoment
	}
	out.BarsOutside = outside
	depths, kept := 0, 0
	for ; depths < len(perDepth) && kept+perDepth[depths] <= flameChartMaxBars; depths++ {
		kept += perDepth[depths]
	}
	res.deeper = total - kept

	named, spelled := map[int]int64{}, map[string]int64{}
	nameOf := func(s string) int64 {
		i, ok := spelled[s]
		if !ok {
			i = int64(len(res.names))
			spelled[s] = i
			res.names = append(res.names, s)
		}
		return i
	}
	nameAt := func(i int) (int64, error) {
		k, ok := function.at(i)
		if !ok {
			return 0, errArrow
		}
		if k < 0 {
			return nameOf("0x" + strconv.FormatUint(uint64(address(i)), 16)), nil
		}
		name, ok := named[k]
		if !ok {
			// cut without a copy: a dictionary's offsets may overlap, so that copies of its values add up without end.
			// The reader's memory is the collector's, so the string outlives the record.
			name = nameOf(cutName(function.value(k)))
			named[k] = name
		}
		return name, nil
	}

	// every bar of the depths that fit by their number
	exact, levels := *out, 0
	if depths > 0 {
		res.bars = make([][5]int64, 0, kept)
		for i := 1; i < n; i++ {
			if !shown(i) || int(depth[i]) >= depths {
				continue
			}
			name, err := nameAt(i)
			if err != nil {
				return err
			}
			res.bars = append(res.bars, [5]int64{int64(to[lane[i]] - 1), int64(depth[i]), timestamp(i) - from, cumulative(i), name})
		}
		var err error
		if levels, err = res.cut(&exact); errors.Is(err, errFlameWide) {
			levels = 0
		} else if err != nil {
			return err
		} else if depths == len(perDepth) && exact.BarsCut == 0 {
			*out = exact
			return nil
		}
	}

	stepped, ok, err := flameInSteps(n, func(i int) (flameFrame, bool) {
		if !framed(i) {
			return flameFrame{}, false
		}
		return flameFrame{parent: int(parent(i)), lane: to[lane[i]] - 1, depth: depth[i], start: timestamp(i) - from, length: cumulative(i)}, shown(i)
	}, nameAt, span, *out, &res, perDepth)
	switch {
	case err != nil:
		return err
	case ok && len(perDepth)-stepped.LevelsCut > levels:
		*out = stepped
	case levels == 0:
		return errFlameWide
	default:
		*out = exact
	}
	return nil
}

// cutName is v's first flameChartMaxName bytes, less the start of a character that the limit would split. A character
// has at most utf8.UTFMax bytes, so bytes that are no text are cut near the limit too.
func cutName(v string) string {
	if len(v) <= flameChartMaxName {
		return v
	}
	n := flameChartMaxName
	for n > flameChartMaxName-utf8.UTFMax && !utf8.RuneStart(v[n]) {
		n--
	}
	return v[:n]
}

// cut writes the chart into res within an answer's size: the bars from the top of the stacks, whole depths, until the
// answer would pass flameChartMaxBytes, and says how many depths it wrote. An answer that cannot hold the first depth
// is refused: part of it would read as the whole.
func (c flameBars) cut(res *FlameChart) (int, error) {
	res.Lanes = append(res.Lanes, c.lanes...)
	res.LanesCut, res.NamespaceUnknown = c.lanesCut, c.namespaceUnknown && len(c.lanes) > 0
	res.Truncated = c.lanesCut > 0 || res.Trimmed || res.BarsOutside > 0
	bars := c.bars
	slices.SortFunc(bars, func(a, b [5]int64) int {
		return cmp.Or(cmp.Compare(a[1], b[1]), cmp.Compare(a[0], b[0]), cmp.Compare(a[2], b[2]))
	})

	// the answer without bars and names, with its longest counts
	head := *res
	head.Truncated, head.BarsCut = true, len(bars)+c.deeper
	b, _ := json.Marshal(head)
	room := flameChartMaxBytes - len(b)
	written := map[int64]bool{}
	fit := 0
	for ; fit < len(bars); fit++ {
		bar := bars[fit]
		// five numbers, four commas, two brackets and the comma after
		size := 7
		for _, v := range bar {
			size += len(strconv.FormatInt(v, 10))
		}
		if !written[bar[4]] {
			name, _ := json.Marshal(c.names[bar[4]])
			size += len(name) + 1
		}
		if size > room {
			break
		}
		room -= size
		written[bar[4]] = true
	}
	if fit < len(bars) {
		deepest := bars[fit][1]
		if fit, _ = slices.BinarySearchFunc(bars, deepest, func(b [5]int64, d int64) int { return cmp.Compare(b[1], d) }); fit == 0 {
			return 0, errFlameWide
		}
	}
	if res.BarsCut = len(bars) - fit + c.deeper; res.BarsCut > 0 {
		res.Truncated, bars = true, bars[:fit]
	}
	index := map[int64]int64{}
	for i, bar := range bars {
		to, ok := index[bar[4]]
		if !ok {
			to = int64(len(res.Names))
			index[bar[4]] = to
			res.Names = append(res.Names, c.names[bar[4]])
		}
		bars[i][4] = to
	}
	res.Bars = bars
	if len(bars) == 0 {
		return 0, nil
	}
	return int(bars[len(bars)-1][1]) + 1, nil
}
