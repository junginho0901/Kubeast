package alerts

import (
	"slices"
	"sort"
	"sync"
	"time"

	"github.com/prometheus/alertmanager/timeinterval"
	"gopkg.in/yaml.v3"
)

// Time intervals are read as Alertmanager reads them: its own package parses each entry and says whether an instant
// is inside (notify.TimeActiveStage and TimeMuteStage: a route sends only inside one of its active intervals, and not
// inside any of its mute intervals; neither is inherited). An entry that cannot be read is unknown, never in or out.

const (
	IntervalIn      = "in"
	IntervalOut     = "out"
	IntervalUnknown = "unknown"

	HoldHeld    = "held"
	HoldNotHeld = "not_held"
	HoldUnknown = "unknown"

	holdFromStore  = "store"
	holdFromConfig = "configuration"

	maxIntervalPeriods = 20
	maxIntervalItems   = 20
	// the search for the next change of an interval: how far it looks, and the most periods one answer looks at in
	// all its searches (some 50 ms; the usual interval takes a few thousand)
	intervalSearchDays = 400
	maxSearchWork      = 500_000
)

// IntervalTime is one `times` entry, in the configuration's words.
type IntervalTime struct {
	Start string `json:"start_time" yaml:"start_time"`
	End   string `json:"end_time" yaml:"end_time"`
}

// IntervalPeriod is one entry of a time interval, in the configuration's words. A field left out does not limit;
// an entry is inside when every field it sets holds.
type IntervalPeriod struct {
	Times       []IntervalTime `json:"times,omitempty" yaml:"times"`
	Weekdays    []string       `json:"weekdays,omitempty" yaml:"weekdays"`
	DaysOfMonth []string       `json:"days_of_month,omitempty" yaml:"days_of_month"`
	Months      []string       `json:"months,omitempty" yaml:"months"`
	Years       []string       `json:"years,omitempty" yaml:"years"`
	// Location is the zone the fields are read in ("UTC" where the entry names none); LocalTime is the clock there.
	Location  string `json:"location" yaml:"location"`
	LocalTime string `json:"local_time,omitempty" yaml:"-"`
}

// IntervalState is a named time interval at one instant.
type IntervalState struct {
	Name       string           `json:"name"`
	Definition []IntervalPeriod `json:"definition,omitempty"`
	// Now is "in", "out" or "unknown".
	Now string `json:"now"`
	// NextChange is when Now turns into the other one, where one is found within intervalSearchDays.
	NextChange *time.Time `json:"next_change,omitempty"`
	// NeverAgain: no instant from now on is inside (it names no period, or only past years).
	NeverAgain bool   `json:"never_again,omitempty"`
	Note       string `json:"note,omitempty"`
	// NoteCode names the note for the screen, which says it in its own language.
	NoteCode string `json:"note_code,omitempty"`
}

// TimeHold says whether a route's notifications are held by its time intervals now.
type TimeHold struct {
	// State is "held", "not_held" or "unknown".
	State string `json:"state"`
	// By are the intervals that hold them (for active intervals: all of them, none being in), or that are unknown.
	By []string `json:"by,omitempty"`
	// Source, on a matched route, is "store" (Alertmanager's own mutedBy) or "configuration".
	Source   string `json:"source,omitempty"`
	Note     string `json:"note,omitempty"`
	NoteCode string `json:"note_code,omitempty"`
	// StoreNote is what the store's own mark adds; MarkedBy are the names it gives.
	StoreNote     string   `json:"store_note,omitempty"`
	StoreNoteCode string   `json:"store_note_code,omitempty"`
	MarkedBy      []string `json:"marked_by,omitempty"`
}

type interval struct {
	periods []timeinterval.TimeInterval
	words   []IntervalPeriod
	// why is set when the definition could not be read, code names it for the screen.
	why, code string

	// the last search for the next change, under mu: from when it was made and what it found (zero: none)
	mu       sync.Mutex
	searched time.Time
	foundAt  time.Time
}

type intervalSet map[string]*interval

var periodKeys = []string{"times", "weekdays", "days_of_month", "months", "years", "location"}

// readPeriod reads one entry with Alertmanager's own parser; a key it does not have would change what the entry means.
func readPeriod(n *yaml.Node) (p timeinterval.TimeInterval, w IntervalPeriod, ok bool) {
	if n.Kind != yaml.MappingNode {
		return p, w, false
	}
	for i := 0; i+1 < len(n.Content); i += 2 {
		if !slices.Contains(periodKeys, n.Content[i].Value) {
			return p, w, false
		}
	}
	if n.Decode(&p) != nil || n.Decode(&w) != nil {
		return p, w, false
	}
	// "Local" is the zone of the machine that reads it: the store's, which is not known here
	if w.Location == "Local" {
		return p, w, false
	}
	if w.Location == "" {
		w.Location = "UTC"
	}
	return p, w, true
}

