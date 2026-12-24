package alerts

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
	"github.com/junginho0901/kubeast/services/pkg/redact"
	"gopkg.in/yaml.v3"
)

// Routing reads the alert store's routing: the route tree, the receivers by name and kind, and for an alert's labels
// the routes it takes. The store's status answer holds the whole configuration, secrets masked or not. Of a
// receiver's settings, only with AI_ALERT_ROUTING on, the listed non-secret fields are read (receiver_settings.go: a
// channel, an address to mail); a secret, a token or a URL is never kept or returned, only that it is set.

const (
	maxRouteNodes     = 500
	maxRouteMatchers  = 20
	maxReceiverKinds  = 10
	maxIntervalNames  = 100
	maxRoutingDepth   = 20
	maxRoutingValue   = 200
	maxInhibitRules   = 200
	grafanaReceiverKV = "grafana_managed_receiver_configs"
)

// RouteNode is one route of the tree as the caller gets it.
type RouteNode struct {
	// Receiver is the one the route sends to: its own, else the nearest parent's (Inherited).
	Receiver  string `json:"receiver"`
	Inherited bool   `json:"inherited,omitempty"`
	// Matchers are the route's own conditions, in the notation of Alertmanager's matchers.
	Matchers []string `json:"matchers,omitempty"`
	Continue bool     `json:"continue,omitempty"`
	// GroupBy is the grouping the route works with: its own, else the nearest parent's. An empty list is kept in the
	// answer: every alert of the route in one group.
	GroupBy []string `json:"group_by"`
	// GroupByUnknown: the route shows no group_by under a parent that groups; the status drops `group_by: []`, so it
	// inherits that grouping or is all in one group (see RouteMatch.GroupByUnknown). The one place the rule is decided.
	GroupByUnknown bool `json:"group_by_unknown,omitempty"`
	// GroupWait, GroupInterval and RepeatInterval are the route's own values, as written; a route that leaves one out takes its parent's.
	GroupWait      string `json:"group_wait,omitempty"`
	GroupInterval  string `json:"group_interval,omitempty"`
	RepeatInterval string `json:"repeat_interval,omitempty"`
	// ActiveTimeIntervals and MuteTimeIntervals name the time intervals of this route alone (a child takes neither);
	// TimeHold says whether they hold its notifications now (nil: it has none).
	ActiveTimeIntervals []string    `json:"active_time_intervals,omitempty"`
	MuteTimeIntervals   []string    `json:"mute_time_intervals,omitempty"`
	TimeHold            *TimeHold   `json:"time_hold,omitempty"`
	Routes              []RouteNode `json:"routes,omitempty"`
}

// InhibitRule is one inhibit rule as the caller gets it: its name (else its place in the list), the conditions of
// the alerts that inhibit (Source) and of those inhibited (Target) in matcher notation, and the labels that must be equal.
type InhibitRule struct {
	Name   string   `json:"name"`
	Source []string `json:"source"`
	Target []string `json:"target"`
	Equal  []string `json:"equal,omitempty"`
	// Unreadable is set when a condition of the rule could not be read, so it is not evaluated.
	Unreadable bool `json:"unreadable,omitempty"`
}

// SourceAlert names an alert of the store that meets an inhibit rule's source conditions, with the state the store
// holds it in: a silenced or inhibited alert inhibits as well.
type SourceAlert struct {
	Alertname   string `json:"alertname"`
	Fingerprint string `json:"fingerprint"`
	State       string `json:"state"`
}

// InhibitHit is an inhibit rule whose target conditions the labels meet, and what the store holds for its source.
type InhibitHit struct {
	InhibitRule
	// Predicted says an alert with these labels would be inhibited now by an alert of this cluster that is in the
	// store, whatever its own state.
	Predicted bool `json:"predicted"`
	// SourceAlerts meet the source conditions with the same value for every equal label (at most 5).
	SourceAlerts []SourceAlert `json:"source_alerts,omitempty"`
	SourceCount  int           `json:"source_count"`
	// EqualLabelsNotGiven are equal labels of the rule the labels did not give: they are compared as absent (the empty
	// value), as Alertmanager does for an alert without them; named so a value can be given if the alert carries one.
	EqualLabelsNotGiven []string `json:"equal_labels_not_given,omitempty"`
	Note                string   `json:"note,omitempty"`
	// looseCount counts the sources that match only when the equal labels not given are left out of the comparison.
	looseCount int
}

