package alerts

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

// Routing reads the alert store's routing: the route tree, the receivers by name and kind, and for an alert's labels
// the routes it takes. The store's status answer holds the whole configuration, secrets masked or not; only the
// structure is read from it here, and no receiver setting (URL, token, address, channel) is ever kept or returned.

const (
	maxRouteNodes     = 500
	maxRouteMatchers  = 20
	maxReceiverKinds  = 10
	maxIntervalNames  = 100
	maxRoutingDepth   = 20
	maxRoutingValue   = 200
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
	GroupBy  []string `json:"group_by,omitempty"`
	// ActiveTimeIntervals and MuteTimeIntervals name the time intervals; whether one is running now is not read.
	ActiveTimeIntervals []string    `json:"active_time_intervals,omitempty"`
	MuteTimeIntervals   []string    `json:"mute_time_intervals,omitempty"`
	Routes              []RouteNode `json:"routes,omitempty"`
}

// ReceiverInfo is a receiver by name and the kinds of its integrations.
type ReceiverInfo struct {
	Name  string   `json:"name"`
	Kinds []string `json:"kinds"`
	// Routes is how many routes send to it.
	Routes int `json:"routes"`
}

// RouteMatch is one route an alert takes: the routes from the root to it.
type RouteMatch struct {
	Path                []string `json:"path"`
	Receiver            string   `json:"receiver"`
	Continue            bool     `json:"continue,omitempty"`
	GroupBy             []string `json:"group_by,omitempty"`
	ActiveTimeIntervals []string `json:"active_time_intervals,omitempty"`
	MuteTimeIntervals   []string `json:"mute_time_intervals,omitempty"`
}

// RoutingExplain is where an alert with these labels goes.
type RoutingExplain struct {
	// Labels are the labels it was matched with: the asked ones and the cluster's label.
	Labels  map[string]string `json:"labels"`
	Matches []RouteMatch      `json:"matches"`
	Notes   []string          `json:"notes,omitempty"`
}

// RoutingResult is one read of the routing.
type RoutingResult struct {
	Route         RouteNode       `json:"route"`
	Receivers     []ReceiverInfo  `json:"receivers"`
	TimeIntervals []string        `json:"time_intervals"`
	InhibitRules  int             `json:"inhibit_rules"`
	Nodes         int             `json:"nodes"`
	Truncated     bool            `json:"truncated,omitempty"`
	Explain       *RoutingExplain `json:"explain,omitempty"`
}

// amRoute and amConfig are the fields of Alertmanager's configuration read here.
type amRoute struct {
	Receiver       string            `yaml:"receiver"`
	GroupBy        []string          `yaml:"group_by"`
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
	Name string `yaml:"name"`
}

type amConfig struct {
	Route         *amRoute                 `yaml:"route"`
	Receivers     []map[string]interface{} `yaml:"receivers"`
	InhibitRules  []interface{}            `yaml:"inhibit_rules"`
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
	at, op := -1, ""
	for i := range t {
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
	value := strings.TrimSpace(t[at+len(op):])
	if len(value) >= 2 && value[0] == '"' && value[len(value)-1] == '"' {
		value = strings.NewReplacer(`\"`, `"`, `\\`, `\`).Replace(value[1 : len(value)-1])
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

func (b *treeBuilder) build(r amRoute, parent string, depth int) RouteNode {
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
	node.GroupBy = clipNames(r.GroupBy)
	node.ActiveTimeIntervals = clipNames(r.Active)
	node.MuteTimeIntervals = clipNames(r.Mute)
	for _, child := range r.Routes {
		if b.nodes >= maxRouteNodes || depth >= maxRoutingDepth {
			b.truncated = true
			break
		}
		node.Routes = append(node.Routes, b.build(child, node.Receiver, depth+1))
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

// walk is Alertmanager's route matching: a route that matches tries its children in order, a child that matches and
// does not continue ends the search, and a route none of whose children matched is itself the match.
func (e *explainer) walk(r amRoute, parent string, groupBy []string, path []string, depth int) []RouteMatch {
	e.visited++
	if r.GroupBy != nil {
		groupBy = r.GroupBy
	}
	recv := r.Receiver
	if recv == "" {
		recv = parent
	}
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
			got := e.walk(child, recv, groupBy, path, depth+1)
			all = append(all, got...)
			if len(got) > 0 && !child.Continue {
				break
			}
		}
	}
	if len(all) == 0 {
		all = append(all, RouteMatch{Path: path, Receiver: cut(recv, maxRoutingValue), Continue: r.Continue,
			GroupBy: clipNames(groupBy), ActiveTimeIntervals: clipNames(r.Active), MuteTimeIntervals: clipNames(r.Mute)})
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
	body, err := s.get(ctx, "/api/v2/status", nil)
	if err != nil {
		return RoutingResult{}, err
	}
	var st statusAnswer
	if err := json.Unmarshal(body, &st); err != nil {
		return RoutingResult{}, fmt.Errorf("alert store: unreadable status: %w", err)
	}
	if strings.TrimSpace(st.Config.Original) == "" {
		return RoutingResult{}, fmt.Errorf("alert store: %w", ErrNotServed)
	}
	var cfg amConfig
	if err := yaml.Unmarshal([]byte(st.Config.Original), &cfg); err != nil {
		return RoutingResult{}, fmt.Errorf("alert store: the routing is unreadable")
	}
	if cfg.Route == nil {
		return RoutingResult{}, fmt.Errorf("alert store: the routing is unreadable (no route)")
	}
	b := &treeBuilder{perRecv: map[string]int{}}
	res := RoutingResult{Route: b.build(*cfg.Route, "", 0), Receivers: []ReceiverInfo{}, TimeIntervals: []string{}}
	res.Nodes, res.Truncated = b.nodes, b.truncated
	for _, rc := range cfg.Receivers {
		name, _ := rc["name"].(string)
		if name == "" {
			continue
		}
		name = cut(name, maxRoutingValue)
		res.Receivers = append(res.Receivers, ReceiverInfo{Name: name, Kinds: receiverKinds(rc), Routes: b.perRecv[name]})
	}
	sort.Slice(res.Receivers, func(i, j int) bool { return res.Receivers[i].Name < res.Receivers[j].Name })
	names := map[string]bool{}
	for _, n := range append(append([]amNamed{}, cfg.TimeIntervals...), cfg.MuteIntervals...) {
		if n.Name != "" {
			names[cut(n.Name, maxRoutingValue)] = true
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
		e := &explainer{labels: labels}
		ex := &RoutingExplain{Labels: labels, Matches: e.walk(*cfg.Route, "", nil, nil, 0)}
		if e.skipped {
			ex.Notes = append(ex.Notes, "A route with a condition that could not be read was skipped, so the match may be incomplete.")
		}
		ex.Notes = append(ex.Notes, "Matched on the labels given plus the cluster label; labels the alert also carries but were not given may change the match. A mute or active time interval is named, not evaluated.")
		res.Explain = ex
	}
	return res, nil
}