// noCondition: the entry limits nothing. The store gives its configuration rewritten and drops an empty list, so
// `weekdays: []` (never) arrives as `{}` (always) and the two cannot be told apart.
func noCondition(p timeinterval.TimeInterval) bool {
	return p.Times == nil && p.Weekdays == nil && p.DaysOfMonth == nil && p.Months == nil && p.Years == nil
}

// add puts one named interval in the set; both top-level keys feed it.
func (s intervalSet) add(name string, entries []yaml.Node) {
	in := s[name]
	if in == nil {
		in = &interval{}
		s[name] = in
	}
	for i := range entries {
		p, w, ok := readPeriod(&entries[i])
		if !ok {
			in.why, in.code = "the definition has a part that could not be read", "unread"
			continue
		}
		if noCondition(p) {
			in.why, in.code = "an entry sets no condition: the store drops an empty list from its configuration, so it may be always or never", "no_condition"
			continue
		}
		in.periods = append(in.periods, p)
		in.words = append(in.words, w)
	}
}

// contains is Alertmanager's: inside any one of the periods.
func (in *interval) contains(t time.Time) bool {
	for _, p := range in.periods {
		if p.ContainsTime(t.UTC()) {
			return true
		}
	}
	return false
}

func (s intervalSet) at(name string, now time.Time) string {
	in, ok := s[name]
	switch {
	case !ok:
		return IntervalUnknown
	case in.why != "":
		// a period that was read and holds now decides it: the interval is any one of its periods
		if in.contains(now) {
			return IntervalIn
		}
		return IntervalUnknown
	case in.contains(now):
		return IntervalIn
	}
	return IntervalOut
}

func locationOf(p timeinterval.TimeInterval) *time.Location {
	if p.Location != nil && p.Location.Location != nil {
		return p.Location.Location
	}
	return time.UTC
}

// over reports that no instant from now on is inside: there is no period, or every one names only past years.
func (in *interval) over(now time.Time) bool {
	for _, p := range in.periods {
		if p.Years == nil {
			return false
		}
		year := now.In(locationOf(p)).Year()
		for _, y := range p.Years {
			if y.End >= year {
				return false
			}
		}
	}
	return true
}

// cachedNext is the next change, searched within budget and kept as long as the configuration is. done is false
// where the budget ran out first.
func (in *interval) cachedNext(now time.Time, budget *int) (next time.Time, done bool) {
	in.mu.Lock()
	defer in.mu.Unlock()
	if !in.searched.IsZero() && !now.Before(in.searched) && now.Sub(in.searched) < routingCacheFor && (in.foundAt.IsZero() || now.Before(in.foundAt)) {
		return in.foundAt, true
	}
	next, done = in.nextChange(now, budget)
	if done {
		in.searched, in.foundAt = now, next
	}
	return next, done
}

// nextChange is the first instant after now where being inside turns over, zero when there is none within
// intervalSearchDays. It can only turn at a time range's start or end, at midnight (days, months and years) or where
// the zone's clock jumps, so only those instants are looked at. One unit of budget is one period looked at.
func (in *interval) nextChange(now time.Time, budget *int) (time.Time, bool) {
	inside := in.contains(now)
	var pending []time.Time
	// a day's instants in any zone lie within two days of the same day counted from now
	for day := -1; day <= intervalSearchDays; day++ {
		for _, p := range in.periods {
			if *budget -= 1 + len(p.Times); *budget < 0 {
				return time.Time{}, false
			}
			loc := locationOf(p)
			y, m, d := now.In(loc).Date()
			midnight := time.Date(y, m, d+day, 0, 0, 0, 0, time.UTC)
			minutes := []int{0}
			for _, r := range p.Times {
				minutes = append(minutes, r.StartMinute, r.EndMinute)
			}
			before := midnight.Add(-36 * time.Hour).In(loc)
			_, jump := before.ZoneBounds()
			if !jump.IsZero() && jump.Before(midnight.Add(60*time.Hour)) && jump.After(now) {
				pending = append(pending, jump)
			}
			_, early := before.Zone()
			_, late := midnight.Add(36 * time.Hour).In(loc).Zone()
			for _, minute := range minutes {
				wall := midnight.Add(time.Duration(minute) * time.Minute)
				for _, offset := range []int{early, late} {
					if t := wall.Add(-time.Duration(offset) * time.Second); t.After(now) {
						pending = append(pending, t)
					}
				}
			}
		}
		sort.Slice(pending, func(i, j int) bool { return pending[i].Before(pending[j]) })
		// entries share their instants (midnight above all): each is looked at once
		pending = slices.CompactFunc(pending, time.Time.Equal)
		complete := now.Add(time.Duration(day-1) * 24 * time.Hour)
		for len(pending) > 0 && pending[0].Before(complete) {
			if *budget -= len(in.periods); *budget < 0 {
				return time.Time{}, false
			}
			if in.contains(pending[0]) != inside {
				return pending[0].UTC(), true
			}
			pending = pending[1:]
		}
	}
	return time.Time{}, true
}

