package profiles

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"time"
)

// flamebearer is the flame graph of /pyroscope/render's "single" format: Names, and Levels, each a list of bars written
// four numbers a bar (offset from the end of the bar before it on the level, total, self, index into Names).
type flamebearer struct {
	Names    []string
	Levels   [][]int64
	NumTicks int64
	Units    string
}

func parseRender(body []byte) (flamebearer, error) {
	var in struct {
		Flamebearer struct {
			Names    []string  `json:"names"`
			Levels   [][]int64 `json:"levels"`
			NumTicks int64     `json:"numTicks"`
		} `json:"flamebearer"`
		Metadata struct {
			Units string `json:"units"`
		} `json:"metadata"`
	}
	if err := json.Unmarshal(body, &in); err != nil {
		return flamebearer{}, fmt.Errorf("profile store: unreadable answer: %w", err)
	}
	fb := flamebearer{Names: in.Flamebearer.Names, Levels: in.Flamebearer.Levels, NumTicks: in.Flamebearer.NumTicks, Units: in.Metadata.Units}
	for _, lv := range fb.Levels {
		if len(lv)%4 != 0 {
			return flamebearer{}, fmt.Errorf("profile store: a level of the flame graph is not whole bars")
		}
		for i := 3; i < len(lv); i += 4 {
			if lv[i] < 0 || lv[i] >= int64(len(fb.Names)) {
				return flamebearer{}, fmt.Errorf("profile store: a bar names a function that is not listed")
			}
		}
	}
	return fb, nil
}

// unitsOf is the unit of an answer's values. The type ID says it where the values are time or size: Pyroscope writes
// "samples" in its metadata for a CPU profile whose values are nanoseconds. A count keeps the metadata's word.
func unitsOf(typeID string, fb flamebearer) string {
	if u := unitOf(typeID); u != "" && u != "count" {
		return u
	}
	return fb.Units
}

// Function is one function of a profile's top list.
type Function struct {
	Name     string  `json:"name"`
	Self     int64   `json:"self"`
	SelfPct  float64 `json:"selfPercent"`
	Total    int64   `json:"total"`
	TotalPct float64 `json:"totalPercent"`
	// BeforeSelfPct is the function's self share in the window one compare_before earlier; set only on a compared read
	// whose earlier window held a profile (0 there means the function was not in it).
	BeforeSelfPct *float64 `json:"before_self_pct,omitempty"`
}

// TopResult is the functions that hold the most of a profile, worked out by code.
type TopResult struct {
	Type      string     `json:"type"`
	Units     string     `json:"units,omitempty"`
	Total     int64      `json:"total"`
	Functions []Function `json:"functions"`
	// Functions in the profile past Limit.
	More           int    `json:"more,omitempty"`
	EffectiveQuery string `json:"effectiveQuery"`
	// BeforeEmpty is set on a compared read whose earlier window held no profile, so no function carries before_self_pct.
	BeforeEmpty bool `json:"before_empty,omitempty"`
}

// topOf sums each function's self over its bars and its total over its bars that no bar of the same function stands
// above (so a recursion counts once), and keeps the limit largest by self, then total, then name.
func topOf(fb flamebearer, limit int) (funcs []Function, more int) {
	type bar struct {
		x, total int64
		name     int64
		parent   int
	}
	var all []bar
	var prev []int // indexes into all of the level above
	self := map[int64]int64{}
	total := map[int64]int64{}
	for _, lv := range fb.Levels {
		var cur []int
		var end int64
		pi := 0
		for i := 0; i+3 < len(lv); i += 4 {
			x := end + lv[i]
			b := bar{x: x, total: lv[i+1], name: lv[i+3], parent: -1}
			end = x + b.total
			for pi < len(prev) && all[prev[pi]].x+all[prev[pi]].total <= x {
				pi++
			}
			if pi < len(prev) {
				b.parent = prev[pi]
			}
			all = append(all, b)
			cur = append(cur, len(all)-1)
			self[b.name] += lv[i+2]
			counted := true
			for p := b.parent; p >= 0; p = all[p].parent {
				if all[p].name == b.name {
					counted = false
					break
				}
			}
			if counted {
				total[b.name] += b.total
			}
		}
		prev = cur
	}
	for name, s := range self {
		funcs = append(funcs, Function{Name: fb.Names[name], Self: s, Total: total[name]})
	}
	sort.Slice(funcs, func(i, j int) bool {
		a, b := funcs[i], funcs[j]
		if a.Self != b.Self {
			return a.Self > b.Self
		}
		if a.Total != b.Total {
			return a.Total > b.Total
		}
		return a.Name < b.Name
	})
	if limit > 0 && len(funcs) > limit {
		more = len(funcs) - limit
		funcs = funcs[:limit]
	}
	return funcs, more
}

func pct(v, whole int64) float64 {
	if whole <= 0 {
		return 0
	}
	return float64(int64(float64(v)/float64(whole)*10000+0.5)) / 100
}