// ExplainSilence is an active or pending silence the labels meet.
type ExplainSilence struct {
	Silence
	// DependsOnLabelsNotGiven names labels the silence's conditions read that were not given: it covers the alert only if they hold.
	DependsOnLabelsNotGiven []string `json:"depends_on_labels_not_given,omitempty"`
}

// InhibitedByRef is the alert the store says inhibits one.
type InhibitedByRef struct {
	Fingerprint string `json:"fingerprint"`
	Alertname   string `json:"alertname,omitempty"`
}

// StoreAlert is an alert of the store with the given labels and what the store decided for it.
type StoreAlert struct {
	Fingerprint string           `json:"fingerprint"`
	State       string           `json:"state"`
	Receivers   []string         `json:"receivers,omitempty"`
	SilencedBy  []string         `json:"silenced_by,omitempty"`
	InhibitedBy []InhibitedByRef `json:"inhibited_by,omitempty"`
}

// ReceiverInfo is a receiver by name and the kinds of its integrations.
type ReceiverInfo struct {
	Name  string   `json:"name"`
	Kinds []string `json:"kinds"`
	// Routes is how many routes send to it.
	Routes int `json:"routes"`
	// Settings are its integrations' listed settings (AI_ALERT_ROUTING only), SettingsOmitted those past the cap.
	Settings        []Integration `json:"settings,omitempty"`
	SettingsOmitted int           `json:"settings_omitted,omitempty"`
}

// RouteMatch is one route an alert takes: the routes from the root to it.
type RouteMatch struct {
	Path     []string `json:"path"`
	Receiver string   `json:"receiver"`
	// ReceiverInherited: the matched route names no receiver and takes the one ReceiverFrom sets, the path from the
	// root to the nearest route above that names one.
	ReceiverInherited bool     `json:"receiver_inherited,omitempty"`
	ReceiverFrom      []string `json:"receiver_from,omitempty"`
	Continue          bool     `json:"continue,omitempty"`
	// GroupBy and the three timings are the route's values with the parent's taken where it sets none.
	// "..." in GroupBy means alerts are not grouped. TimingDefaults names the timings no route of the path set,
	// which carry Alertmanager's documented default.
	// An empty list is kept in the answer: every alert of the route in one group.
	GroupBy []string `json:"group_by"`
	// GroupByUnknown: the status gives the configuration rewritten, and a route's `group_by: []` is dropped from it
	// like a route that sets none, so a route that shows none under an ancestor that groups may inherit that grouping
	// or may group nothing (one group). GroupBy then holds the inherited value, which may be wrong.
	GroupByUnknown      bool      `json:"group_by_unknown,omitempty"`
	GroupWait           string    `json:"group_wait"`
	GroupInterval       string    `json:"group_interval"`
	RepeatInterval      string    `json:"repeat_interval"`
	TimingDefaults      []string  `json:"timing_defaults,omitempty"`
	ActiveTimeIntervals []string  `json:"active_time_intervals,omitempty"`
	MuteTimeIntervals   []string  `json:"mute_time_intervals,omitempty"`
	TimeHold            *TimeHold `json:"time_hold,omitempty"`
}

