package profiles

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

func readFlameOver(f *parcaFake, span time.Duration) (FlameChart, error) {
	return f.s.FlameChart(context.Background(), c1, Filter{Type: flameType, Pod: "web-0"}, flameStart, flameStart.Add(span))
}

// levelSums is the time of every depth, of the rows of a record that are frames or of the bars of an answer.
func levelSums(bars [][5]int64) map[int64]int64 {
	out := map[int64]int64{}
	for _, b := range bars {
		out[b[1]] += b[3]
	}
	return out
}

// An answer that holds every bar is the same to the byte as before bars were ever added up: the sums are of the
// answers the release before wrote.
func TestFlameChartThatFitsIsAsItWas(t *testing.T) {
	var many []flameRow
	for lane := range 3 {
		label := len(many) + 1
		many = append(many, flameRow{parent: 0, thread: strconv.Itoa(lane), cumulative: 2400})
		for i := range 800 {
			top := len(many) + 1
			many = append(many, flameRow{parent: label, name: "main", at: int64(i) * 100_000_000, cumulative: 3},
				flameRow{parent: top, name: "f" + strconv.Itoa(i%7), at: int64(i) * 100_000_000, cumulative: 2},
				flameRow{parent: top + 1, at: int64(i) * 100_000_000, cumulative: 1})
		}
	}
	many = append(many, flameRow{parent: 1, name: "late", at: (2 * time.Hour).Nanoseconds(), cumulative: 1})
	for name, c := range map[string]struct {
		rows []flameRow
		sum  string
	}{"moving thread": {movingThread, "24195a5c9bbbce2811785581a943f3052f2d5b0441cdb7d9d0a211cefe12c9d3"}, "7,200 bars": {many, "b185417a8f4080635c2d110ee7a261e222e158d2dc95426a03e5b759ffb44108"}} {
		got, err := readFlame(flameParca(t, flameRecord(t, false, c.rows...)))
		if err != nil {
			t.Fatal(err)
		}
		body, _ := json.Marshal(got)
		if sum := fmt.Sprintf("%x", sha256.Sum256(body)); sum != c.sum || strings.Contains(string(body), "stepMs") || strings.Contains(string(body), "levelsCut") {
			t.Errorf("%s: %d bytes, %s, cut %d", name, len(body), sum, got.BarsCut)
		}
	}
}

// laneSums is the time of every lane and depth.
func laneSums(bars [][5]int64) map[[2]int64]int64 {
	out := map[[2]int64]int64{}
	for _, b := range bars {
		out[[2]int64{b[0], b[1]}] += b[3]
	}
	return out
}

