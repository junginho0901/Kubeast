package profiles

import (
	"cmp"
	"maps"
	"slices"
	"time"
)

// A flame chart that cannot hold every bar adds up, lane by lane, the time each stack ran within each step of the
// range, and draws every step as a small flame graph. The time of a depth stays that of the store's bars.

// flameFrame is a frame of the record: the row of its parent, its lane in the answer, and its time from the range's
// start.
type flameFrame struct {
	parent        int
	lane, depth   int32
	start, length int64
}

// flameRowAt is row i as a frame, and whether it is a bar; the zero frame and false for a row that is neither.
type flameRowAt func(i int) (flameFrame, bool)

// flamePath is a stack of a lane: up is the path of its caller, or -1 less the lane for an outermost call.
type flamePath struct {
	up, lane, depth int32
	name            int64
}

type flameMerge struct {
	rows  int
	row   flameRowAt
	paths []flamePath
	// of is the path of a row, -1 for none
	of []int32
	// limit is the depth the paths stop above; length the time of the bars above it
	limit  int32
	length float64
}

// flameStacks finds the stacks of the rows, parents before their children. Past flameChartMaxBars stacks the deepest
// level goes; nil where the outermost calls alone pass it.
func flameStacks(n int, row flameRowAt, nameAt func(int) (int64, error)) (*flameMerge, error) {
	m := &flameMerge{rows: n, row: row, of: make([]int32, n), limit: int32(min(n, 1<<30))}
	type key struct {
		up   int32
		name int64
	}
	ids := map[key]int32{}
	var perDepth []int
	held := 0
	for i := range n {
		m.of[i] = -1
		f, shown := row(i)
		if f == (flameFrame{}) || f.depth >= m.limit {
			continue
		}
		up := -1 - f.lane
		if f.depth > 0 {
			if up = m.of[f.parent]; up < 0 {
				continue
			}
		}
		name, err := nameAt(i)
		if err != nil {
			return nil, err
		}
		k := key{up, name}
		id, seen := ids[k]
		if !seen {
			id = int32(len(m.paths))
			ids[k] = id
			m.paths = append(m.paths, flamePath{up, f.lane, f.depth, name})
			for len(perDepth) <= int(f.depth) {
				perDepth = append(perDepth, 0)
			}
			perDepth[f.depth]++
			for held++; held > flameChartMaxBars; {
				if len(perDepth) == 1 {
					return nil, nil
				}
				held -= perDepth[len(perDepth)-1]
				perDepth = perDepth[:len(perDepth)-1]
				m.limit = int32(len(perDepth))
			}
		}
		m.of[i] = id
		if shown && f.depth < m.limit {
			m.length += float64(f.length)
		}
	}
	return m, nil
}

// atStep is the bars of the paths added up in steps of w over a range of span. Past flameMaxPieces parts, or past
// flameChartMaxBars bars, it gives nothing; with drop, the deepest levels go instead of the latter.
func (m *flameMerge) atStep(w, span time.Duration, drop bool) ([][5]int64, bool) {
	// a bar is split in at least as many parts as steps fit into it
	if m.length/float64(w) > flameMaxPieces {
		return nil, false
	}
	step, last := int64(w), int64((span+w-1)/w)-1
	// sums[depth] holds the time of a path in a step
	var sums []map[[2]int64]int64
	limit, held, pieces := m.limit, 0, 0
	for i := range m.rows {
		p := m.of[i]
		if p < 0 || m.paths[p].depth >= limit {
			continue
		}
		f, shown := m.row(i)
		if !shown {
			continue
		}
		d := int(m.paths[p].depth)
		for at, end := f.start, f.start+f.length; at < end; {
			k := min(max(at/step, 0), last)
			next := end
			if k < last {
				next = min(end, (k+1)*step)
			}
			if pieces++; pieces > flameMaxPieces {
				return nil, false
			}
			for len(sums) <= d {
				sums = append(sums, map[[2]int64]int64{})
			}
			key := [2]int64{k, int64(p)}
			if _, ok := sums[d][key]; !ok {
				held++
			}
			sums[d][key] += next - at
			at = next
			if held <= flameChartMaxBars {
				continue
			}
			if !drop {
				return nil, false
			}
			for held > flameChartMaxBars && len(sums) > 1 {
				held -= len(sums[len(sums)-1])
				sums = sums[:len(sums)-1]
				limit = int32(len(sums))
			}
			if held > flameChartMaxBars {
				return nil, false
			}
			if int32(d) >= limit {
				break
			}
		}
	}
	// the outermost calls are laid from their step's start, callees from their caller's, side by side
	bars := make([][5]int64, 0, held)
	next := make(map[[2]int64]int64, held)
	for _, level := range sums {
		for _, key := range slices.SortedFunc(maps.Keys(level), func(a, b [2]int64) int {
			return cmp.Or(cmp.Compare(a[0], b[0]), cmp.Compare(a[1], b[1]))
		}) {
			k, p := key[0], m.paths[key[1]]
			up := [2]int64{k, int64(p.up)}
			at, ok := next[up]
			if !ok {
				at = k * step
			}
			next[up] = at + level[key]
			next[key] = at
			// the screen tells a bar's step by its start
			start := min(at, min((k+1)*step, int64(span))-1)
			bars = append(bars, [5]int64{int64(p.lane), int64(p.depth), start, level[key], p.name})
		}
	}
	return bars, true
}

// flameInSteps is head with the bars added up in the narrowest step whose answer holds them all, or else in the widest,
// with its deepest levels left out; false where no step can be answered. exact has the lanes and names, perDepth counts
// the store's bars.
func flameInSteps(n int, row flameRowAt, nameAt func(int) (int64, error), span time.Duration, head FlameChart,
	exact *flameBars, perDepth []int) (FlameChart, bool, error) {
	var steps []time.Duration
	for _, w := range flameSteps {
		if w*180 >= span && w*10 <= span {
			steps = append(steps, w)
		}
	}
	if len(steps) == 0 {
		return head, false, nil
	}
	m, err := flameStacks(n, row, nameAt)
	if m == nil {
		return head, false, err
	}
	total := 0
	for _, c := range perDepth {
		total += c
	}
	for i, w := range steps {
		widest := i == len(steps)-1
		bars, ok := m.atStep(w, span, widest)
		if !ok {
			continue
		}
		all := len(bars)
		c := *exact
		// deeper and LevelsCut are at their most while the answer's size is measured
		c.bars, c.deeper = bars, total
		out := head
		out.StepMs, out.LevelsCut = w.Milliseconds(), len(perDepth)
		levels, err := c.cut(&out)
		if err != nil || len(out.Bars) < all && !widest {
			continue
		}
		out.LevelsCut, out.BarsCut = max(len(perDepth)-levels, 0), 0
		for _, c := range perDepth[min(levels, len(perDepth)):] {
			out.BarsCut += c
		}
		out.Truncated = out.LevelsCut > 0 || out.LanesCut > 0 || out.Trimmed || out.BarsOutside > 0
		return out, true, nil
	}
	return head, false, nil
}