// RoutingExplain is where an alert with these labels goes.
type RoutingExplain struct {
	// Labels are the labels it was matched with: the asked ones and the cluster's label.
	Labels  map[string]string `json:"labels"`
	Matches []RouteMatch      `json:"matches"`
	// Intervals are the time intervals the routes taken name, as they stand at EvaluatedAt.
	Intervals   []IntervalState `json:"intervals,omitempty"`
	EvaluatedAt *time.Time      `json:"evaluated_at,omitempty"`
	// StoreTotal and StoreStates count every alert the store holds with these labels, also those Store leaves out;
	// StoreNote says when it leaves some out.
	StoreTotal  int            `json:"store_total,omitempty"`
	StoreStates map[string]int `json:"store_states,omitempty"`
	StoreNote   string         `json:"store_note,omitempty"`
	// Store is what the store holds for an alert with these labels, the firing ones first; its verdict is the one that counts, the rest is a reading of the configuration.
	Store []StoreAlert `json:"store,omitempty"`
	// StoreTimeNote says, where a route taken has time intervals, that Store does not tell of them.
	StoreTimeNote string    `json:"store_time_note,omitempty"`
	Notes         []string  `json:"notes,omitempty"`
	InhibitNote   string    `json:"inhibit_note,omitempty"`
	ConfigHash    string    `json:"config_hash,omitempty"`
	ReadAt        time.Time `json:"read_at"`
	// Inhibit are the inhibit rules whose target conditions the labels meet, with the alerts of this cluster in the store that would inhibit it.
	Inhibit  []InhibitHit     `json:"inhibit,omitempty"`
	Silences []ExplainSilence `json:"silences,omitempty"`
	// SilencesTotal counts the running and pending silences before Silences is cut; SilencesBlocking those of them
	// that mute these labels now (running, and covering them with the labels given).
	SilencesTotal    int  `json:"silences_total,omitempty"`
	SilencesBlocking *int `json:"silences_blocking,omitempty"`
	// EndedSilences cover the labels too but have ended: never part of Silences.
	EndedSilences *EndedSilences `json:"ended_silences,omitempty"`
}

// routingFacts reports AI_ALERT_ROUTING: off, the answers of the alert store hold what they held without it (no
// receiver setting, no ended silence, no inherited receiver on a matched route).
func routingFacts() bool { return pkgconfig.EnvSwitch("AI_ALERT_ROUTING") }

// RoutingResult is one read of the routing.
type RoutingResult struct {
	Route         RouteNode      `json:"route"`
	Receivers     []ReceiverInfo `json:"receivers"`
	TimeIntervals []string       `json:"time_intervals"`
	// Intervals are those of TimeIntervals with their definitions, as they stand at EvaluatedAt.
	Intervals    []IntervalState `json:"intervals,omitempty"`
	EvaluatedAt  *time.Time      `json:"evaluated_at,omitempty"`
	InhibitRules int             `json:"inhibit_rules"`
	Inhibit      []InhibitRule   `json:"inhibit,omitempty"`
	Nodes        int             `json:"nodes"`
	Truncated    bool            `json:"truncated,omitempty"`
	ConfigHash   string          `json:"config_hash,omitempty"`
	ReadAt       time.Time       `json:"read_at"`
	Explain      *RoutingExplain `json:"explain,omitempty"`
}

// amInhibit is one inhibit rule of Alertmanager's configuration, in both notations of its conditions.
type amInhibit struct {
	Name           string            `yaml:"name"`
	SourceMatch    map[string]string `yaml:"source_match"`
	SourceMatchRE  map[string]string `yaml:"source_match_re"`
	SourceMatchers []string          `yaml:"source_matchers"`
	TargetMatch    map[string]string `yaml:"target_match"`
	TargetMatchRE  map[string]string `yaml:"target_match_re"`
	TargetMatchers []string          `yaml:"target_matchers"`
	Equal          []string          `yaml:"equal"`
}

// amRoute and amConfig are the fields of Alertmanager's configuration read here.
type amRoute struct {
	Receiver       string            `yaml:"receiver"`
	GroupBy        []string          `yaml:"group_by"`
	GroupWait      string            `yaml:"group_wait"`
	GroupInterval  string            `yaml:"group_interval"`
	RepeatInterval string            `yaml:"repeat_interval"`
	Match          map[string]string `yaml:"match"`
	MatchRE        map[string]string `yaml:"match_re"`
	Matchers       []string          `yaml:"matchers"`
	ObjectMatchers [][]string        `yaml:"object_matchers"`
	Continue       bool              `yaml:"continue"`
	Routes         []amRoute         `yaml:"routes"`
	Active         []string          `yaml:"active_time_intervals"`
	Mute           []string          `yaml:"mute_time_intervals"`
}

type amNamed struct {
	Name      string      `yaml:"name"`
	Intervals []yaml.Node `yaml:"time_intervals"`
}

type amConfig struct {
	// Global is read for the receivers' settings alone, and not kept past the read.
	Global        map[string]interface{}   `yaml:"global"`
	Route         *amRoute                 `yaml:"route"`
	Receivers     []map[string]interface{} `yaml:"receivers"`
	InhibitRules  []yaml.Node              `yaml:"inhibit_rules"`
	TimeIntervals []amNamed                `yaml:"time_intervals"`
	MuteIntervals []amNamed                `yaml:"mute_time_intervals"`
}