func clipWords(in []string) []string {
	if len(in) > maxIntervalItems {
		in = in[:maxIntervalItems]
	}
	out := []string(nil)
	for _, v := range in {
		out = append(out, cut(v, maxRoutingValue))
	}
	return out
}

// state is one interval as the caller gets it.
func (s intervalSet) state(name string, now time.Time, budget *int) IntervalState {
	st := IntervalState{Name: cut(name, maxRoutingValue), Now: s.at(name, now)}
	in, ok := s[name]
	if !ok {
		st.Note, st.NoteCode = "not defined in the configuration", "undefined"
		return st
	}
	for i, w := range in.words {
		if i == maxIntervalPeriods {
			st.Note, st.NoteCode = "more periods are not listed; the state counts all of them", "periods_cut"
			break
		}
		if len(w.Times) > maxIntervalItems {
			w.Times = w.Times[:maxIntervalItems]
		}
		w.Weekdays, w.DaysOfMonth, w.Months, w.Years = clipWords(w.Weekdays), clipWords(w.DaysOfMonth), clipWords(w.Months), clipWords(w.Years)
		w.LocalTime = now.In(locationOf(in.periods[i])).Format("Mon 2006-01-02 15:04 MST")
		st.Definition = append(st.Definition, w)
	}
	if in.why != "" {
		st.Note, st.NoteCode = in.why, in.code
		return st
	}
	if in.over(now) {
		st.NeverAgain = true
	} else if next, done := in.cachedNext(now, budget); !done {
		st.Note, st.NoteCode = "the next change was not looked for: this answer's limit for that was reached", "not_searched"
	} else if !next.IsZero() {
		st.NextChange = &next
	}
	return st
}

// states are the named intervals, each once, in the order first named. The searches for their next changes share
// one limit, so that an answer costs a bounded time whatever the configuration holds.
func (s intervalSet) states(names []string, now time.Time) []IntervalState {
	var out []IntervalState
	seen := map[string]bool{}
	budget := maxSearchWork
	for _, n := range names {
		if !seen[n] && len(out) < maxIntervalNames {
			seen[n] = true
			out = append(out, s.state(n, now, &budget))
		}
	}
	return out
}

// hold reads a route's own lists at now; nil for a route with neither.
func (s intervalSet) hold(mute, active []string, now time.Time) *TimeHold {
	if len(mute) == 0 && len(active) == 0 {
		return nil
	}
	var undefined, holding, unknown []string
	for _, n := range append(append([]string{}, mute...), active...) {
		if _, ok := s[n]; !ok && !slices.Contains(undefined, n) {
			undefined = append(undefined, n)
		}
	}
	if len(undefined) > 0 {
		return &TimeHold{State: HoldUnknown, By: undefined, Note: "a name the route uses is not defined", NoteCode: "undefined"}
	}
	for _, n := range mute {
		switch s.at(n, now) {
		case IntervalIn:
			holding = append(holding, n)
		case IntervalUnknown:
			unknown = append(unknown, n)
		}
	}
	anyIn, activeUnknown := false, []string(nil)
	for _, n := range active {
		switch s.at(n, now) {
		case IntervalIn:
			anyIn = true
		case IntervalUnknown:
			activeUnknown = append(activeUnknown, n)
		}
	}
	if len(active) > 0 && !anyIn {
		if len(activeUnknown) > 0 {
			unknown = append(unknown, activeUnknown...)
		} else {
			holding = append(holding, active...)
		}
	}
	switch {
	case len(holding) > 0:
		return &TimeHold{State: HoldHeld, By: dedupeNames(holding)}
	case len(unknown) > 0:
		return &TimeHold{State: HoldUnknown, By: dedupeNames(unknown)}
	}
	return &TimeHold{State: HoldNotHeld}
}

func dedupeNames(in []string) []string {
	var out []string
	for _, n := range in {
		if !slices.Contains(out, n) {
			out = append(out, n)
		}
	}
	return out
}

// annotate is a copy of the tree with each route's hold at now; the kept tree is not written to.
func (s intervalSet) annotate(n RouteNode, now time.Time) RouteNode {
	n.TimeHold = s.hold(n.MuteTimeIntervals, n.ActiveTimeIntervals, now)
	routes := n.Routes
	n.Routes = nil
	for _, child := range routes {
		n.Routes = append(n.Routes, s.annotate(child, now))
	}
	return n
}
