package profiles

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/url"
	"reflect"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/apache/arrow-go/v18/arrow"
	"github.com/apache/arrow-go/v18/arrow/array"
	"github.com/apache/arrow-go/v18/arrow/ipc"
	"github.com/apache/arrow-go/v18/arrow/memory"
)

// The records here are written from Parca v0.30.1's arrow builder, not recorded from a running Parca.

const flameType = "parca_agent:cpu:nanoseconds:cpu:nanoseconds:delta"

var (
	flameStart = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	flameEnd   = flameStart.Add(10 * time.Minute)
)

// flameRow is one row of a record: thread or cpu set make it a label row, any other with a name or an address a frame.
type flameRow struct {
	parent         int
	thread, cpu    string
	name           string
	at, cumulative int64
}

func stringColumn(t *testing.T, values []string) arrow.Array {
	t.Helper()
	b := array.NewDictionaryBuilder(memory.DefaultAllocator, &arrow.DictionaryType{IndexType: arrow.PrimitiveTypes.Int32, ValueType: arrow.BinaryTypes.Binary}).(*array.BinaryDictionaryBuilder)
	for _, v := range values {
		if v == "" {
			b.AppendNull()
		} else if err := b.AppendString(v); err != nil {
			t.Fatal(err)
		}
	}
	return b.NewArray()
}

// flameColumns are the columns of rows under a root; narrow writes the integers in the small widths Parca trims to.
func flameColumns(t *testing.T, narrow bool, rows []flameRow) ([]arrow.Field, []arrow.Array) {
	t.Helper()
	mem := memory.DefaultAllocator
	rows = append([]flameRow{{parent: -1}}, rows...)
	labels := array.NewBooleanBuilder(mem)
	parent := array.NewInt32Builder(mem)
	wide, short := array.NewInt64Builder(mem), array.NewUint32Builder(mem)
	stamp := array.NewInt64Builder(mem)
	addr := array.NewUint64Builder(mem)
	var names, threads, cpus []string
	for i, r := range rows {
		if i == 0 {
			labels.AppendNull()
		} else {
			labels.Append(r.thread != "" || r.cpu != "")
		}
		parent.Append(int32(r.parent))
		wide.Append(r.cumulative)
		short.Append(uint32(r.cumulative))
		stamp.Append(flameStart.UnixNano() + r.at)
		addr.Append(255)
		names, threads, cpus = append(names, r.name), append(threads, r.thread), append(cpus, r.cpu)
	}
	cumulative := arrow.Array(wide.NewArray())
	if narrow {
		cumulative = short.NewArray()
	}
	cols := []arrow.Array{labels.NewArray(), parent.NewArray(), cumulative, stamp.NewArray(), addr.NewArray(),
		stringColumn(t, names), stringColumn(t, threads), stringColumn(t, cpus)}
	var fields []arrow.Field
	for i, name := range []string{"labels_only", "parent", "cumulative", "timestamp", "location_address", "function_name", "labels.thread_id", "labels.cpu"} {
		fields = append(fields, arrow.Field{Name: name, Type: cols[i].DataType(), Nullable: true})
	}
	return fields, cols
}

func flameStream(t *testing.T, fields []arrow.Field, cols []arrow.Array, records int) []byte {
	t.Helper()
	schema := arrow.NewSchema(fields, nil)
	var buf bytes.Buffer
	w := ipc.NewWriter(&buf, ipc.WithSchema(schema), ipc.WithLZ4())
	rec := array.NewRecordBatch(schema, cols, int64(cols[0].Len()))
	for range records {
		if err := w.Write(rec); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func flameRecord(t *testing.T, narrow bool, rows ...flameRow) []byte {
	t.Helper()
	fields, cols := flameColumns(t, narrow, rows)
	return flameStream(t, fields, cols, 1)
}

// flameParca answers every flame chart ask with record.
func flameParca(t *testing.T, record []byte) *parcaFake {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"flamegraphArrow": map[string]any{"record": record, "unit": "nanoseconds", "trimmed": "0"}})
	return newParca(t, says(string(body)))
}

func readFlame(f *parcaFake) (FlameChart, error) {
	return f.s.FlameChart(context.Background(), c1, Filter{Type: flameType, Pod: "web-0"}, flameStart, flameEnd)
}