// Five threads over 13 minutes, each an eighth busy in two branches of 12 frames: the answer holds every level by
// adding up each lane's time in steps, to the nanosecond.
func TestFlameChartAddsUpInStepsWhatDoesNotFit(t *testing.T) {
	const span, sample, depth = 13 * time.Minute, 52_600_000, 12
	var rows []flameRow
	var frames [][5]int64
	for lane := range 5 {
		label := len(rows) + 1
		rows = append(rows, flameRow{parent: 0, thread: strconv.Itoa(lane), cumulative: int64(1779-lane) * sample})
		for i := range 1779 - lane {
			parent, at := label, int64(i)*438_000_000+int64(lane)
			for d := range depth {
				name := "goexit"
				if d > 0 {
					name = strconv.Itoa(i%2) + "." + strconv.Itoa(d)
				}
				rows = append(rows, flameRow{parent: parent, name: name, at: at, cumulative: sample})
				frames = append(frames, [5]int64{int64(lane), int64(d), at, sample})
				parent = len(rows)
			}
		}
	}
	f := flameParca(t, flameRecord(t, false, rows...))
	got, err := readFlameOver(f, span)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(got)
	if got.StepMs == 0 || got.LevelsCut != 0 || got.BarsCut != 0 || got.Truncated || len(body) > flameChartMaxBytes || len(f.asked) != 1 {
		t.Fatalf("step %d, levels cut %d, bars cut %d, %d bytes, asked %d", got.StepMs, got.LevelsCut, got.BarsCut, len(body), len(f.asked))
	}
	// each lane keeps its own time: the lanes are in the order of their samples here
	want, sums := laneSums(frames), laneSums(got.Bars)
	if len(sums) != 5*depth || fmt.Sprint(sums) != fmt.Sprint(want) {
		t.Fatalf("lanes and levels add up to %v, want %v", sums, want)
	}
	step := got.StepMs * int64(time.Millisecond)
	cells := map[[2]int64]int64{}
	for _, b := range got.Bars {
		if b[2] < 0 || b[2] >= span.Nanoseconds() {
			t.Fatalf("bar %v starts outside the range", b)
		}
		if b[1] == 0 {
			cells[[2]int64{b[0], b[2] / step}] += b[3]
		}
	}
	for cell, v := range cells {
		if v > step {
			t.Fatalf("lane and step %v hold %d ns of a step of %d", cell, v, step)
		}
	}
	// the bars of a lane and depth in a step lie side by side, and each callee under a bar of the level above
	rows1 := map[[3]int64][][5]int64{}
	for _, b := range got.Bars {
		at := [3]int64{b[0], b[1], b[2] / step}
		for _, o := range rows1[at] {
			if b[2] < o[2]+o[3] && o[2] < b[2]+b[3] {
				t.Fatalf("bars %v and %v are drawn over each other", o, b)
			}
		}
		rows1[at] = append(rows1[at], b)
	}
	for _, b := range got.Bars {
		if b[1] > 0 && !slices.ContainsFunc(rows1[[3]int64{b[0], b[1] - 1, b[2] / step}], func(p [5]int64) bool { return p[2] <= b[2] && b[2]+b[3] <= p[2]+p[3] }) {
			t.Fatalf("bar %v is under no bar of the level above", b)
		}
	}
}

// A bar over the edge of a step is split there, and its child with it.
func TestFlameStepsSplitABarAtTheEdge(t *testing.T) {
	sec := int64(time.Second)
	rows := [][3]int64{{-1, 3 * sec, 9 * sec}, {0, 4 * sec, 7 * sec}}
	m, err := flameStacks(2, func(i int) (flameFrame, bool) {
		return flameFrame{parent: int(rows[i][0]), depth: int32(i), start: rows[i][1], length: rows[i][2]}, true
	}, func(int) (int64, error) { return 0, nil })
	if m == nil || err != nil {
		t.Fatal("no merge", err)
	}
	bars, ok := m.atStep(5*time.Second, time.Minute, false)
	want := [][5]int64{{0, 0, 0, 2 * sec, 0}, {0, 0, 5 * sec, 5 * sec, 0}, {0, 0, 10 * sec, 2 * sec, 0},
		{0, 1, 0, 1 * sec, 0}, {0, 1, 5 * sec, 5 * sec, 0}, {0, 1, 10 * sec, 1 * sec, 0}}
	if !ok || !slices.Equal(bars, want) {
		t.Fatalf("%v %v", ok, bars)
	}
}

// A call that lasts the whole range fills every step, not the first.
func TestFlameStepsOfALongCallFillEveryStep(t *testing.T) {
	const span, n = 15 * time.Minute, 30_000
	each := span.Nanoseconds() / n
	rows := []flameRow{{parent: 0, thread: "1", cumulative: span.Nanoseconds()}, {parent: 1, name: "main", cumulative: span.Nanoseconds()}}
	for i := range n {
		rows = append(rows, flameRow{parent: 2, name: strconv.Itoa(i % 2), at: int64(i) * each, cumulative: each})
	}
	got, err := readFlameOver(flameParca(t, flameRecord(t, false, rows...)), span)
	if err != nil || got.StepMs != 5000 {
		t.Fatalf("step %d, %v", got.StepMs, err)
	}
	cells := map[[2]int64]int64{}
	for _, b := range got.Bars {
		cells[[2]int64{b[1], b[2] / (5 * time.Second).Nanoseconds()}] += b[3]
	}
	if len(cells) != 2*180 {
		t.Fatalf("%d cells", len(cells))
	}
	for cell, v := range cells {
		if v != (5 * time.Second).Nanoseconds() {
			t.Fatalf("depth and step %v hold %d", cell, v)
		}
	}
}