// Top reads the profile of the filter over a range and answers its limit largest functions by self.
func (s *Store) Top(ctx context.Context, sc Scope, f Filter, start, end time.Time, limit int) (TopResult, error) {
	if limit < 1 || limit > 50 {
		limit = 10
	}
	fb, _, query, err := s.fetch(ctx, sc, f, start, end, true)
	res := TopResult{Type: f.Type, EffectiveQuery: query, Units: unitsOf(f.Type, fb), Functions: []Function{}}
	if err != nil {
		return res, err
	}
	if len(fb.Levels) > 0 && len(fb.Levels[0]) >= 2 {
		res.Total = fb.Levels[0][1]
	}
	if res.Total == 0 {
		res.Total = fb.NumTicks
	}
	funcs, more := topOf(fb, limit)
	for i := range funcs {
		funcs[i].SelfPct, funcs[i].TotalPct = pct(funcs[i].Self, res.Total), pct(funcs[i].Total, res.Total)
	}
	if funcs != nil {
		res.Functions = funcs
	}
	res.More = more
	return res, nil
}

// TopCompared is Top with a second read of the same filter one shift earlier (the same length, start and end both moved
// back): each function of the answer carries its self share there. One more read of the store, nothing else.
func (s *Store) TopCompared(ctx context.Context, sc Scope, f Filter, start, end time.Time, limit int, shift time.Duration) (TopResult, error) {
	res, err := s.Top(ctx, sc, f, start, end, limit)
	if err != nil || shift <= 0 {
		return res, err
	}
	fb, _, _, err := s.fetch(ctx, sc, f, start.Add(-shift), end.Add(-shift), true)
	// a type first kept since then has nothing there, which the first read told apart from a type that is wrong
	if errors.Is(err, errTypeAbsent) {
		fb, err = flamebearer{}, nil
	}
	if err != nil {
		return res, err
	}
	before := int64(0)
	if len(fb.Levels) > 0 && len(fb.Levels[0]) >= 2 {
		before = fb.Levels[0][1]
	}
	if before == 0 {
		before = fb.NumTicks
	}
	if before == 0 {
		res.BeforeEmpty = true
		return res, nil
	}
	selfBefore := map[string]int64{}
	all, _ := topOf(fb, 0)
	for _, fn := range all {
		selfBefore[fn.Name] = fn.Self
	}
	for i := range res.Functions {
		v := pct(selfBefore[res.Functions[i].Name], before)
		res.Functions[i].BeforeSelfPct = &v
	}
	return res, nil
}

// RenderResult is a flame graph as the pool answers it: the store's own levels and names, the deepest levels cut when
// the answer would pass AnswerBytes.
type RenderResult struct {
	Type           string    `json:"type"`
	Units          string    `json:"units,omitempty"`
	Total          int64     `json:"total"`
	Names          []string  `json:"names"`
	Levels         [][]int64 `json:"levels"`
	Cut            bool      `json:"cut,omitempty"`
	LevelsCut      int       `json:"levelsCut,omitempty"`
	EffectiveQuery string    `json:"effectiveQuery"`
}

// Render reads the flame graph of the filter over a range.
func (s *Store) Render(ctx context.Context, sc Scope, f Filter, start, end time.Time) (RenderResult, error) {
	fb, cut, query, err := s.fetch(ctx, sc, f, start, end, false)
	res := RenderResult{Type: f.Type, EffectiveQuery: query, Units: unitsOf(f.Type, fb), Names: []string{}, Levels: [][]int64{}, Cut: cut}
	if err != nil {
		return res, err
	}
	res.Total = fb.NumTicks
	if len(fb.Levels) > 0 && len(fb.Levels[0]) >= 2 {
		res.Total = fb.Levels[0][1]
	}
	res.Names, res.Levels = fb.Names, fb.Levels
	return holdBytes(res, AnswerBytes), nil
}

// holdBytes drops the deepest levels of r until its JSON is at most limit bytes, and the names no bar uses.
func holdBytes(r RenderResult, limit int) RenderResult {
	size := func(v RenderResult) int { b, _ := json.Marshal(v); return len(b) }
	if size(r) <= limit {
		return r
	}
	orig := len(r.Levels)
	first := func(keep int) RenderResult {
		cand := r
		cand.Levels = r.Levels[:keep]
		return reindex(cand)
	}
	// the size grows with the levels kept, so the deepest that fits is found in a few marshals, not one a level
	if keep := sort.Search(max(orig-1, 0), func(i int) bool { return size(first(i+1)) > limit }); keep > 0 {
		cand := first(keep)
		cand.Cut, cand.LevelsCut = true, orig-keep
		return cand
	}
	r.Levels = r.Levels[:min(1, orig)]
	r = reindex(r)
	r.Cut, r.LevelsCut = true, orig-len(r.Levels)
	return r
}

// reindex keeps only the names the levels use.
func reindex(r RenderResult) RenderResult {
	idx := map[int64]int64{}
	var names []string
	levels := make([][]int64, len(r.Levels))
	for i, lv := range r.Levels {
		out := append([]int64(nil), lv...)
		for j := 3; j < len(out); j += 4 {
			n, ok := idx[out[j]]
			if !ok {
				n = int64(len(names))
				idx[out[j]] = n
				names = append(names, r.Names[out[j]])
			}
			out[j] = n
		}
		levels[i] = out
	}
	r.Names, r.Levels = names, levels
	if r.Names == nil {
		r.Names = []string{}
	}
	return r
}
