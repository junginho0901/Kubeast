package profiles

import (
	"bytes"
	"container/heap"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"mime"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

// parca reads Parca's HTTP API (the gateway of its query service). It is never given a namespace condition: a
// profile's namespace label there can be written by the profiled process, so readerFor refuses a namespace limit.
type parca struct{ rd reader }

// errParcaShape is an answer that is not the shape this code was written for, which is named instead of read as "no
// data": the code was written from Parca v0.30.1's source, and parca_live_test.go reads a running one.
var errParcaShape = errors.New("profile store: the answer is not in the expected shape")

// errTypeAbsent is a read of a profile type the store holds none of in the range.
var errTypeAbsent = fmt.Errorf("%w: in this range the store holds no profile type", ErrInvalidRequest)

const (
	// parcaListedTypes is the most profile type IDs named to a caller who asked one the store does not hold.
	parcaListedTypes = 20
	// parcaTrim is the node_trim_threshold of the one more ask of a graph too large to send.
	parcaTrim = "0.1"
	// parcaReadyRange is the range the readiness check asks the type list of; with none the store scans everything.
	parcaReadyRange = 5 * time.Minute
	// parcaMaxTypeMarks is maxMarks of a type list.
	parcaMaxTypeMarks = 100_000
)

// jsonInt reads a number or a quoted number: the gateway writes 64-bit integers as strings.
type jsonInt int64

func (n *jsonInt) UnmarshalJSON(b []byte) error {
	s := strings.Trim(string(b), `"`)
	if s == "null" {
		return nil
	}
	v, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return errors.New("not a whole number")
	}
	*n = jsonInt(v)
	return nil
}

// jsonUint is jsonInt for an address, which uses all 64 bits.
type jsonUint uint64

func (n *jsonUint) UnmarshalJSON(b []byte) error {
	s := strings.Trim(string(b), `"`)
	if s == "null" {
		return nil
	}
	v, err := strconv.ParseUint(s, 10, 64)
	if err != nil {
		return errors.New("not a whole number")
	}
	*n = jsonUint(v)
	return nil
}

// field reads the member key of an answer. An empty object holds nothing; members without key are another shape. An
// answer past maxMarks is refused whole, before any of it is decoded.
func field(body []byte, key string, out interface{}) error {
	if overMarks(body, maxMarks) {
		return errManyValues
	}
	var top map[string]json.RawMessage
	if err := json.Unmarshal(body, &top); err != nil {
		return fmt.Errorf("profile store: unreadable answer: %w", err)
	}
	raw, ok := top[key]
	if !ok {
		if len(top) > 0 {
			return fmt.Errorf("%w: no %q in it", errParcaShape, key)
		}
		return nil
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("profile store: unreadable answer: %w", err)
	}
	return nil
}

// bounded holds the requests of one read, however many, to the client's one timeout.
func (p parca) bounded(ctx context.Context) (context.Context, context.CancelFunc) {
	if p.rd.client.Timeout <= 0 {
		return ctx, func() {}
	}
	return context.WithTimeout(ctx, p.rd.client.Timeout)
}

func (p parca) get(ctx context.Context, path string, params url.Values) (answer, error) {
	req, err := http.NewRequest(http.MethodGet, p.rd.url+"/api/profiles/"+path+"?"+params.Encode(), nil)
	if err != nil {
		return answer{}, unsent{err}
	}
	a, err := p.rd.send(ctx, req)
	// the gateway's JSON is many times the gRPC message, so a graph can pass our limit before the store's own
	if errors.Is(err, errBodyTooLarge) {
		return answer{}, ErrTooLarge
	}
	return a, err
}

// page says the answer is the screen's HTML, which Parca gives with 200 for a path it does not serve, and by its source
// for "no data"; a running v0.30.1 answered a label read of an empty range with 200 JSON.
func page(a answer) bool {
	media, _, _ := mime.ParseMediaType(a.header.Get("Content-Type"))
	return a.status == http.StatusOK && (media == "text/html" || bytes.HasPrefix(bytes.TrimSpace(a.body), []byte("<")))
}

// meaning is the body of an answer that is no page, nil where the store says there is nothing.
func meaning(a answer) ([]byte, error) {
	switch a.status {
	case http.StatusOK:
		return a.body, nil
	case http.StatusNotFound:
		var e struct {
			Code int `json:"code"`
		}
		if json.Unmarshal(a.body, &e) == nil && e.Code == 5 { // gRPC NotFound
			return nil, nil
		}
		return nil, ErrNotServed
	case http.StatusNotImplemented:
		return nil, ErrNotServed
	case http.StatusTooManyRequests:
		if bytes.Contains(a.body, []byte("received message larger than max")) {
			return nil, ErrTooLarge
		}
	}
	return nil, &StoreError{Status: a.status, Body: message(a.body)}
}

