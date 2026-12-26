package alertengine

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/types"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/eventtime"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/redact"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// Bounds of an event rule's read: the events of one cluster a round, the bytes of a message held for the regex and of a
// name, and the runes of the message an alert carries. A longer message is masked in its first redactedBytes before it
// is cut, so that a secret the cut would open does not go unmasked.
const (
	maxWarningEvents   = 5000
	heldMessageBytes   = 1 << 10
	heldNameBytes      = 256
	redactedBytes      = 4 << 10
	alertMessageRunes  = 500
	sampleGap          = alertrules.MaxWindow / 60 * time.Second
	sampleKeepDuration = alertrules.MaxWindow * time.Second
	retryShare         = 30 * time.Second
)

// heldEvent is what an event rule reads of one Warning event.
type heldEvent struct {
	uid                        types.UID
	namespace, kind, name      string
	reason, eventType, message string
	first, last                time.Time
	count                      int32
	series                     bool
}

func hold(e *corev1.Event) heldEvent {
	first, last, count := eventtime.Seen(e)
	if last.IsZero() {
		last = e.CreationTimestamp.Time
	}
	if first.IsZero() {
		first = last
	}
	message := e.Message
	if len(message) > heldMessageBytes {
		message = clip(masked(clip(message, redactedBytes)), heldMessageBytes)
	}
	o := e.InvolvedObject
	name := func(s string) string { return clip(s, heldNameBytes) }
	return heldEvent{uid: e.UID, namespace: name(o.Namespace), kind: name(o.Kind), name: name(o.Name), reason: name(e.Reason), eventType: name(e.Type),
		message: message, first: first, last: last, count: count, series: e.Series != nil}
}

// clip is at most n bytes of s, a copy of its own when cut, so that the rest of s is not kept.
func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return strings.Clone(strings.ToValidUTF8(s[:n], ""))
}

// masked is a message with its credentials masked; a key block whose end is not in the text is left out whole.
func masked(m string) string {
	clean, _ := redact.Text(m, messageRedaction)
	if i := strings.Index(clean, "-----BEGIN"); i >= 0 {
		clean = strings.Clone(clean[:i])
	}
	return clean
}

// sample is an event's count and last time as one read saw them.
type sample struct {
	seen, last int64
	count      int32
}

// clusterEvents is the one read of a cluster's Warning events that its event rules share, and what earlier reads saw
// of each event's count.
type clusterEvents struct {
	mu sync.Mutex
	// read is when the last read began; a rule whose turn is not after it takes its answer.
	read     time.Time
	events   []heldEvent
	complete bool
	err      error
	samples  map[types.UID][]sample
	// reads are when the lists that were whole began, thinned as the samples are.
	reads []int64
}

// eventSnapshot is one read, with the counts each event had before it; neither is changed afterwards.
type eventSnapshot struct {
	at       time.Time
	events   []heldEvent
	samples  map[types.UID][]sample
	reads    []int64
	complete bool
}

type eventSource struct {
	mu       sync.Mutex
	clusters map[string]*clusterEvents
}

func (es *eventSource) of(clusterID string) *clusterEvents {
	es.mu.Lock()
	defer es.mu.Unlock()
	if es.clusters == nil {
		es.clusters = map[string]*clusterEvents{}
	}
	c := es.clusters[clusterID]
	if c == nil {
		c = &clusterEvents{}
		es.clusters[clusterID] = c
	}
	return c
}

// keep drops what was read of clusters that have no event rule any more.
func (es *eventSource) keep(live map[string]bool) {
	es.mu.Lock()
	defer es.mu.Unlock()
	for id := range es.clusters {
		if !live[id] {
			delete(es.clusters, id)
		}
	}
}

type listEvents func(ctx context.Context, max int, keep func(*corev1.Event)) (bool, error)

// snapshot gives the read for the turn at, making it when no rule of the cluster has yet.
func (c *clusterEvents) snapshot(ctx context.Context, at time.Time, now func() time.Time, list listEvents) (eventSnapshot, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	// a read after now is one the database's clock has since gone back behind
	if c.read.IsZero() || c.read.Before(at) || c.read.After(now()) {
		started := now()
		// the last read's events are let go before the next are held
		c.read, c.events = time.Time{}, nil
		var events []heldEvent
		complete, err := list(ctx, maxWarningEvents, func(e *corev1.Event) { events = append(events, hold(e)) })
		if err != nil && errors.Is(ctx.Err(), context.Canceled) {
			// a read cut with the session answers no other rule; one that ran out of time answers the round
			return eventSnapshot{}, err
		}
		c.read, c.complete, c.err = started, complete, err
		if err == nil {
			c.events = events
			// what was not listed for the cap may still be there, so a short read forgets nothing
			if complete {
				c.note(started)
			}
		}
	}
	if c.err != nil {
		return eventSnapshot{}, c.err
	}
	// both are replaced by the next read, never changed
	return eventSnapshot{at: c.read, events: c.events, samples: c.samples, reads: c.reads, complete: c.complete}, nil
}