// one thread, seen on four CPUs, with a frame under another and an unnamed one
var movingThread = []flameRow{
	{parent: 0, thread: "12", cpu: "0", cumulative: 30}, {parent: 1, name: "main", at: 0, cumulative: 30}, {parent: 2, name: "work", at: 0, cumulative: 10},
	{parent: 0, thread: "12", cpu: "1", cumulative: 20}, {parent: 4, name: "main", at: 100, cumulative: 20},
	{parent: 0, thread: "12", cpu: "2", cumulative: 5}, {parent: 6, at: 200, cumulative: 5},
	{parent: 0, thread: "12", cpu: "3", cumulative: 5}, {parent: 8, name: "main", at: 300, cumulative: 5},
}

func TestFlameChartLanesAreThreads(t *testing.T) {
	for _, narrow := range []bool{false, true} {
		f := flameParca(t, flameRecord(t, narrow, movingThread...))
		got, err := readFlame(f)
		if err != nil {
			t.Fatal(err)
		}
		want := FlameChart{
			Type: flameType, Units: "nanoseconds", From: flameStart.UnixMilli(), Until: flameEnd.UnixMilli(),
			Lanes:            []FlameLane{{map[string]string{"thread_id": "12"}}},
			Names:            []string{"main", "0xff", "work"},
			Bars:             [][5]int64{{0, 0, 0, 30, 0}, {0, 0, 100, 20, 0}, {0, 0, 200, 5, 1}, {0, 0, 300, 5, 0}, {0, 1, 0, 10, 2}},
			NamespaceUnknown: true,
			EffectiveQuery:   got.EffectiveQuery,
		}
		if !reflect.DeepEqual(got, want) || !strings.HasPrefix(got.EffectiveQuery, flameType+"{") || !strings.Contains(got.EffectiveQuery, `pod="web-0"`) {
			t.Errorf("narrow %v: %+v", narrow, got)
		}
		q := f.asked[0].query
		if len(f.asked) != 1 || f.asked[0].path != "query" || q.Get("report_type") != "REPORT_TYPE_FLAMECHART" || q.Get("mode") != "MODE_MERGE" ||
			!slices.Equal(q["group_by.fields"], []string{"labels.node", "labels.namespace", "labels.thread_id", "labels.cpu"}) {
			t.Errorf("asked %v", f.asked)
		}
	}
}

func TestFlameChartLanesAreCPUsWithoutThreads(t *testing.T) {
	f := flameParca(t, flameRecord(t, false,
		flameRow{parent: 0, cpu: "0", cumulative: 1}, flameRow{parent: 1, name: "a", cumulative: 1},
		flameRow{parent: 0, cpu: "1", cumulative: 2}, flameRow{parent: 3, name: "a", cumulative: 2}))
	got, err := readFlame(f)
	if err != nil || len(got.Lanes) != 2 || got.Lanes[0].Labels["cpu"] != "1" || got.Lanes[1].Labels["cpu"] != "0" {
		t.Fatalf("%+v %v", got, err)
	}
}

func TestFlameChartNeedsALaneLabel(t *testing.T) {
	f := flameParca(t, flameRecord(t, false, flameRow{parent: 0, name: "main", cumulative: 1}))
	if _, err := readFlame(f); !errors.Is(err, ErrInvalidRequest) || !strings.Contains(err.Error(), "cpu or thread_id") {
		t.Fatal(err)
	}
}

func TestFlameChartOfNothing(t *testing.T) {
	for name, record := range map[string][]byte{"the root only": flameRecord(t, false), "no record": nil} {
		got, err := readFlame(flameParca(t, record))
		if err != nil || got.Bars == nil || got.Lanes == nil || got.Names == nil || len(got.Bars)+len(got.Lanes) != 0 {
			t.Errorf("%s: %+v %v", name, got, err)
		}
	}
}