func rangeParams(start, end time.Time) url.Values {
	return url.Values{"start": {start.UTC().Format(time.RFC3339Nano)}, "end": {end.UTC().Format(time.RFC3339Nano)}}
}

// ask reads data of profile type typeID; nil with no error is no data. A page is told apart by one read of the type
// list: a type the store does not hold is the caller's error.
func (p parca) ask(ctx context.Context, path string, params url.Values, typeID string, start, end time.Time) ([]byte, error) {
	a, err := p.get(ctx, path, params)
	if err != nil {
		return nil, err
	}
	if !page(a) {
		return meaning(a)
	}
	held, err := p.types(ctx, start, end)
	if err != nil {
		return nil, err
	}
	var listed []string
	for _, t := range held {
		if t.ID == typeID {
			return nil, nil
		}
		// a type's name is the writer's to choose: only what is a type ID goes into the message
		if len(listed) < parcaListedTypes && parcaType(t.ID) == nil {
			listed = append(listed, t.ID)
		}
	}
	if len(held) == 0 {
		return nil, nil
	}
	if len(listed) == 0 {
		return nil, fmt.Errorf("%w %s", errTypeAbsent, typeID)
	}
	return nil, fmt.Errorf("%w %s; it holds %s", errTypeAbsent, typeID, strings.Join(listed, ", "))
}

// parcaType refuses what Parca cannot parse as a profile type: five parts, or six ending in delta.
func parcaType(id string) error {
	if err := CheckType(id); err != nil {
		return err
	}
	parts := strings.Split(id, ":")
	if (len(parts) == 5 || len(parts) == 6 && parts[5] == "delta") && parts[0] != "" && parts[1] != "" {
		return nil
	}
	return fmt.Errorf("%w: type is a profile type ID of this store, name:sample_type:sample_unit:period_type:period_unit, with :delta where it is one", ErrInvalidRequest)
}

func isDelta(typeID string) bool { return strings.HasSuffix(typeID, ":delta") }

func (p parca) types(ctx context.Context, start, end time.Time) ([]ProfileType, error) {
	ctx, cancel := p.bounded(ctx)
	defer cancel()
	a, err := p.get(ctx, "types", rangeParams(start, end))
	if err != nil {
		return nil, err
	}
	if page(a) {
		return nil, ErrNotServed
	}
	body, err := meaning(a)
	if err != nil || body == nil {
		return []ProfileType{}, err
	}
	return parcaTypes(body)
}

func parcaTypes(body []byte) ([]ProfileType, error) {
	var in []struct {
		Name       string `json:"name"`
		SampleType string `json:"sampleType"`
		SampleUnit string `json:"sampleUnit"`
		PeriodType string `json:"periodType"`
		PeriodUnit string `json:"periodUnit"`
		Delta      bool   `json:"delta"`
	}
	// a type is the widest row decoded, and a store holds few
	if overMarks(body, parcaMaxTypeMarks) {
		return nil, errManyTypes
	}
	if err := field(body, "types", &in); err != nil {
		return nil, err
	}
	res, named := make([]ProfileType, 0, len(in)), len(in) == 0
	for _, t := range in {
		// one odd type does not fail the list: a type's name is the writer's to choose
		named = named || t.Name != "" && t.SampleType != ""
		parts := len(t.Name) + len(t.SampleType) + len(t.SampleUnit) + len(t.PeriodType) + len(t.PeriodUnit)
		size := parts + len("::::")
		if t.Delta {
			size += len(":delta")
		}
		// no read takes a longer ID, and its name would be written into the list twice over
		if size > maxTypeID {
			continue
		}
		id := strings.Join([]string{t.Name, t.SampleType, t.SampleUnit, t.PeriodType, t.PeriodUnit}, ":")
		if t.Delta {
			id += ":delta"
		}
		res = append(res, ProfileType{ID: id, Name: t.Name, SampleType: t.SampleType, SampleUnit: t.SampleUnit})
	}
	if !named {
		return nil, fmt.Errorf("%w: no type in the list has a name", errParcaShape)
	}
	return res, nil
}