// note records the counts of the read at now: a sample when a count changed, one baseline kept past the longest window,
// and nothing of an event that is gone.
func (c *clusterEvents) note(now time.Time) {
	next := make(map[types.UID][]sample, len(c.events))
	oldest := now.Add(-sampleKeepDuration).Unix()
	for _, e := range c.events {
		had := c.samples[e.uid]
		if n := len(had); n == 0 || had[n-1].count != e.count && now.Unix()-had[n-1].seen >= int64(sampleGap/time.Second)-1 {
			// a new slice, of the size it needs: an earlier snapshot still reads the old one
			grown := make([]sample, n+1)
			copy(grown, had)
			grown[n] = sample{seen: now.Unix(), last: e.last.Unix(), count: e.count}
			had = grown
		}
		for len(had) >= 2 && had[1].seen <= oldest {
			had = had[1:]
		}
		next[e.uid] = had
	}
	c.samples = next
	if n := len(c.reads); n == 0 || now.Unix()-c.reads[n-1] >= int64(sampleGap/time.Second)-1 {
		c.reads = append(slices.Clip(c.reads), now.Unix())
	}
	for len(c.reads) >= 2 && c.reads[1] <= oldest {
		c.reads = c.reads[1:]
	}
}

// covered says a whole list was read at most tolerance before start, or at it: the counts then are known from there.
func covered(reads []int64, start time.Time, tolerance time.Duration) bool {
	i, found := slices.BinarySearch(reads, start.Unix())
	if found {
		return true
	}
	return i > 0 && start.Unix()-reads[i-1] <= int64(tolerance/time.Second)
}

// windowCount is how many times e happened in the window before now. atLeast says the reads do not reach back to the
// window's start, so there may have been more: what is then counted is what the reads inside the window saw added.
func windowCount(e heldEvent, had []sample, reads []int64, now time.Time, window, tolerance time.Duration) (n int, atLeast bool) {
	start := now.Add(-window)
	if e.last.Before(start) {
		return 0, false
	}
	if !e.first.Before(start) {
		return max(1, int(e.count)), false
	}
	var base, within *sample
	for i := range had {
		if had[i].seen > start.Unix() {
			within = &had[i]
			break
		}
		base = &had[i]
	}
	if base == nil || !covered(reads, start, tolerance) {
		base, atLeast = within, true
	}
	if base == nil {
		return 1, true
	}
	inc := int64(e.count) - int64(base.count)
	// a series writer updates seldom: its increase is spread over the time it came in
	if gap := e.last.Unix() - base.last; e.series && gap > int64(window/time.Second) && inc > 0 {
		inc = inc * int64(window/time.Second) / gap
	}
	return int(max(1, inc)), atLeast
}

// eventFilter is a rule's event_match, ready to test events.
type eventFilter struct {
	m  alertrules.EventMatch
	re *regexp.Regexp
}

func newEventFilter(m alertrules.EventMatch) (eventFilter, error) {
	f := eventFilter{m: m}
	if m.MessageRegex != "" {
		re, err := regexp.Compile(m.MessageRegex)
		if err != nil {
			return f, fmt.Errorf("message_regex: %w", err)
		}
		f.re = re
	}
	return f, nil
}

func listed(list []string, v string) bool { return len(list) == 0 || slices.Contains(list, v) }

func (f eventFilter) match(e heldEvent) bool {
	return listed(f.m.Reasons, e.reason) && listed(f.m.Types, e.eventType) && listed(f.m.Kinds, e.kind) &&
		listed(f.m.InvolvedNames, e.name) && listed(f.m.Namespaces.Include, e.namespace) &&
		!slices.Contains(f.m.Namespaces.Exclude, e.namespace) && (f.re == nil || f.re.MatchString(e.message))
}

// groupLabels are the group_by values of an event; what it does not name is left out.
func groupLabels(groupBy []string, e heldEvent) map[string]string {
	out := map[string]string{}
	for _, key := range groupBy {
		var v string
		switch key {
		case "namespace":
			v = e.namespace
		case "kind":
			v = e.kind
		case "name":
			v = e.name
		case "reason":
			v = e.reason
		}
		if v != "" {
			out[key] = cut(v, alertrules.MaxLabelBytes/4)
		}
	}
	return out
}

type eventGroup struct {
	labels  map[string]string
	count   int
	atLeast bool
	newest  heldEvent
}

