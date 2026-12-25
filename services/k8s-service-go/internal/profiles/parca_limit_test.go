package profiles

import (
	"context"
	"errors"
	"os"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
	"unsafe"
)

// filled is head, item n times with commas between, and tail.
func filled(head, item string, n int, tail string) string {
	return head + strings.TrimSuffix(strings.Repeat(item+",", n), ",") + tail
}

// nearBodyLimit is filled with as many items as fit under maxBody.
func nearBodyLimit(head, item, tail string) string {
	return filled(head, item, (maxBody-len(head)-len(tail))/(len(item)+1), tail)
}

const (
	// one node and one series as the gateway writes them, every member present
	parcaGatewayNode   = `{"meta":{"location":null,"mapping":null,"function":null,"line":null,"locationIndex":1,"lineIndex":0},"cumulative":"1","diff":"0","children":[]}`
	parcaGatewaySeries = `{"labelset":{"labels":[{"name":"cluster","value":"own-value"},{"name":"namespace","value":"shop"},{"name":"pod","value":"api-0000000000"},{"name":"node","value":"ip-10-0-0-1"}]},"samples":[{"timestamp":"2027-01-02T02:00:00Z","value":"30","valuePerSecond":30,"duration":"0"}],"periodType":{"type":"space","unit":"bytes"},"sampleType":{"type":"inuse_space","unit":"bytes"}}`
	parcaGraphHead     = `{"flamegraph":{"unit":"nanoseconds","stringTable":["","main"],"function":[{"nameStringIndex":1}],"locations":[{"lines":[{"functionIndex":1}]}],"root":{"cumulative":"9999999","children":[`
	parcaGraphTail     = `]}}}`
)