func TestFlameChartRefusesBeforeItAsks(t *testing.T) {
	ok := Filter{Type: flameType, Pod: "web-0"}
	for name, c := range map[string]struct {
		f   Filter
		end time.Time
	}{
		"16 minutes":                     {ok, flameStart.Add(16 * time.Minute)},
		"no pod":                         {Filter{Type: flameType}, flameEnd},
		"not delta":                      {Filter{Type: "parca_agent:cpu:nanoseconds:cpu:nanoseconds", Pod: "p"}, flameEnd},
		"bytes":                          {Filter{Type: "memory:alloc_space:bytes:space:bytes:delta", Pod: "p"}, flameEnd},
		"count":                          {Filter{Type: "memory:alloc_objects:count:space:bytes:delta", Pod: "p"}, flameEnd},
		"cpu counts with a count period": {Filter{Type: "parca_agent:samples:count:cpu:count:delta", Pod: "p"}, flameEnd},
	} {
		f := flameParca(t, nil)
		if _, err := f.s.FlameChart(context.Background(), c1, c.f, flameStart, c.end); !errors.Is(err, ErrInvalidRequest) || len(f.asked) != 0 {
			t.Errorf("%s: %v, asked %d", name, err, len(f.asked))
		}
	}
	s, _ := newTestStore(t, func(_ http.ResponseWriter, r *http.Request) { t.Errorf("asked %s", r.URL) })
	s.cfg.MaxRange = time.Hour
	if _, err := s.FlameChart(context.Background(), c1, ok, flameStart, flameEnd); !errors.Is(err, ErrInvalidRequest) || !strings.Contains(err.Error(), "Parca") {
		t.Errorf("pyroscope: %v", err)
	}
}