// ready is the type list read as JSON: there is no readiness path, and an unknown one answers the screen. No failure is
// ErrNotServed, which the status counts as ready.
func (p parca) ready(ctx context.Context) error {
	end := time.Now()
	a, err := p.get(ctx, "types", rangeParams(end.Add(-parcaReadyRange), end))
	if err != nil {
		return err
	}
	if a.status != http.StatusOK {
		return &StoreError{Status: a.status, Body: message(a.body)}
	}
	if page(a) {
		return errors.New("profile store: the answer to the type list is a page, not the list")
	}
	_, err = parcaTypes(a.body)
	return err
}

func (p parca) labelNames(ctx context.Context, matchers []string, typeID string, start, end time.Time) ([]string, error) {
	// with no profile_type the store ignores the conditions
	if err := parcaType(typeID); err != nil {
		return nil, err
	}
	ctx, cancel := p.bounded(ctx)
	defer cancel()
	params := rangeParams(start, end)
	params.Set("profile_type", typeID)
	params["match"] = matchers
	body, err := p.ask(ctx, "labels", params, typeID, start, end)
	if err != nil || body == nil {
		return nil, err
	}
	var names []string
	err = field(body, "labelNames", &names)
	return names, err
}

type parcaSeries struct {
	Labelset struct {
		Labels []struct {
			Name  string `json:"name"`
			Value string `json:"value"`
		} `json:"labels"`
	} `json:"labelset"`
	Samples []struct {
		Value *jsonInt `json:"value"`
	} `json:"samples"`
	SampleType struct {
		Unit string `json:"unit"`
	} `json:"sampleType"`
}

func (s parcaSeries) label(name string) string {
	for _, l := range s.Labelset.Labels {
		if l.Name == name {
			return l.Value
		}
	}
	return ""
}

// queryRange reads the series of the selector with the whole range as one step. The store sums by the label for a
// delta type only; the series of another type carry all their labels.
func (p parca) queryRange(ctx context.Context, matchers []string, typeID, by string, start, end time.Time) ([]parcaSeries, error) {
	if err := parcaType(typeID); err != nil {
		return nil, err
	}
	// __name__ is the profile type's, not a label to list or split by
	if by == "__name__" {
		return nil, fmt.Errorf("%w: label %q cannot be listed", ErrInvalidRequest, by)
	}
	ctx, cancel := p.bounded(ctx)
	defer cancel()
	params := url.Values{
		"query": {typeID + selectorText(matchers)},
		"start": rangeParams(start, end)["start"],
		"end":   rangeParams(start, end)["end"],
		"step":  {strconv.FormatInt(int64(max(1, math.Ceil(end.Sub(start).Seconds()))), 10) + "s"},
	}
	if isDelta(typeID) {
		params.Set("sum_by", by)
	}
	body, err := p.ask(ctx, "query_range", params, typeID, start, end)
	if err != nil || body == nil {
		return nil, err
	}
	var series []parcaSeries
	if err := field(body, "series", &series); err != nil {
		return nil, err
	}
	return series, seriesShape(series, isDelta(typeID), strings.Split(typeID, ":")[2] != "")
}

// seriesShape refuses series none of which has a value, a unit (where the type names one) or, where the store did not
// sum them away, a label; and a label with no name.
func seriesShape(series []parcaSeries, summed, hasUnit bool) error {
	if len(series) == 0 {
		return nil
	}
	var valued, unit, named, unnamed bool
	for _, s := range series {
		for _, v := range s.Samples {
			valued = valued || v.Value != nil
		}
		unit = unit || s.SampleType.Unit != ""
		for _, l := range s.Labelset.Labels {
			named, unnamed = named || l.Name != "", unnamed || l.Name == ""
		}
	}
	if !valued || hasUnit && !unit || unnamed || !named && !summed {
		return fmt.Errorf("%w: the series have no values, unit or labels", errParcaShape)
	}
	return nil
}

// labelValues reads the values from the series: the store's own value list ignores the conditions.
func (p parca) labelValues(ctx context.Context, matchers []string, typeID, label string, start, end time.Time) ([]string, error) {
	series, err := p.queryRange(ctx, matchers, typeID, label, start, end)
	if err != nil {
		return nil, err
	}
	var values []string
	for _, s := range series {
		if v := s.label(label); v != "" {
			values = append(values, v)
		}
	}
	slices.Sort(values)
	return slices.Compact(values), nil
}