type statusAnswer struct {
	Config struct {
		Original string `json:"original"`
	} `json:"config"`
}

// parsedMatcher is a matcher the tree's conditions parse to; ok is false for a text that is none.
type parsedMatcher struct {
	Matcher
	ok bool
}

var matcherOps = []string{"!=", "=~", "!~", "="}

// parseMatcher reads one entry of a route's matchers (name, operator, value; the value may be quoted).
func parseMatcher(text string) parsedMatcher {
	t := strings.TrimSpace(text)
	t = strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(t, "{"), "}"))
	// a quoted label name (UTF-8 names: `"foo.bar"="x"`) is read without its quotes, and may hold an operator
	from := 0
	if strings.HasPrefix(t, `"`) {
		for i := 1; i < len(t) && from == 0; i++ {
			switch t[i] {
			case '\\':
				i++
			case '"':
				from = i + 1
			}
		}
		if from == 0 {
			return parsedMatcher{}
		}
	}
	at, op := -1, ""
	for i := range t {
		if i < from {
			continue
		}
		for _, o := range matcherOps {
			if strings.HasPrefix(t[i:], o) {
				at, op = i, o
				break
			}
		}
		if at >= 0 {
			break
		}
	}
	if at <= 0 {
		return parsedMatcher{}
	}
	name := strings.TrimSpace(t[:at])
	if from > 0 {
		if strings.TrimSpace(t[from:at]) != "" {
			return parsedMatcher{}
		}
		name = strings.NewReplacer(`\"`, `"`, `\\`, `\`).Replace(t[1 : from-1])
	}
	value := strings.TrimSpace(t[at+len(op):])
	if len(value) >= 2 && value[0] == '"' && value[len(value)-1] == '"' {
		inner := value[1 : len(value)-1]
		if strings.Contains(strings.ReplaceAll(inner, `\"`, ""), `"`) {
			return parsedMatcher{} // more than one matcher on the line, or a quote not escaped: said as not read
		}
		value = strings.NewReplacer(`\"`, `"`, `\\`, `\`).Replace(inner)
	} else if strings.ContainsAny(value, `",`) {
		return parsedMatcher{}
	}
	m := Matcher{Name: name, Value: value, IsRegex: strings.Contains(op, "~"), IsEqual: !strings.HasPrefix(op, "!")}
	if m.IsRegex {
		if _, err := regexp.Compile("^(?:" + value + ")$"); err != nil {
			return parsedMatcher{}
		}
	}
	return parsedMatcher{Matcher: m, ok: name != ""}
}