func flameSame(n int, name func(i int) string, at func(i int) int64) []flameRow {
	rows := []flameRow{{parent: 0, thread: "1", cumulative: int64(n)}}
	for i := range n {
		rows = append(rows, flameRow{parent: 1, name: name(i), at: at(i), cumulative: 1})
	}
	return rows
}

func TestFlameStepsOfOneNameAreOneBar(t *testing.T) {
	for _, n := range []int{17_100, 25_000} {
		got, err := readFlame(flameParca(t, flameRecord(t, false, flameSame(n, func(int) string { return "main" }, func(i int) int64 { return int64(i) })...)))
		if err != nil || got.StepMs != 5000 || len(got.Bars) != 1 || got.Bars[0][3] != int64(n) || got.Truncated {
			t.Fatalf("%d: step %d, bars %v, %v", n, got.StepMs, got.Bars[:min(len(got.Bars), 3)], err)
		}
	}
}

// The first and the last step take the samples a moment outside the range.
func TestFlameStepsKeepTheSamplesAtTheEnds(t *testing.T) {
	const n, span = 25_000, 10 * time.Minute
	got, err := readFlame(flameParca(t, flameRecord(t, false, flameSame(n, func(int) string { return "main" }, func(i int) int64 {
		switch i {
		case 0:
			return -time.Second.Nanoseconds()
		case n - 1:
			return (span + time.Second).Nanoseconds()
		}
		return int64(i)
	})...)))
	last := span.Nanoseconds() - 1
	if err != nil || len(got.Bars) != 2 || got.Bars[0][2] != 0 || got.Bars[0][3] != n-1 || got.Bars[1][3] != 1 || got.Bars[1][2] > last || got.Bars[1][2] < (span-5*time.Second).Nanoseconds() {
		t.Fatalf("%v %v", got.Bars, err)
	}
}

func TestFlameStepsDoNotHideStacksOfOneMoment(t *testing.T) {
	rows := flameSame(30_000, func(int) string { return "main" }, func(i int) int64 { return int64(i / 2) })
	if _, err := readFlame(flameParca(t, flameRecord(t, false, rows...))); !errors.Is(err, errFlameMoment) {
		t.Fatal(err)
	}
}

// Where even the widest step holds too many, the deepest levels go, and the answer says how many of them and of the
// store's bars.
func TestFlameStepsDropTheDeepestLevels(t *testing.T) {
	const names = 3000
	rows := []flameRow{{parent: 0, thread: "1", cumulative: 30_000}}
	for i := range 30_000 {
		top := len(rows) + 1
		rows = append(rows, flameRow{parent: 1, name: "main", at: int64(i) * 20_000_000, cumulative: 2},
			flameRow{parent: top, name: strings.Repeat("x", 300) + strconv.Itoa(i%names), at: int64(i) * 20_000_000, cumulative: 1})
	}
	got, err := readFlame(flameParca(t, flameRecord(t, false, rows...)))
	body, _ := json.Marshal(got)
	if err != nil || got.StepMs != 60_000 || got.LevelsCut != 1 || got.BarsCut != 30_000 || !got.Truncated || len(body) > flameChartMaxBytes {
		t.Fatalf("step %d, levels cut %d, bars cut %d, %d bytes, %v", got.StepMs, got.LevelsCut, got.BarsCut, len(body), err)
	}
}

// Samples whose values overlap in time add up to more than their step holds: the time is kept, not cut to the step.
func TestFlameStepsKeepTheTimeOfSamplesThatOverlap(t *testing.T) {
	const n, each = 30_000, 200 * int64(time.Millisecond)
	// flameSame gives every row 1 ns
	rows := flameSame(n, func(int) string { return "main" }, func(i int) int64 { return int64(i) * 20_000_000 })
	for i := 1; i < len(rows); i++ {
		rows[i].cumulative = each
	}
	got, err := readFlame(flameParca(t, flameRecord(t, false, rows...)))
	var sum, most int64
	for _, b := range got.Bars {
		sum, most = sum+b[3], max(most, b[3])
	}
	if err != nil || got.StepMs != 5000 || sum != n*each || most <= (5*time.Second).Nanoseconds() {
		t.Fatalf("step %d, %d ns in all, %d in the longest bar, %v", got.StepMs, sum, most, err)
	}
}