// split sums a delta type's series by the label, what carries no such label under "". Another type cannot be split,
// its samples not being amounts to add up over a range: its values are listed under the same conditions.
func (p parca) split(ctx context.Context, matchers []string, typeID, by string, start, end time.Time) (splitSums, error) {
	if err := parcaType(typeID); err != nil {
		return splitSums{}, err
	}
	if !isDelta(typeID) {
		values, err := p.labelValues(ctx, matchers, typeID, by, start, end)
		if err != nil {
			return splitSums{}, err
		}
		return splitSums{noTotals: true, listed: append([]string{}, values...)}, nil
	}
	series, err := p.queryRange(ctx, matchers, typeID, by, start, end)
	if err != nil {
		return splitSums{}, err
	}
	res := splitSums{values: map[string]float64{}}
	for _, s := range series {
		if res.units == "" {
			res.units = s.SampleType.Unit
		}
		if len(s.Samples) == 0 {
			continue
		}
		sum := 0.0
		for _, v := range s.Samples {
			if v.Value != nil {
				sum += float64(*v.Value)
			}
		}
		res.values[s.label(by)] += sum
		res.whole += sum
	}
	return res, nil
}

// flame asks the merged graph as a table. A graph too large to send is asked once more with small nodes trimmed, unless
// exact: a trimmed child's share stays in its parent, which would read as the parent's own in sums.
func (p parca) flame(ctx context.Context, matchers []string, typeID string, start, end time.Time, maxNodes int, exact bool) (flamebearer, bool, error) {
	if err := parcaType(typeID); err != nil {
		return flamebearer{}, false, unsent{err}
	}
	ctx, cancel := p.bounded(ctx)
	defer cancel()
	params := url.Values{
		"mode":        {"MODE_MERGE"},
		"report_type": {"REPORT_TYPE_FLAMEGRAPH_TABLE"},
		"merge.query": {typeID + selectorText(matchers)},
		"merge.start": rangeParams(start, end)["start"],
		"merge.end":   rangeParams(start, end)["end"],
	}
	trimmed := false
	body, err := p.ask(ctx, "query", params, typeID, start, end)
	if errors.Is(err, ErrTooLarge) && !exact {
		params.Set("node_trim_threshold", parcaTrim)
		trimmed = true
		body, err = p.ask(ctx, "query", params, typeID, start, end)
	}
	if err != nil {
		return flamebearer{}, false, err
	}
	var table parcaTable
	if body != nil {
		if err := field(body, "flamegraph", &table); err != nil {
			return flamebearer{}, false, err
		}
		if err := table.shape(trimmed); err != nil {
			return flamebearer{}, false, err
		}
	}
	if exact {
		maxNodes = 0
	}
	fb, folded, err := table.flamebearer(maxNodes)
	return fb, err == nil && (trimmed || folded), err
}

type parcaNode struct {
	Meta struct {
		LocationIndex jsonInt `json:"locationIndex"`
		LineIndex     jsonInt `json:"lineIndex"`
	} `json:"meta"`
	Cumulative jsonInt      `json:"cumulative"`
	Children   []*parcaNode `json:"children"`
}

// parcaTable is the graph as a tree over tables. locationIndex and functionIndex count from 1.
type parcaTable struct {
	Root        parcaNode `json:"root"`
	StringTable []string  `json:"stringTable"`
	Locations   []struct {
		Address jsonUint `json:"address"`
		Lines   []struct {
			FunctionIndex jsonInt `json:"functionIndex"`
		} `json:"lines"`
	} `json:"locations"`
	// the table is "function" in Parca's Flamegraph message, not a plural
	Functions []struct {
		NameStringIndex jsonInt `json:"nameStringIndex"`
	} `json:"function"`
	Unit string `json:"unit"`
}

// shape refuses a graph that names functions but has no amount, or nothing under its root. A trimmed one may have
// nothing left there.
func (t *parcaTable) shape(trimmed bool) error {
	if len(t.Locations) == 0 && len(t.Root.Children) == 0 {
		return nil
	}
	if t.Root.Cumulative > 0 && (trimmed || slices.ContainsFunc(t.Root.Children, func(n *parcaNode) bool { return n != nil && n.Cumulative > 0 })) {
		return nil
	}
	return fmt.Errorf("%w: the graph has no amounts", errParcaShape)
}

// within says i is an index into n entries.
func within(i jsonInt, n int) bool { return i >= 0 && i < jsonInt(n) }