// conditions are a route's own conditions, in the order of Alertmanager's notation, and those not readable.
func (r amRoute) conditions() (ms []parsedMatcher, unreadable []string) {
	add := func(text string) {
		if p := parseMatcher(text); p.ok {
			ms = append(ms, p)
		} else {
			unreadable = append(unreadable, cut(text, maxRoutingValue))
		}
	}
	keys := make([]string, 0, len(r.Match))
	for k := range r.Match {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		ms = append(ms, parsedMatcher{Matcher: Matcher{Name: k, Value: r.Match[k], IsEqual: true}, ok: true})
	}
	keys = keys[:0]
	for k := range r.MatchRE {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		m := Matcher{Name: k, Value: r.MatchRE[k], IsRegex: true, IsEqual: true}
		if _, err := regexp.Compile("^(?:" + m.Value + ")$"); err != nil {
			unreadable = append(unreadable, cut(k+"=~"+m.Value, maxRoutingValue))
			continue
		}
		ms = append(ms, parsedMatcher{Matcher: m, ok: true})
	}
	for _, t := range r.Matchers {
		add(t)
	}
	for _, o := range r.ObjectMatchers {
		if len(o) == 3 {
			add(o[0] + o[1] + `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(o[2]) + `"`)
		} else {
			unreadable = append(unreadable, cut(strings.Join(o, " "), maxRoutingValue))
		}
	}
	return ms, unreadable
}

func matcherText(m Matcher) string {
	m.Value = cut(m.Value, maxRoutingValue)
	return m.String()
}

// receiverKinds names the integrations a receiver has, from the keys of its configuration only.
func receiverKinds(rc map[string]interface{}) []string {
	seen := map[string]bool{}
	for key, val := range rc {
		if key == grafanaReceiverKV {
			items, _ := val.([]interface{})
			for _, it := range items {
				if m, ok := it.(map[string]interface{}); ok {
					if kind, ok := m["type"].(string); ok && kind != "" {
						seen[cut(kind, 40)] = true
					}
				}
			}
			continue
		}
		if kind, ok := strings.CutSuffix(key, "_configs"); ok && kind != "" {
			if items, ok := val.([]interface{}); ok && len(items) > 0 {
				seen[cut(kind, 40)] = true
			}
		}
	}
	kinds := make([]string, 0, len(seen))
	for k := range seen {
		kinds = append(kinds, k)
	}
	sort.Strings(kinds)
	if len(kinds) > maxReceiverKinds {
		kinds = kinds[:maxReceiverKinds]
	}
	return kinds
}

func clipNames(in []string) []string {
	if len(in) > maxIntervalNames {
		in = in[:maxIntervalNames]
	}
	out := make([]string, 0, len(in))
	for _, n := range in {
		out = append(out, cut(n, maxRoutingValue))
	}
	return out
}

type treeBuilder struct {
	nodes     int
	truncated bool
	perRecv   map[string]int
}

func (b *treeBuilder) build(r amRoute, parent string, depth int, inherited grouping) RouteNode {
	b.nodes++
	node := RouteNode{Receiver: r.Receiver, Continue: r.Continue}
	if node.Receiver == "" {
		node.Receiver, node.Inherited = parent, parent != ""
	}
	node.Receiver = cut(node.Receiver, maxRoutingValue)
	b.perRecv[node.Receiver]++
	ms, bad := r.conditions()
	for i, m := range ms {
		if i >= maxRouteMatchers {
			b.truncated = true
			break
		}
		node.Matchers = append(node.Matchers, matcherText(m.Matcher))
	}
	node.Matchers = append(node.Matchers, bad...)
	g := inherited.under(r)
	node.GroupBy = clipNames(g.groupBy)
	node.GroupByUnknown = g.groupByUnknown
	node.GroupWait, node.GroupInterval, node.RepeatInterval = cut(r.GroupWait, 40), cut(r.GroupInterval, 40), cut(r.RepeatInterval, 40)
	node.ActiveTimeIntervals = clipNames(r.Active)
	node.MuteTimeIntervals = clipNames(r.Mute)
	for _, child := range r.Routes {
		if b.nodes >= maxRouteNodes || depth >= maxRoutingDepth {
			b.truncated = true
			break
		}
		node.Routes = append(node.Routes, b.build(child, node.Receiver, depth+1, g))
	}
	return node
}

// labelsMatch reports whether every readable condition of the route holds for labels; an unreadable one does not.
func (r amRoute) labelsMatch(labels map[string]string) (bool, bool) {
	ms, bad := r.conditions()
	if len(bad) > 0 {
		return false, true
	}
	for _, m := range ms {
		if !m.matches(labels[m.Name]) {
			return false, false
		}
	}
	return true, false
}

type explainer struct {
	labels  map[string]string
	matches []RouteMatch
	skipped bool
	visited int
}

// grouping is what a route takes from its parents: group_by and the three timings, each from the nearest route
// that sets it.
type grouping struct {
	groupBy                     []string
	groupWait, interval, repeat string
	// groupByUnknown: a route below the one that set groupBy shows none (see RouteMatch.GroupByUnknown).
	groupByUnknown bool
}

// Alertmanager's documented defaults of the timings no route sets.
const (
	defaultGroupWait      = "30s"
	defaultGroupInterval  = "5m"
	defaultRepeatInterval = "4h"
)

func (g grouping) under(r amRoute) grouping {
	if r.GroupBy != nil {
		g.groupBy, g.groupByUnknown = r.GroupBy, false
	} else if len(g.groupBy) > 0 {
		g.groupByUnknown = true
	}
	if r.GroupWait != "" {
		g.groupWait = r.GroupWait
	}
	if r.GroupInterval != "" {
		g.interval = r.GroupInterval
	}
	if r.RepeatInterval != "" {
		g.repeat = r.RepeatInterval
	}
	return g
}

// walk is Alertmanager's route matching: a route that matches tries its children in order, a child that matches and
// does not continue ends the search, and a route none of whose children matched is itself the match.
func (e *explainer) walk(r amRoute, parent string, from, path []string, depth int, inherited grouping) []RouteMatch {
	e.visited++
	recv := r.Receiver
	if recv == "" {
		recv = parent
	}
	g := inherited.under(r)
	label := cut(recv, maxRoutingValue)
	if ms, _ := r.conditions(); len(ms) > 0 {
		parts := make([]string, 0, len(ms))
		for _, m := range ms {
			parts = append(parts, matcherText(m.Matcher))
		}
		label = strings.Join(parts, ",")
		if len(label) > maxRoutingValue {
			label = cut(label, maxRoutingValue)
		}
	} else if depth == 0 {
		label = "(root)"
	}
	path = append(append([]string{}, path...), label)
	if r.Receiver != "" {
		from = path
	}
	var all []RouteMatch
	if depth < maxRoutingDepth {
		for _, child := range r.Routes {
			if e.visited >= maxRouteNodes*4 {
				break
			}
			ok, unreadable := child.labelsMatch(e.labels)
			if unreadable {
				e.skipped = true
			}
			if !ok {
				continue
			}
			got := e.walk(child, recv, from, path, depth+1, g)
			all = append(all, got...)
			if len(got) > 0 && !child.Continue {
				break
			}
		}
	}
	if len(all) == 0 {
		m := RouteMatch{Path: path, Receiver: cut(recv, maxRoutingValue), Continue: r.Continue, GroupBy: clipNames(g.groupBy), GroupByUnknown: g.groupByUnknown,
			GroupWait: cut(g.groupWait, 40), GroupInterval: cut(g.interval, 40), RepeatInterval: cut(g.repeat, 40),
			ActiveTimeIntervals: clipNames(r.Active), MuteTimeIntervals: clipNames(r.Mute)}
		if r.Receiver == "" && recv != "" && routingFacts() {
			m.ReceiverInherited, m.ReceiverFrom = true, from
		}
		if m.GroupWait == "" {
			m.GroupWait, m.TimingDefaults = defaultGroupWait, append(m.TimingDefaults, "group_wait")
		}
		if m.GroupInterval == "" {
			m.GroupInterval, m.TimingDefaults = defaultGroupInterval, append(m.TimingDefaults, "group_interval")
		}
		if m.RepeatInterval == "" {
			m.RepeatInterval, m.TimingDefaults = defaultRepeatInterval, append(m.TimingDefaults, "repeat_interval")
		}
		all = append(all, m)
	}
	return all
}

// routingProbeEvery is how long an answer of RoutingServed stands; routingProbeWait is the longest one probe takes.
const (
	routingProbeEvery = time.Minute
	routingProbeWait  = 2 * time.Second
)

// RoutingServed reports whether the store serves its status with a configuration, which Routing reads. The answer
// (a failure too) stands a minute, so the cluster features ask the store once in that time whoever asks.
func (s *Store) RoutingServed() bool {
	if s == nil {
		return false
	}
	s.routeMu.Lock()
	if (!s.routeAt.IsZero() && time.Since(s.routeAt) < routingProbeEvery) || s.routeBusy {
		// a probe already running answers later: the last answer stands meanwhile, and nobody waits on the store here
		ok := s.routeOK
		s.routeMu.Unlock()
		return ok
	}
	s.routeBusy = true
	s.routeMu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), routingProbeWait)
	defer cancel()
	ok := false
	if body, err := s.get(ctx, "/api/v2/status", nil); err == nil {
		var st statusAnswer
		ok = json.Unmarshal(body, &st) == nil && strings.TrimSpace(st.Config.Original) != ""
	}
	s.routeMu.Lock()
	s.routeAt, s.routeOK, s.routeBusy = time.Now(), ok, false
	s.routeMu.Unlock()
	return ok
}