// judgeEvents counts a rule's groups over one read: those at the threshold are series, and those below it whose count
// may be higher than was seen are unknown.
func judgeEvents(rule alertrules.Rule, snap eventSnapshot, clusterValue, clusterName string) (out []Series, unknown []map[string]string, err error) {
	filter, err := newEventFilter(rule.EventMatch)
	if err != nil {
		return nil, nil, err
	}
	window := time.Duration(rule.WindowS) * time.Second
	groups := map[string]*eventGroup{}
	for _, e := range snap.events {
		if !filter.match(e) {
			continue
		}
		n, atLeast := windowCount(e, snap.samples[e.uid], snap.reads, snap.at, window, interval(rule)+sampleGap)
		if n == 0 {
			continue
		}
		labels := groupLabels(rule.GroupBy, e)
		key := Fingerprint(rule.ID, labels)
		g := groups[key]
		if g == nil {
			g = &eventGroup{labels: labels, newest: e}
			groups[key] = g
		}
		g.count += n
		g.atLeast = g.atLeast || atLeast
		if e.last.After(g.newest.last) || e.last.Equal(g.newest.last) && e.uid < g.newest.uid {
			g.newest = e
		}
	}
	keys := slices.Sorted(maps.Keys(groups))
	room := annotationRoom(len(keys))
	for _, key := range keys {
		g := groups[key]
		value := float64(g.count)
		data := alertrules.ExpandData{Labels: g.labels, ExternalLabels: map[string]string{alertrules.LabelCluster: clusterName}, Value: value}
		labels := BuildLabels(rule, g.labels, expandAll(rule.Labels, data, alertrules.MaxLabelBytes), clusterValue, clusterName)
		switch {
		case g.count >= rule.Threshold:
			// one more than the rule may have is enough for it to fail
			if len(out) > MaxSeriesPerRule {
				continue
			}
			annotations, _ := expandAnnotations(rule.Annotations, data, room)
			if msg := eventMessage(g.newest.message); msg != "" {
				annotations[alertrules.AnnotationEventMessage] = msg
			}
			out = append(out, Series{Labels: labels, Value: value, Annotations: annotations})
		case g.atLeast:
			unknown = append(unknown, labels)
		}
	}
	return out, unknown, nil
}

// eventMessage is a message as an alert carries it: masked, then cut, so that no part of a masked value is left.
func eventMessage(m string) string {
	return cut(strings.TrimSpace(masked(m)), alertMessageRunes)
}

// overCap says which namespace wrote most of a read that was cut at the cap.
func overCap(events []heldEvent) string {
	by := map[string]int{}
	for _, e := range events {
		by[e.namespace]++
	}
	top, most := "", 0
	for _, ns := range slices.Sorted(maps.Keys(by)) {
		if by[ns] > most {
			top, most = ns, by[ns]
		}
	}
	if top == "" {
		top = "(cluster-scoped objects)"
	}
	return fmt.Sprintf("the cluster holds more than %d Warning events, so event rules cannot count them; most of those read are in namespace %s (%d)", maxWarningEvents, top, most)
}

// eventResult reads the cluster's Warning events, or takes the round's read, and judges the rule over them.
func (s *session) eventResult(ctx context.Context, rule alertrules.Rule, clusterName string, at time.Time, between bool) EvalResult {
	res := EvalResult{StoreLabel: StoreLabelEvents, ClusterName: clusterName}
	limited, cancel := context.WithTimeout(ctx, min(interval(rule)/2, queryMost))
	defer cancel()
	// An evaluation between turns, a failed rule tried again above all, takes a read just made, its error included: each
	// has a time of its own and would otherwise list the whole cluster again.
	turn := at
	if between {
		turn = at.Add(-retryShare)
	}
	snap, err := s.events.of(rule.ClusterID).snapshot(limited, turn, s.now, s.e.reader.EngineWarningEvents)
	switch {
	case apierrors.IsForbidden(err):
		res.Failure = &Failure{Class: FailureProxyForbidden, Message: "the cluster refused the read of its events: apply the RBAC of scripts/render-target-rbac.sh: " + response.Public(err)}
	case err != nil:
		res.Failure = failureOf(err)
	case !snap.complete:
		res.Failure = &Failure{Class: FailureLimit, Message: overCap(snap.events)}
	default:
		series, unknown, jerr := judgeEvents(rule, snap, "", clusterName)
		switch {
		case jerr != nil:
			res.Failure = &Failure{Class: FailureQuery, Message: jerr.Error()}
		case labelBytes(series) > k8s.EngineAnswerMaxBytes:
			res.Failure = &Failure{Class: FailureLimit, Message: fmt.Sprintf("the labels of the series, with the rule's, come to more than %d MiB", k8s.EngineAnswerMaxBytes>>20)}
		default:
			res.Series, res.Unknown = series, unknown
		}
	}
	return res
}

// EventPreview is what a rule's event_match and group_by find among events: the events matched, the groups they make,
// and whether one of them is counted as a series.
func EventPreview(rule alertrules.Rule, events []corev1.Event) (matched, groups int, series bool, err error) {
	filter, err := newEventFilter(rule.EventMatch)
	if err != nil {
		return 0, 0, false, err
	}
	seen := map[string]bool{}
	for i := range events {
		e := hold(&events[i])
		if e.eventType != corev1.EventTypeWarning || !filter.match(e) {
			continue
		}
		matched++
		series = series || e.series
		seen[Fingerprint(rule.ID, groupLabels(rule.GroupBy, e))] = true
	}
	return matched, len(seen), series, nil
}