func (t *parcaTable) name(n *parcaNode) (string, error) {
	bad := fmt.Errorf("%w: a node names what the tables do not hold", errParcaShape)
	l := n.Meta.LocationIndex - 1
	if !within(l, len(t.Locations)) {
		return "", bad
	}
	loc := t.Locations[l]
	if len(loc.Lines) == 0 {
		return "0x" + strconv.FormatUint(uint64(loc.Address), 16), nil
	}
	if !within(n.Meta.LineIndex, len(loc.Lines)) {
		return "", bad
	}
	f := loc.Lines[n.Meta.LineIndex].FunctionIndex - 1
	if !within(f, len(t.Functions)) || !within(t.Functions[f].NameStringIndex, len(t.StringTable)) {
		return "", bad
	}
	return t.StringTable[t.Functions[f].NameStringIndex], nil
}

type nodeHeap []*parcaNode

func (h nodeHeap) Len() int            { return len(h) }
func (h nodeHeap) Less(i, j int) bool  { return h[i].Cumulative > h[j].Cumulative }
func (h nodeHeap) Swap(i, j int)       { h[i], h[j] = h[j], h[i] }
func (h *nodeHeap) Push(x interface{}) { *h = append(*h, x.(*parcaNode)) }
func (h *nodeHeap) Pop() (x interface{}) {
	old := *h
	x, *h = old[len(old)-1], old[:len(old)-1]
	return x
}

// largest is the max-1 largest nodes under root, each with all above it.
func largest(root *parcaNode, max int) map[*parcaNode]bool {
	kept := map[*parcaNode]bool{}
	open := &nodeHeap{}
	add := func(n *parcaNode) {
		for _, c := range n.Children {
			if c != nil && c.Cumulative > 0 {
				heap.Push(open, c)
			}
		}
	}
	for add(root); open.Len() > 0 && len(kept) < max-1; {
		n := heap.Pop(open).(*parcaNode)
		kept[n] = true
		add(n)
	}
	return kept
}

// flamebearer lays the tree out level by level, without recursion. With maxNodes set, the smaller children past it are
// folded into one "other" bar under their parent, and folded says so.
func (t *parcaTable) flamebearer(maxNodes int) (fb flamebearer, folded bool, err error) {
	fb = flamebearer{Names: []string{}, Levels: [][]int64{}, Units: t.Unit, NumTicks: int64(t.Root.Cumulative)}
	if t.Root.Cumulative <= 0 {
		return fb, false, nil
	}
	var kept map[*parcaNode]bool
	if maxNodes > 0 {
		kept = largest(&t.Root, maxNodes)
	}
	index := map[string]int64{}
	nameIndex := func(name string) int64 {
		i, ok := index[name]
		if !ok {
			i = int64(len(fb.Names))
			index[name] = i
			fb.Names = append(fb.Names, name)
		}
		return i
	}
	// children that hold more than their parent would be drawn outside it
	over := false
	selfOf := func(n *parcaNode) int64 {
		self := int64(n.Cumulative)
		for _, c := range n.Children {
			if c != nil && c.Cumulative > 0 {
				self -= int64(c.Cumulative)
				over = over || self < 0
			}
		}
		return self
	}
	type placed struct {
		x    int64
		node *parcaNode
	}
	fb.Levels = append(fb.Levels, []int64{0, int64(t.Root.Cumulative), selfOf(&t.Root), nameIndex("total")})
	for above := []placed{{0, &t.Root}}; len(above) > 0; {
		var level []int64
		var next []placed
		end := int64(0)
		bar := func(x, total, self int64, name string) {
			level = append(level, x-end, total, self, nameIndex(name))
			end = x + total
		}
		for _, parent := range above {
			x, other := parent.x, int64(0)
			for _, c := range parent.node.Children {
				if c == nil || c.Cumulative <= 0 {
					continue
				}
				if kept != nil && !kept[c] {
					other += int64(c.Cumulative)
					continue
				}
				name, err := t.name(c)
				if err != nil {
					return flamebearer{}, false, err
				}
				bar(x, int64(c.Cumulative), selfOf(c), name)
				next = append(next, placed{x, c})
				x += int64(c.Cumulative)
			}
			if other > 0 {
				folded = true
				bar(x, other, other, "other")
			}
		}
		if len(level) > 0 {
			fb.Levels = append(fb.Levels, level)
		}
		above = next
	}
	if over {
		return flamebearer{}, false, fmt.Errorf("%w: a node holds less than what is under it", errParcaShape)
	}
	return fb, folded, nil
}
