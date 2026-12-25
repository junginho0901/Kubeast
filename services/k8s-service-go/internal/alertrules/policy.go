package alertrules

// The notification policy: one routing tree for the install, read as Alertmanager reads its own.

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	MaxPolicyRoutes   = 100
	MaxPolicyDepth    = 8
	MaxRouteMatchers  = 10
	MaxRouteGroupBy   = 10
	DefaultGroupWait  = 30 * time.Second
	DefaultGroupEvery = 5 * time.Minute
	DefaultRepeat     = 4 * time.Hour

	maxGroupWaitSeconds  = 3600
	minGroupEverySeconds = 30
	maxGroupEverySeconds = 24 * 3600
	minRepeatSeconds     = 60
	maxRepeatSeconds     = 30 * 24 * 3600
)

var policyLabelName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,127}$`)

// Route is one node of the tree. What a child leaves empty it takes from its parent.
type Route struct {
	ContactPoint    string           `json:"contact_point,omitempty"`
	GroupBy         []string         `json:"group_by,omitempty"`
	GroupWaitS      *int             `json:"group_wait_s,omitempty"`
	GroupIntervalS  *int             `json:"group_interval_s,omitempty"`
	RepeatIntervalS *int             `json:"repeat_interval_s,omitempty"`
	Matchers        []SilenceMatcher `json:"matchers,omitempty"`
	Continue        bool             `json:"continue,omitempty"`
	Routes          []Route          `json:"routes,omitempty"`

	// matches is Matchers compiled and path the route's name below the root, both unset until Prepared.
	matches func(map[string]string) bool
	path    string
}

// Matched is where one alert goes: a route's settings with what it inherits.
type Matched struct {
	// Path names the route by the conditions above it, so that reordering other routes keeps its groups.
	Path          string
	ContactPoint  string
	GroupBy       []string // nil = the default of the rule's kind
	GroupWait     time.Duration
	GroupInterval time.Duration
	Repeat        time.Duration
}

// Compile is whether labels satisfy every condition, with the regular expressions read once. A label that is not there is
// "", and a regular expression is anchored at both ends, as Alertmanager does both. A condition that cannot be read
// matches nothing.
func Compile(ms []SilenceMatcher) func(labels map[string]string) bool {
	res := make([]*regexp.Regexp, len(ms))
	for i, m := range ms {
		if !m.IsRegex {
			continue
		}
		re, err := regexp.Compile("^(?:" + m.Value + ")$")
		if err != nil {
			return func(map[string]string) bool { return false }
		}
		res[i] = re
	}
	return func(labels map[string]string) bool {
		for i, m := range ms {
			ok := labels[m.Name] == m.Value
			if res[i] != nil {
				ok = res[i].MatchString(labels[m.Name])
			}
			if ok != m.IsEqual {
				return false
			}
		}
		return true
	}
}

// MatchLabels is Compile for one set of labels.
func MatchLabels(ms []SilenceMatcher, labels map[string]string) bool { return Compile(ms)(labels) }

const rootPath = "root"

// Prepared is a copy of the tree with its conditions compiled and its routes named, for matching many alerts.
func (r Route) Prepared() Route { return r.prepared(rootPath) }

func (r Route) prepared(path string) Route {
	r.matches, r.path = Compile(r.Matchers), path
	children := make([]Route, len(r.Routes))
	for i, c := range r.Routes {
		children[i] = c.prepared(pathBelow(path, c.Matchers))
	}
	r.Routes = children
	return r
}

// pathBelow names a child by its parent's name and its own conditions.
func pathBelow(parent string, ms []SilenceMatcher) string {
	var path strings.Builder
	path.WriteString(parent)
	path.WriteString("/")
	for _, m := range ms {
		path.WriteString(m.Name)
		path.WriteString(strconv.FormatBool(m.IsEqual))
		path.WriteString(strconv.FormatBool(m.IsRegex))
		path.WriteString(strconv.Quote(m.Value))
	}
	return path.String()
}

// Match is the routes an alert with labels goes to: the first child that matches, and the ones after it while each says
// continue; the node itself when no child does.
func (r Route) Match(labels map[string]string) []Matched {
	root := Matched{Path: rootPath, GroupWait: DefaultGroupWait, GroupInterval: DefaultGroupEvery, Repeat: DefaultRepeat}
	return r.match(labels, root)
}

func (r Route) match(labels map[string]string, from Matched) []Matched {
	matches := r.matches
	if matches == nil {
		matches = Compile(r.Matchers)
	}
	if !matches(labels) {
		return nil
	}
	if r.ContactPoint != "" {
		from.ContactPoint = r.ContactPoint
	}
	if len(r.GroupBy) > 0 {
		from.GroupBy = r.GroupBy
	}
	seconds := func(to *time.Duration, v *int) {
		if v != nil {
			*to = time.Duration(*v) * time.Second
		}
	}
	seconds(&from.GroupWait, r.GroupWaitS)
	seconds(&from.GroupInterval, r.GroupIntervalS)
	seconds(&from.Repeat, r.RepeatIntervalS)
	var out []Matched
	for _, child := range r.Routes {
		below := from
		if below.Path = child.path; below.Path == "" {
			below.Path = pathBelow(from.Path, child.Matchers)
		}
		found := child.match(labels, below)
		out = append(out, found...)
		if len(found) > 0 && !child.Continue {
			break
		}
	}
	if len(out) == 0 {
		return []Matched{from}
	}
	return out
}

// ContactPoints is the ids the tree names.
func (r Route) ContactPoints() []string {
	var out []string
	var walk func(Route)
	walk = func(n Route) {
		if n.ContactPoint != "" {
			out = append(out, n.ContactPoint)
		}
		for _, c := range n.Routes {
			walk(c)
		}
	}
	walk(r)
	slices.Sort(out)
	return slices.Compact(out)
}

// Validate checks the tree before it is saved; the root takes every alert, so it has a contact point and no condition.
func (r Route) Validate() error {
	if r.ContactPoint == "" {
		return errors.New("the root route needs a contact_point")
	}
	if len(r.Matchers) > 0 || r.Continue {
		return errors.New("the root route takes every alert: leave its matchers and continue out")
	}
	routes := 0
	var walk func(Route, int) error
	walk = func(n Route, depth int) error {
		if routes++; routes > MaxPolicyRoutes {
			return fmt.Errorf("at most %d routes", MaxPolicyRoutes)
		}
		if depth > MaxPolicyDepth {
			return fmt.Errorf("routes are at most %d deep", MaxPolicyDepth)
		}
		if len(n.ContactPoint) > 200 || !utf8.ValidString(n.ContactPoint) || strings.ContainsRune(n.ContactPoint, 0) {
			return errors.New("contact_point is not a contact point's id")
		}
		if len(n.GroupBy) > MaxRouteGroupBy {
			return fmt.Errorf("group_by takes at most %d label names", MaxRouteGroupBy)
		}
		for _, name := range n.GroupBy {
			if !policyLabelName.MatchString(name) {
				return errors.New("group_by takes label names")
			}
		}
		for _, d := range []struct {
			name      string
			v         *int
			low, high int
		}{
			{"group_wait_s", n.GroupWaitS, 0, maxGroupWaitSeconds},
			{"group_interval_s", n.GroupIntervalS, minGroupEverySeconds, maxGroupEverySeconds},
			{"repeat_interval_s", n.RepeatIntervalS, minRepeatSeconds, maxRepeatSeconds},
		} {
			if d.v != nil && (*d.v < d.low || *d.v > d.high) {
				return fmt.Errorf("%s is from %d to %d", d.name, d.low, d.high)
			}
		}
		if len(n.Matchers) > MaxRouteMatchers {
			return fmt.Errorf("a route takes at most %d matchers", MaxRouteMatchers)
		}
		for _, m := range n.Matchers {
			if !policyLabelName.MatchString(m.Name) {
				return errors.New("a matcher's name is a label name")
			}
			if !utf8.ValidString(m.Value) || len(m.Value) > 200 || strings.ContainsAny(m.Value, "\x00\n\r") {
				return fmt.Errorf("%s: a value of at most 200 characters on one line", m.Name)
			}
			if m.IsRegex {
				if _, err := regexp.Compile("^(?:" + m.Value + ")$"); err != nil {
					return fmt.Errorf("%s: not a regular expression", m.Name)
				}
			}
		}
		for _, c := range n.Routes {
			if err := walk(c, depth+1); err != nil {
				return err
			}
		}
		return nil
	}
	return walk(r, 1)
}