// Routing reads cluster id's store routing. With an alert name or label values in q it also says which routes such an
// alert takes, with the cluster label the store's alerts of this cluster carry.
func (s *Store) Routing(ctx context.Context, id string, q Query) (RoutingResult, error) {
	value, ok := s.cfg.Clusters[id]
	if !ok {
		return RoutingResult{}, ErrNotConfigured
	}
	if q.State != "" {
		return RoutingResult{}, fmt.Errorf("%w: routing takes no state", ErrInvalidRequest)
	}
	if err := q.Check(); err != nil {
		return RoutingResult{}, err
	}
	p, err := s.parsedRouting(ctx)
	if err != nil {
		return RoutingResult{}, err
	}
	res := p.res
	if !q.Settings { // the screen's read: the receivers by name and kind alone
		res.Receivers = make([]ReceiverInfo, len(p.res.Receivers))
		for i, r := range p.res.Receivers {
			r.Settings, r.SettingsOmitted = nil, 0
			res.Receivers[i] = r
		}
	}
	now := s.clock()
	res.Route = p.intervals.annotate(res.Route, now)
	if len(res.TimeIntervals) > 0 {
		at := now.UTC()
		// the names routes use come first: past the most a list holds, it is one nothing refers to that is left out
		res.Intervals, res.EvaluatedAt = p.intervals.states(append(usedNames(res.Route, nil), res.TimeIntervals...), now), &at
	}
	if q.AlertName != "" || len(q.Labels) > 0 {
		labels := map[string]string{}
		for k, v := range q.Labels {
			labels[k] = v
		}
		if q.AlertName != "" {
			labels["alertname"] = q.AlertName
		}
		if value != "" {
			labels[s.cfg.ClusterLabel] = value
		}
		ex, err := s.explain(ctx, id, p, labels, now)
		if err != nil {
			return RoutingResult{}, err
		}
		res.Explain = ex
	}
	return res, nil
}