func TestParcaMarksAreCountedOutsideStrings(t *testing.T) {
	for _, c := range []struct {
		body  string
		marks int
	}{
		{``, 0},
		{`{}`, 1},
		{`[1,2,3]`, 2},
		{`{"a":[{},{}]}`, 4},
		{`{"a,{":"b,{c"}`, 1},
		{`{"a":"\",{","b":1}`, 2},
		{`{"a":"\\","b":1}`, 2},
		// broken ones are counted as far as they go
		{`{"a":",,,`, 1},
		{`{"a":"\`, 1},
	} {
		if overMarks([]byte(c.body), c.marks) || c.marks > 0 && !overMarks([]byte(c.body), c.marks-1) {
			t.Errorf("%s: not %d marks", c.body, c.marks)
		}
	}
}

// labelNames of n empty names has n marks: the object's and the commas between.
func TestParcaAnswerIsReadUpToTheMarkLimit(t *testing.T) {
	read := func(n int) ([]string, bool, error) {
		f := newParca(t, says(filled(`{"labelNames":[`, `""`, n, `]}`)))
		return f.s.LabelsOfType(context.Background(), c1, parcaMemory, "", parcaStart, parcaEnd)
	}
	for _, n := range []int{maxMarks - 1, maxMarks} {
		if names, cut, err := read(n); err != nil || len(names) != maxListValues || !cut {
			t.Fatalf("%d: %d names, cut %v, %v", n, len(names), cut, err)
		}
	}
	if names, _, err := read(maxMarks + 1); !errors.Is(err, ErrTooLarge) || names != nil {
		t.Fatalf("past the limit: %d names, %v", len(names), err)
	}

	// what a name holds is not counted
	f := newParca(t, says(`{"labelNames":["`+strings.Repeat(",{", maxMarks)+`"]}`))
	if names, _, err := f.s.LabelsOfType(context.Background(), c1, parcaMemory, "", parcaStart, parcaEnd); err != nil || len(names) != 1 {
		t.Fatalf("%d names, %v", len(names), err)
	}
}

func TestParcaAnswerFullOfEmptyObjectsIsTooLarge(t *testing.T) {
	ctx := context.Background()
	n := maxMarks
	for name, c := range map[string]struct {
		body string
		read func(s *Store) error
	}{
		"label names": {filled(`{"labelNames":[`, `{}`, n, `]}`), func(s *Store) error {
			_, _, err := s.LabelsOfType(ctx, c1, parcaMemory, "", parcaStart, parcaEnd)
			return err
		}},
		"label values": {filled(`{"series":[`, `{}`, n, `]}`), func(s *Store) error {
			_, _, err := s.LabelsOfType(ctx, c1, parcaMemory, "pod", parcaStart, parcaEnd)
			return err
		}},
		"a split": {filled(`{"series":[`, `null`, n+1, `]}`), func(s *Store) error {
			_, err := s.Series(ctx, c1, Filter{Type: parcaCPU}, "pod", parcaStart, parcaEnd)
			return err
		}},
		"nodes": {filled(parcaGraphHead, `{}`, n, parcaGraphTail), func(s *Store) error {
			_, err := s.Render(ctx, c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd)
			return err
		}},
		"locations": {filled(`{"flamegraph":{"root":{"cumulative":"1"},"locations":[`, `{}`, n, `]}}`), func(s *Store) error {
			_, err := s.Top(ctx, c1, Filter{Type: parcaCPU}, parcaStart, parcaEnd, 5)
			return err
		}},
		"types": {filled(`{"types":[`, `{}`, parcaMaxTypeMarks, `]}`), func(s *Store) error {
			_, err := s.Types(ctx, c1, parcaStart, parcaEnd)
			return err
		}},
	} {
		f := newParca(t, says(c.body))
		// asked once: the store is not asked again for a smaller answer
		if err := c.read(f.s); !errors.Is(err, ErrTooLarge) || len(f.asked) != 1 {
			t.Errorf("%s: %v, asked %q", name, err, f.paths())
		}
	}
}

func TestParcaBrokenAnswerIsNotTooLarge(t *testing.T) {
	for _, body := range []string{``, `{`, `{"labelNames":[`, `{"labelNames":["a\`, `{"labelNames":[{},{}`} {
		f := newParca(t, says(body))
		if _, _, err := f.s.LabelsOfType(context.Background(), c1, parcaMemory, "", parcaStart, parcaEnd); err == nil || errors.Is(err, ErrTooLarge) {
			t.Errorf("%q: %v", body, err)
		}
	}
}

// The limits leave room for the store's own shapes at any size maxBody lets through.
func TestParcaGatewayAnswersOfTheBodyLimitAreUnderTheMarkLimit(t *testing.T) {
	compactNode := `{"meta":{"locationIndex":1},"cumulative":"1"}`
	for name, body := range map[string]string{
		"nodes":         nearBodyLimit(parcaGraphHead, parcaGatewayNode, parcaGraphTail),
		"compact nodes": nearBodyLimit(parcaGraphHead, compactNode, parcaGraphTail),
		"series":        nearBodyLimit(`{"series":[`, parcaGatewaySeries, `]}`),
	} {
		if len(body) > maxBody || len(body) < maxBody-1024 || overMarks([]byte(body), maxMarks) {
			t.Errorf("%s: %d bytes", name, len(body))
		}
	}

	f := newParca(t, says(nearBodyLimit(`{"series":[`, parcaGatewaySeries, `]}`)))
	values, cut, err := f.s.LabelsOfType(context.Background(), c1, parcaMemory, "pod", parcaStart, parcaEnd)
	if err != nil || cut || len(values) != 1 || values[0] != "api-0000000000" {
		t.Fatalf("%v %v %v", values, cut, err)
	}
}

// The limit keeps the rows of one answer small, and a refusal comes before anything is decoded.
func TestParcaLimitHoldsWhatDecodingBuilds(t *testing.T) {
	if n := unsafe.Sizeof(parcaSeries{}) * maxMarks; n > 128<<20 {
		t.Fatalf("the rows of one answer may take %d MiB", n>>20)
	}
	body := []byte(filled(`{"series":[`, `{}`, maxMarks, `]}`))
	var before, after runtime.MemStats
	var out []parcaSeries
	runtime.ReadMemStats(&before)
	err := field(body, "series", &out)
	runtime.ReadMemStats(&after)
	if got := after.TotalAlloc - before.TotalAlloc; !errors.Is(err, ErrTooLarge) || got > 1<<20 {
		t.Fatalf("%v, %d bytes allocated", err, got)
	}
}

func TestParcaTypeNoReadCanNameIsNotListed(t *testing.T) {
	// :a:b:c:d is 8 bytes after the name, :delta 6 more
	typ := func(name int, more string) string {
		return `{"name":"` + strings.Repeat("n", name) + `","sampleType":"a","sampleUnit":"b","periodType":"c","periodUnit":"d"` + more + `}`
	}
	list := []string{typ(maxTypeID-8, ""), typ(maxTypeID-7, ""), typ(maxTypeID-14, `,"delta":true`), typ(maxTypeID-13, `,"delta":true`)}
	f := newParca(t, says(`{"types":[`+strings.Join(list, ",")+`]}`))
	got, err := f.s.Types(context.Background(), c1, parcaStart, parcaEnd)
	if err != nil || len(got) != 2 {
		t.Fatalf("%d types, %v", len(got), err)
	}
	for _, typ := range got {
		if len(typ.ID) != maxTypeID || parcaType(typ.ID) != nil {
			t.Errorf("%d bytes: %v", len(typ.ID), parcaType(typ.ID))
		}
	}

	// a list of only such names is still a list
	f = newParca(t, says(`{"types":[`+typ(maxTypeID, "")+`]}`))
	if got, err := f.s.Types(context.Background(), c1, parcaStart, parcaEnd); err != nil || len(got) != 0 {
		t.Fatalf("%d types, %v", len(got), err)
	}
}

// PARCA_MEMORY=1 logs the heap the heaviest answers take; it asserts no number.
func TestParcaDecodeMemory(t *testing.T) {
	if os.Getenv("PARCA_MEMORY") != "1" {
		t.Skip("set PARCA_MEMORY=1 to measure")
	}
	peak := func(run func()) uint64 {
		runtime.GC()
		var m runtime.MemStats
		runtime.ReadMemStats(&m)
		base := m.HeapAlloc
		var most atomic.Uint64
		stop, done := make(chan struct{}), make(chan struct{})
		go func() {
			defer close(done)
			for {
				select {
				case <-stop:
					return
				default:
				}
				var m runtime.MemStats
				runtime.ReadMemStats(&m)
				if m.HeapAlloc > most.Load() {
					most.Store(m.HeapAlloc)
				}
				time.Sleep(2 * time.Millisecond)
			}
		}()
		run()
		close(stop)
		<-done
		return (most.Load() - min(base, most.Load())) >> 20
	}
	// padded to maxBody with a string, which costs bytes and no marks
	padded := func(head, item string, n int) string {
		body := filled(head, item, n, `],"unit":"`)
		return body + strings.Repeat("x", max(0, maxBody-len(body)-2)) + `"}`
	}
	ctx := context.Background()
	values := func(s *Store) error {
		_, _, err := s.LabelsOfType(ctx, c1, parcaMemory, "pod", parcaStart, parcaEnd)
		return err
	}
	types := func(s *Store) error {
		_, err := s.Types(ctx, c1, parcaStart, parcaEnd)
		return err
	}
	for _, c := range []struct {
		name, body string
		read       func(s *Store) error
	}{
		{"{} series under the limit", padded(`{"series":[`, `{}`, maxMarks/2-1), values},
		{"null series under the limit", padded(`{"series":[`, `null`, maxMarks-1), values},
		{"{} series of the body limit", nearBodyLimit(`{"series":[`, `{}`, `]}`), values},
		{"gateway series of the body limit", nearBodyLimit(`{"series":[`, parcaGatewaySeries, `]}`), values},
		{"null types under the limit", padded(`{"types":[`, `null`, parcaMaxTypeMarks-1), types},
	} {
		f := newParca(t, says(c.body))
		f.s.registered.Timeout = time.Minute
		var err error
		start := time.Now()
		heap := peak(func() { err = c.read(f.s) })
		t.Logf("%-34s | body %.1f MiB | heap %d MiB | %s | %v", c.name, float64(len(c.body))/(1<<20), heap, time.Since(start).Round(time.Millisecond), err)
	}
}