func TestFlameChartBrokenRecords(t *testing.T) {
	fields, cols := flameColumns(t, false, movingThread)
	outside := slices.Clone(cols)
	index := array.NewInt32Builder(memory.DefaultAllocator)
	for range outside[0].Len() {
		index.Append(7)
	}
	outside[5] = array.NewDictionaryArray(cols[5].DataType(), index.NewArray(), cols[5].(*array.Dictionary).Dictionary())
	whole := flameStream(t, fields, cols, 1)
	for name, record := range map[string][]byte{
		"not arrow":                 []byte("nothing of the kind"),
		"cut short":                 whole[:len(whole)/2],
		"a column is missing":       flameStream(t, fields[1:], cols[1:], 1),
		"two records":               flameStream(t, fields, cols, 2),
		"an index past its strings": flameStream(t, fields, outside, 1),
		"a parent after its child":  flameRecord(t, false, flameRow{parent: 0, thread: "1", cumulative: 1}, flameRow{parent: 2, name: "a", cumulative: 1}),
	} {
		if _, err := readFlame(flameParca(t, record)); !errors.Is(err, errParcaShape) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// counted is every byte an allocator was asked for.
type counted struct {
	memory.Allocator
	n int64
}

func (c *counted) Allocate(size int) []byte {
	c.n += int64(size)
	return c.Allocator.Allocate(size)
}

func (c *counted) Reallocate(size int, b []byte) []byte {
	c.n += int64(size)
	return c.Allocator.Reallocate(size, b)
}

func TestFlameChartRecordCannotMakeTheReaderAllocate(t *testing.T) {
	// 48 MiB of zeros, which LZ4 holds in little
	zeros := array.NewInt64Builder(memory.DefaultAllocator)
	zeros.AppendValues(make([]int64, 6<<20), nil)
	big := flameStream(t, []arrow.Field{{Name: "parent", Type: arrow.PrimitiveTypes.Int64}}, []arrow.Array{zeros.NewArray()}, 1)

	// a small buffer whose prefix says 1 GiB
	some := array.NewInt64Builder(memory.DefaultAllocator)
	some.AppendValues(make([]int64, 1000), nil)
	lies := flameStream(t, []arrow.Field{{Name: "parent", Type: arrow.PrimitiveTypes.Int64}}, []arrow.Array{some.NewArray()}, 1)
	at := bytes.Index(lies, binary.LittleEndian.AppendUint64(nil, 8000))
	if at < 0 {
		t.Fatal("no size prefix")
	}
	binary.LittleEndian.PutUint64(lies[at:], 1<<30)

	nulls := flameStream(t, []arrow.Field{{Name: "parent", Type: arrow.Null, Nullable: true}}, []arrow.Array{array.NewNull(math.MaxInt32)}, 1)

	for name, record := range map[string][]byte{"expands": big, "says it expands": lies, "rows of nothing": nulls} {
		if len(record) > 1<<20 {
			t.Fatalf("%s: the record is %d bytes", name, len(record))
		}
		mem := &counted{Allocator: memory.NewGoAllocator()}
		err := readFlameRecord(record, &cappedAllocator{mem: mem, limit: arrowMaxAlloc}, &FlameChart{}, time.Minute, "namespace")
		if !errors.Is(err, ErrTooLarge) || mem.n > arrowMaxAlloc {
			t.Errorf("%s: %v after %d bytes", name, err, mem.n)
		}
		if _, err := readFlame(flameParca(t, record)); !errors.Is(err, ErrTooLarge) {
			t.Errorf("%s through the store: %v", name, err)
		}
	}
	// without the limit the first one does take more, so it is the limit that holds it
	mem := &counted{Allocator: memory.NewGoAllocator()}
	if _ = readFlameRecord(big, &cappedAllocator{mem: mem, limit: math.MaxInt64}, &FlameChart{}, time.Minute, "namespace"); mem.n <= arrowMaxAlloc {
		t.Errorf("only %d bytes without the limit", mem.n)
	}
	if _, err := readFlame(flameParca(t, flameRecord(t, false, movingThread...))); err != nil {
		t.Errorf("the next read: %v", err)
	}
}

func TestFlameChartKeepsTheLargestLanes(t *testing.T) {
	var rows []flameRow
	for i := range flameChartMaxLanes + 3 {
		label := len(rows) + 1
		rows = append(rows, flameRow{parent: 0, thread: strconv.Itoa(i), cumulative: int64(i + 1)},
			flameRow{parent: label, name: "f" + strconv.Itoa(i), cumulative: int64(i + 1)})
	}
	got, err := readFlame(flameParca(t, flameRecord(t, false, rows...)))
	if err != nil || len(got.Lanes) != flameChartMaxLanes || got.LanesCut != 3 || !got.Truncated || got.BarsCut != 0 ||
		len(got.Bars) != flameChartMaxLanes || len(got.Names) != flameChartMaxLanes || got.Lanes[0].Labels["thread_id"] != "202" {
		t.Fatalf("lanes %d cut %d bars %d names %d: %v", len(got.Lanes), got.LanesCut, len(got.Bars), len(got.Names), err)
	}
	for _, b := range got.Bars {
		if got.Names[b[4]] != "f"+got.Lanes[b[0]].Labels["thread_id"] {
			t.Fatalf("bar %v is %s in lane %v", b, got.Names[b[4]], got.Lanes[b[0]])
		}
	}
}

func TestFlameChartDropsTheDeepestDepths(t *testing.T) {
	// 40 stacks of 40 frames, every name its own and 300 bytes long
	rows := []flameRow{{parent: 0, thread: "1", cumulative: 40}}
	for s := range 40 {
		parent := 1
		for d := range 40 {
			rows = append(rows, flameRow{parent: parent, at: int64(s), cumulative: 1,
				name: strconv.Itoa(d) + "." + strconv.Itoa(s) + strings.Repeat("x", 300)})
			parent = len(rows)
		}
	}
	got, err := readFlame(flameParca(t, flameRecord(t, false, rows...)))
	if err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(got)
	// adding up in steps would show no more levels of these, so every bar stays where it was
	if got.StepMs != 0 || len(body) > flameChartMaxBytes || !got.Truncated || got.BarsCut != 1600-len(got.Bars) || got.BarsCut == 0 || len(got.Names) != len(got.Bars) {
		t.Fatalf("%d bytes, %d bars, %d cut, %d names", len(body), len(got.Bars), got.BarsCut, len(got.Names))
	}
	depths := map[int64]int{}
	for _, b := range got.Bars {
		depths[b[1]]++
	}
	for d := range int64(len(depths)) {
		if depths[d] != 40 {
			t.Fatalf("depth %d has %d of 40 bars", d, depths[d])
		}
	}
}

func TestFlameChartThatCannotHoldItsFirstDepthIsRefused(t *testing.T) {
	// 17,100 pass the bytes of an answer, 25,000 the bars it could hold
	for _, n := range []int{17_100, 25_000} {
		rows := flameSame(n, strconv.Itoa, func(i int) int64 { return int64(i) })
		got, err := readFlame(flameParca(t, flameRecord(t, false, rows...)))
		if !errors.Is(err, ErrTooLarge) || !strings.Contains(err.Error(), "shorter time range") || len(got.Bars) != 0 {
			t.Errorf("%d bars: %d answered, %v", n, len(got.Bars), err)
		}
	}
}

func TestFlameChartKeepsThePodsOfTwoNamespacesApart(t *testing.T) {
	fields, cols := flameColumns(t, false, []flameRow{
		{parent: 0, thread: "1", cumulative: 2}, {parent: 1, name: "a", cumulative: 2},
		{parent: 0, thread: "1", cumulative: 1}, {parent: 3, name: "a", cumulative: 1}})
	spaces := stringColumn(t, []string{"", "blue", "", "green", ""})
	fields = append(fields, arrow.Field{Name: "labels.namespace", Type: spaces.DataType(), Nullable: true})
	got, err := readFlame(flameParca(t, flameStream(t, fields, append(cols, spaces), 1)))
	if err != nil || got.NamespaceUnknown || len(got.Lanes) != 2 || got.Lanes[0].Labels["namespace"] != "blue" || got.Lanes[1].Labels["namespace"] != "green" {
		t.Fatalf("%+v %v", got, err)
	}
}

func TestFlameChartNamesThatOverlapAreNotCopied(t *testing.T) {
	const size, bars = 8 << 20, 40
	// every other value of the dictionary is all of the bytes but the first few
	offsets := make([]int32, 0, 2*bars)
	for i := range bars {
		offsets = append(offsets, int32(i), size)
	}
	values := memory.NewBufferBytes([]byte(strings.Repeat("x", size)))
	dict := array.NewBinaryData(array.NewData(arrow.BinaryTypes.Binary, len(offsets)-1,
		[]*memory.Buffer{nil, memory.NewBufferBytes(arrow.Int32Traits.CastToBytes(offsets)), values}, nil, 0, 0))
	rows := []flameRow{{parent: 0, thread: "1", cumulative: bars}}
	indices := array.NewInt32Builder(memory.DefaultAllocator)
	indices.AppendNulls(2)
	for i := range bars {
		rows = append(rows, flameRow{parent: 1, at: int64(i), cumulative: 1})
		indices.Append(int32(2 * i))
	}
	fields, cols := flameColumns(t, false, rows)
	names := array.NewDictionaryArray(&arrow.DictionaryType{IndexType: arrow.PrimitiveTypes.Int32, ValueType: arrow.BinaryTypes.Binary}, indices.NewArray(), dict)
	cols[5], fields[5].Type = names, names.DataType()
	record := flameStream(t, fields, cols, 1)
	f := flameParca(t, record)
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	got, err := readFlame(f)
	runtime.ReadMemStats(&after)
	grew := after.TotalAlloc - before.TotalAlloc
	if err != nil || len(got.Bars) != bars {
		t.Fatalf("%d bars of a %d byte record: %v", len(got.Bars), len(record), err)
	}
	if grew > 64<<20 {
		t.Errorf("allocated %d bytes for a %d byte record", grew, len(record))
	}
}

func TestFlameChartCutsALongNameBetweenCharacters(t *testing.T) {
	head := strings.Repeat("x", flameChartMaxName-1)
	got, err := readFlame(flameParca(t, flameRecord(t, false,
		flameRow{parent: 0, thread: "1", cumulative: 1}, flameRow{parent: 1, name: head + "é", cumulative: 1})))
	if err != nil || len(got.Names) != 1 || got.Names[0] != head {
		t.Fatalf("a name whose last character crosses the limit: %d names, %v", len(got.Names), err)
	}
}

func TestFlameChartOfTooManyLanesIsRefused(t *testing.T) {
	var rows []flameRow
	for i := range flameChartMaxAllLanes + 1 {
		rows = append(rows, flameRow{parent: 0, thread: strconv.Itoa(i), cumulative: 1})
	}
	if _, err := readFlame(flameParca(t, flameRecord(t, false, rows...))); !errors.Is(err, ErrTooLarge) {
		t.Fatal(err)
	}
}

// A store that counted samples, or cut some, is never read as a range with no samples, nor drawn off the time axis.
func TestFlameChartDoesNotReadAsNoSamples(t *testing.T) {
	answerOf := func(record []byte, total, unit, trimmed string) *parcaFake {
		body, _ := json.Marshal(map[string]any{"total": total, "flamegraphArrow": map[string]any{"record": record, "unit": unit, "trimmed": trimmed}})
		return newParca(t, says(string(body)))
	}
	stack := func(at int64) []byte {
		return flameRecord(t, false, flameRow{parent: 0, thread: "1", cumulative: 1}, flameRow{parent: 1, name: "main", at: at, cumulative: 1})
	}
	// a timestamp in milliseconds where nanoseconds are read
	millis := flameStart.UnixMilli() - flameStart.UnixNano()
	for name, c := range map[string]struct {
		f    *parcaFake
		says string
	}{
		"samples and no record":      {answerOf(nil, "123456789", "nanoseconds", "0"), "sent no flame chart rows"},
		"samples and only the root":  {answerOf(flameRecord(t, false), "123456789", "nanoseconds", "0"), "sent no flame chart rows"},
		"lanes with no bar":          {answerOf(flameRecord(t, false, flameRow{parent: 0, thread: "1"}, flameRow{parent: 1, name: "main"}), "5", "nanoseconds", "0"), "sent no flame chart rows"},
		"times in milliseconds":      {answerOf(stack(millis), "1", "nanoseconds", "0"), "outside the range"},
		"a time hours after":         {answerOf(stack((2 * time.Hour).Nanoseconds()), "1", "nanoseconds", "0"), "outside the range"},
		"amounts that are not nanos": {answerOf(stack(0), "1", "count", "0"), "not in nanoseconds"},
	} {
		if _, err := readFlame(c.f); !errors.Is(err, errParcaShape) || !strings.Contains(err.Error(), c.says) {
			t.Errorf("%s: %v", name, err)
		}
	}
	for name, f := range map[string]*parcaFake{"with rows": answerOf(stack(0), "1", "nanoseconds", "940"), "without": answerOf(nil, "0", "nanoseconds", "940")} {
		if got, err := readFlame(f); err != nil || !got.Truncated || !got.Trimmed {
			t.Errorf("trimmed %s: truncated %v, %v", name, got.Truncated, err)
		}
	}
	// a sample at either end of the range, or a moment past it, is of the range
	for _, at := range []int64{-int64(time.Second), (10*time.Minute + time.Second).Nanoseconds()} {
		if _, err := readFlame(answerOf(stack(at), "1", "nanoseconds", "0")); err != nil {
			t.Errorf("at %d: %v", at, err)
		}
	}
}

// Parca Agent sends CPU as a count of samples, which Parca answers multiplied by their period, in nanoseconds.
func TestFlameChartReadsAgentCPUSamples(t *testing.T) {
	f := flameParca(t, flameRecord(t, false, movingThread...))
	got, err := f.s.FlameChart(context.Background(), c1, Filter{Type: parcaCPU, Pod: "web-0"}, flameStart, flameEnd)
	if err != nil || len(got.Bars) != 5 || got.Units != "nanoseconds" {
		t.Fatalf("%+v %v", got, err)
	}
}

func TestFlameChartLeavesOutOnlyTheBarsOffTheRange(t *testing.T) {
	rows := []flameRow{{parent: 0, thread: "1", cumulative: 1001}}
	for i := range 1000 {
		rows = append(rows, flameRow{parent: 1, name: "main", at: int64(i), cumulative: 1})
	}
	rows = append(rows, flameRow{parent: 1, name: "late", at: (2 * time.Hour).Nanoseconds(), cumulative: 1})
	got, err := readFlame(flameParca(t, flameRecord(t, false, rows...)))
	body, _ := json.Marshal(got)
	if err != nil || len(got.Bars) != 1000 || !got.Truncated || !strings.Contains(string(body), `"barsOutside":1,`) || slices.Contains(got.Names, "late") {
		t.Fatalf("%d bars, %v, %.300s", len(got.Bars), err, body)
	}
}

// Samples written with their profile's time, not their own, put stacks of one thread on one moment: no time axis can
// be drawn of them.
func TestFlameChartRefusesStacksOfOneMoment(t *testing.T) {
	record := flameRecord(t, false, flameRow{parent: 0, thread: "1", cumulative: 10},
		flameRow{parent: 1, name: "a", cumulative: 9}, flameRow{parent: 1, name: "b", cumulative: 1})
	for name, f := range map[string]*parcaFake{
		"two stacks": flameParca(t, record),
		"Parca refuses": newParca(t, func(string, url.Values) parcaAnswer {
			return parcaAnswer{http.StatusInternalServerError, `{"code":13,"message":"multiple samples for the same timestamp is not allowed: 1"}`}
		}),
	} {
		if _, err := readFlame(f); !errors.Is(err, errParcaShape) || !strings.Contains(err.Error(), "cannot make a flame chart") {
			t.Errorf("%s: %v", name, err)
		}
	}
}