// routingCacheFor is how long a read of the store's configuration stands: it changes only on a reload, so a
// crowd of questions reads it once; silences and alerts are never kept.
const routingCacheFor = 30 * time.Second

// parsedRouting is what is kept of a read of the configuration: the structure and, of the receivers' settings, the
// listed fields alone (receiver_settings.go). The configuration's text and every other setting are gone when the read
// that made this ends.
type parsedRouting struct {
	res       RoutingResult
	route     amRoute
	inhibit   []amInhibit
	rules     []InhibitRule
	intervals intervalSet
	uses      map[intervalUse]int
	at        time.Time
}

// usedNames are the interval names the routes of the tree use, in the order of the tree.
func usedNames(n RouteNode, into []string) []string {
	into = append(append(into, n.MuteTimeIntervals...), n.ActiveTimeIntervals...)
	for _, child := range n.Routes {
		into = usedNames(child, into)
	}
	return into
}

func (s *Store) clock() time.Time {
	if s.now != nil {
		return s.now()
	}
	return time.Now()
}

// parsedRouting gives the configuration read within routingCacheFor, else reads it once for everyone asking.
func (s *Store) parsedRouting(ctx context.Context) (*parsedRouting, error) {
	s.routeMu.Lock()
	if p := s.parsed; p != nil && s.clock().Sub(p.at) < routingCacheFor {
		s.routeMu.Unlock()
		return p, nil
	}
	s.routeMu.Unlock()
	ch := s.readFlight.DoChan("routing", func() (interface{}, error) {
		s.routeMu.Lock()
		if p := s.parsed; p != nil && s.clock().Sub(p.at) < routingCacheFor {
			s.routeMu.Unlock()
			return p, nil
		}
		s.routeMu.Unlock()
		// no caller's cancel ends the read (the first caller's would fail the others waiting); the store client's timeout does
		p, err := s.readRouting(context.WithoutCancel(ctx))
		if err != nil {
			return nil, err
		}
		s.routeMu.Lock()
		s.parsed = p
		s.routeMu.Unlock()
		return p, nil
	})
	// a caller that leaves leaves alone: the read goes on for the others
	select {
	case r := <-ch:
		if r.Err != nil {
			return nil, r.Err
		}
		return r.Val.(*parsedRouting), nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func inhibitRuleOf(r amInhibit, n int) InhibitRule {
	name := cut(r.Name, maxRoutingValue)
	if name == "" {
		name = fmt.Sprintf("#%d", n+1)
	}
	out := InhibitRule{Name: name, Source: []string{}, Target: []string{}}
	for _, side := range []struct {
		r    amRoute
		into *[]string
	}{{amRoute{Match: r.SourceMatch, MatchRE: r.SourceMatchRE, Matchers: r.SourceMatchers}, &out.Source},
		{amRoute{Match: r.TargetMatch, MatchRE: r.TargetMatchRE, Matchers: r.TargetMatchers}, &out.Target}} {
		ms, bad := side.r.conditions()
		for i, m := range ms {
			if i >= maxRouteMatchers {
				break
			}
			*side.into = append(*side.into, matcherText(m.Matcher))
		}
		*side.into = append(*side.into, bad...)
		if len(bad) > 0 {
			out.Unreadable = true
		}
	}
	out.Equal = clipNames(r.Equal)
	return out
}

func (s *Store) readRouting(ctx context.Context) (*parsedRouting, error) {
	body, err := s.get(ctx, "/api/v2/status", nil)
	if err != nil {
		return nil, err
	}
	var st statusAnswer
	if err := json.Unmarshal(body, &st); err != nil {
		return nil, fmt.Errorf("alert store: unreadable status: %w", err)
	}
	if strings.TrimSpace(st.Config.Original) == "" {
		return nil, ErrNoConfig
	}
	sum := sha256.Sum256([]byte(st.Config.Original))
	var cfg amConfig
	if err := yaml.Unmarshal([]byte(st.Config.Original), &cfg); err != nil {
		return nil, fmt.Errorf("alert store: the routing is unreadable")
	}
	if cfg.Route == nil {
		return nil, fmt.Errorf("alert store: the routing is unreadable (no route)")
	}
	b := &treeBuilder{perRecv: map[string]int{}}
	res := RoutingResult{Route: b.build(*cfg.Route, "", 0, grouping{}), Receivers: []ReceiverInfo{}, TimeIntervals: []string{}}
	res.Nodes, res.Truncated = b.nodes, b.truncated
	// personal data is not masked here: tool-server masks the whole answer at once, with one number for each address
	settings, masks := routingFacts(), redact.FromEnv()
	masks.PII = false
	for _, rc := range cfg.Receivers {
		name, _ := rc["name"].(string)
		if name == "" {
			continue
		}
		name = cut(name, maxRoutingValue)
		info := ReceiverInfo{Name: name, Kinds: receiverKinds(rc), Routes: b.perRecv[name]}
		if settings {
			info.Settings, info.SettingsOmitted = receiverSettings(rc, cfg.Global, masks)
		}
		res.Receivers = append(res.Receivers, info)
	}
	sort.Slice(res.Receivers, func(i, j int) bool { return res.Receivers[i].Name < res.Receivers[j].Name })
	names, intervals := map[string]bool{}, intervalSet{}
	for _, n := range append(append([]amNamed{}, cfg.TimeIntervals...), cfg.MuteIntervals...) {
		if n.Name != "" {
			name := cut(n.Name, maxRoutingValue)
			names[name] = true
			intervals.add(name, n.Intervals)
		}
	}
	for n := range names {
		res.TimeIntervals = append(res.TimeIntervals, n)
	}
	sort.Strings(res.TimeIntervals)
	if len(res.TimeIntervals) > maxIntervalNames {
		res.TimeIntervals = res.TimeIntervals[:maxIntervalNames]
	}
	res.InhibitRules = len(cfg.InhibitRules)
	p := &parsedRouting{route: *cfg.Route, intervals: intervals, uses: countUses(res.Route, map[intervalUse]int{}), at: s.clock()}
	for i := range cfg.InhibitRules {
		var r amInhibit
		if err := cfg.InhibitRules[i].Decode(&r); err != nil {
			p.inhibit = append(p.inhibit, amInhibit{})
			p.rules = append(p.rules, InhibitRule{Name: fmt.Sprintf("#%d", i+1), Source: []string{}, Target: []string{}, Unreadable: true})
		} else {
			p.inhibit = append(p.inhibit, r)
			p.rules = append(p.rules, inhibitRuleOf(r, i))
		}
		if len(p.rules) >= maxInhibitRules {
			break
		}
	}
	res.Inhibit = p.rules
	res.ConfigHash = hex.EncodeToString(sum[:])[:12]
	res.ReadAt = p.at.UTC()
	p.res = res
	return p, nil
}