// The parts bars split into and the stacks they make are both bounded.
func TestFlameStepsAreBounded(t *testing.T) {
	stacks := func(n int, depth int32, name func(int) int64) *flameMerge {
		m, err := flameStacks(n, func(i int) (flameFrame, bool) {
			return flameFrame{parent: i - 1, depth: min(depth, int32(i)), start: int64(i), length: (15 * time.Minute).Nanoseconds()}, true
		}, func(i int) (int64, error) { return name(i), nil })
		if err != nil {
			t.Fatal(err)
		}
		return m
	}
	// 23,000 bars of 15 minutes are over 4,000,000 parts of 5 s
	m := stacks(23_000, 0, func(int) int64 { return 0 })
	if _, ok := m.atStep(5*time.Second, 15*time.Minute, true); ok {
		t.Error("more parts than the bound were added up")
	}
	// outermost calls past the bound are no merge; callees past it go
	if m := stacks(flameChartMaxBars+1, 0, func(i int) int64 { return int64(i) }); m != nil {
		t.Errorf("%d outermost calls made %d stacks", flameChartMaxBars+1, len(m.paths))
	}
	if m := stacks(flameChartMaxBars+10, 1, func(i int) int64 { return int64(i) }); m == nil || m.limit != 1 {
		t.Errorf("callees past the bound: %+v", m != nil)
	}
}

// A total of 0 is no data, whatever columns the record of nothing has.
func TestFlameChartOfATotalOfNothing(t *testing.T) {
	fields, cols := flameColumns(t, false, nil)
	record := flameStream(t, fields[:5], cols[:5], 1)
	answer := func(total string) *parcaFake {
		body, _ := json.Marshal(map[string]any{"total": total, "flamegraphArrow": map[string]any{"record": record, "unit": "nanoseconds", "trimmed": "0"}})
		return newParca(t, says(string(body)))
	}
	if got, err := readFlame(answer("0")); err != nil || len(got.Lanes) != 0 || got.Truncated {
		t.Fatalf("%+v %v", got, err)
	}
	if _, err := readFlame(answer("5")); !errors.Is(err, errParcaShape) {
		t.Fatal(err)
	}
}

// The worst records the reader takes end soon, answered or refused. The times are logged.
func TestFlameChartWorstRecords(t *testing.T) {
	if testing.Short() {
		t.Skip("builds records of 400,000 rows")
	}
	const n = 400_000
	whole := []flameRow{{parent: 0, thread: "1", cumulative: 1}}
	chain := []flameRow{{parent: 0, thread: "1", cumulative: 1}}
	for i := range n {
		whole = append(whole, flameRow{parent: 1, name: "main", at: int64(i), cumulative: (15 * time.Minute).Nanoseconds()})
		chain = append(chain, flameRow{parent: i + 1, name: "main", at: int64(i), cumulative: (15 * time.Minute).Nanoseconds()})
	}
	// bars that split into almost the most parts a step takes
	pieces := flameSame(n, func(i int) string { return strconv.Itoa(i % 100) }, func(i int) int64 { return int64(i) })
	for i := 1; i < len(pieces); i++ {
		pieces[i].cumulative = (45 * time.Second).Nanoseconds()
	}
	for name, rows := range map[string][]flameRow{
		"every name its own":        flameSame(n, strconv.Itoa, func(i int) int64 { return int64(i) }),
		"every bar the whole range": whole,
		"one chain":                 chain,
		"4,000,000 parts":           pieces,
	} {
		f := flameParca(t, flameRecord(t, false, rows...))
		at := time.Now()
		got, err := readFlameOver(f, 15*time.Minute)
		took := time.Since(at)
		t.Logf("%s: %d bars, step %d, levels cut %d, %v, %v", name, len(got.Bars), got.StepMs, got.LevelsCut, took.Round(time.Millisecond), err)
		if err != nil && !errors.Is(err, ErrTooLarge) {
			t.Errorf("%s: %v", name, err)
		}
		if took > 10*time.Second {
			t.Errorf("%s took %v", name, took)
		}
	}
}
