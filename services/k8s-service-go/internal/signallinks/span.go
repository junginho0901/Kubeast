package signallinks

import (
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Span is what a link of one span is made from, as the screen or the AI sends it: the trace and span IDs, the span's
// name, start and end, its resource's service, namespace and pod, and its other attributes (span and resource).
type Span struct {
	TraceID    string
	SpanID     string
	Name       string
	Service    string
	Namespace  string
	Pod        string
	Start      time.Time
	End        time.Time
	Attributes map[string]string
}

// Pod is what a pod's link to its service's traces is made from: its namespace, name and the OpenTelemetry service name
// the console gives it (the resource.opentelemetry.io/service.name annotation, the app.kubernetes.io labels, the owner).
type Pod struct {
	Namespace string
	Name      string
	Service   string
}

// attr is the span's value of an attribute: its service, namespace and pod by their attributes, any other from
// Attributes.
func (s Span) attr(key, namespaceAttribute string) string {
	switch key {
	case AttrService:
		if s.Service != "" {
			return s.Service
		}
	case namespaceAttribute, AttrNamespace:
		if s.Namespace != "" {
			return s.Namespace
		}
	case AttrPod:
		if s.Pod != "" {
			return s.Pod
		}
	}
	return s.Attributes[key]
}

// Checks are what the server found out for the person before a link of one span or pod is made, on that click alone:
// why their log, metric or trace reads of it cannot go ("" = they can), the label names the log store holds (nil: not
// read), the span metric names the metrics store holds, and why the pod's drawer cannot open for them.
type Checks struct {
	Logs        string
	LogLabels   map[string]bool
	Metrics     string
	SpanMetrics []string
	Traces      string
	Pod         string
}

// LogsLink is link ③: on with the LogQL query and its window, or off and why. Filter says how the lines are tied to the
// span: by the trace ID (the whole trace's lines), by the span ID, or by none — then the lines are the pod's or the
// service's in the span's time, Approximate, and Note says so. Dropped are the tags whose label the log store does not hold.
type LogsLink struct {
	On          bool      `json:"on"`
	Title       string    `json:"title,omitempty"`
	Query       string    `json:"query,omitempty"`
	Start       time.Time `json:"start,omitempty"`
	End         time.Time `json:"end,omitempty"`
	Filter      string    `json:"filter,omitempty"`
	Approximate bool      `json:"approximate,omitempty"`
	Note        string    `json:"note,omitempty"`
	Dropped     []string  `json:"dropped,omitempty"`
	Reason      string    `json:"reason,omitempty"`
	// Store names the log store's kind where the query is not Loki's: "victorialogs", else absent.
	Store string `json:"store,omitempty"`
}

// MetricQuery is one query of link ④: its name, the store that runs it (prometheus, or tempo for TraceQL metrics) and
// the query.
type MetricQuery struct {
	Name  string `json:"name"`
	Store string `json:"store"`
	Query string `json:"query"`
}

// QueryOff is a query of link ④ left out, and why.
type QueryOff struct {
	Name   string `json:"name"`
	Reason string `json:"reason"`
}

// MetricsLink is link ④: the queries of the span's metrics and their window, each opened by itself, and those left out.
type MetricsLink struct {
	On      bool          `json:"on"`
	Title   string        `json:"title,omitempty"`
	Start   time.Time     `json:"start,omitempty"`
	End     time.Time     `json:"end,omitempty"`
	Queries []MetricQuery `json:"queries,omitempty"`
	Off     []QueryOff    `json:"off,omitempty"`
	Reason  string        `json:"reason,omitempty"`
}

// PodTarget is link ⑤: the pod whose drawer opens, on the same cluster, or why not.
type PodTarget struct {
	On        bool   `json:"on"`
	Namespace string `json:"namespace,omitempty"`
	Pod       string `json:"pod,omitempty"`
	Reason    string `json:"reason,omitempty"`
}

// TracesLink is link ⑦: the TraceQL search of the service's traces over the trace store's default range, run in
// Kubeast's trace search, or why not.
type TracesLink struct {
	On           bool   `json:"on"`
	Query        string `json:"query,omitempty"`
	RangeSeconds int    `json:"rangeSeconds,omitempty"`
	Reason       string `json:"reason,omitempty"`
}

// Answer is one link asked of one span or pod: the cluster's mode, the kind and the link.
type Answer struct {
	Mode    string       `json:"mode"`
	Kind    string       `json:"kind"`
	Logs    *LogsLink    `json:"logs,omitempty"`
	Metrics *MetricsLink `json:"metrics,omitempty"`
	Pod     *PodTarget   `json:"pod,omitempty"`
	Traces  *TracesLink  `json:"traces,omitempty"`
}

// SpanKinds are the kinds asked of a span, and PodKinds of a pod.
var (
	SpanKinds = []string{KindSpanToLogs, KindSpanToMetrics, KindSpanToPod}
	PodKinds  = []string{KindPodToTraces}
)

// Off is why kind cannot be asked on the cluster before anything is read for it ("" = it can): the mode, the kind's
// switch or a store this server does not read. The server reads nothing for a kind that is off.
func (c Config) Off(kind, cluster string, auto Auto, stores Stores) string {
	l := c.For(cluster, auto, stores)
	if l.Mode == ModeOff {
		return "signal links are off for this cluster (modules.dashboards.signalLinks.mode)"
	}
	var s *KindState
	switch kind {
	case KindSpanToLogs:
		s = l.SpanToLogs
	case KindSpanToMetrics:
		s = l.SpanToMetrics
	case KindSpanToPod:
		s = l.SpanToPod
	case KindPodToTraces:
		s = l.PodToTraces
	default:
		return fmt.Sprintf("%q is not a kind of a span or a pod (%s)", kind, strings.Join(append(append([]string(nil), SpanKinds...), PodKinds...), ", "))
	}
	if !s.On {
		return s.Reason
	}
	return ""
}

var (
	dns1123Label     = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]*[a-z0-9])?$`)
	dns1123Subdomain = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$`)
	spanIDShape      = regexp.MustCompile(`^[0-9a-f]{16}$`)
	traceIDShape     = regexp.MustCompile(IDPattern)
)

// NamespaceName and PodName say whether a value is a name Kubernetes gives a namespace and a pod.
func NamespaceName(s string) bool { return len(s) <= 63 && dns1123Label.MatchString(s) }
func PodName(s string) bool       { return len(s) <= 253 && dns1123Subdomain.MatchString(s) }

// TraceID is s as a trace ID (lower case) when it is one by IDPattern, else "".
func TraceID(s string) string {
	id := strings.ToLower(strings.TrimSpace(s))
	if !traceIDShape.MatchString(id) || strings.Trim(id, "0") == "" {
		return ""
	}
	return id
}

// SpanID is s as a span ID (16 hex digits, lower case, not all zeros), else "".
func SpanID(s string) string {
	id := strings.ToLower(strings.TrimSpace(s))
	if !spanIDShape.MatchString(id) || strings.Trim(id, "0") == "" {
		return ""
	}
	return id
}

// matcher is one label condition of a link's query.
type matcher struct{ label, value string }

func (m matcher) text() string { return m.label + "=" + strconv.Quote(m.value) }

// logsqlText is the matcher as a LogsQL stream filter: the field name is quoted, as a name with dots must be.
func (m matcher) logsqlText() string { return strconv.Quote(m.label) + "=" + strconv.Quote(m.value) }

// logsqlFilter is the matcher as a LogsQL field filter on the lines: an exact match.
func (m matcher) logsqlFilter() string { return strconv.Quote(m.label) + ":=" + strconv.Quote(m.value) }

// joinLogsQL is the matchers as the conditions of a LogsQL stream filter.
func joinLogsQL(ms []matcher) string {
	parts := make([]string, len(ms))
	for i, m := range ms {
		parts[i] = m.logsqlText()
	}
	return strings.Join(parts, ", ")
}

func join(ms []matcher) string {
	parts := make([]string, len(ms))
	for i, m := range ms {
		parts[i] = m.text()
	}
	return strings.Join(parts, ", ")
}

// inQuotes is v as it is written inside a "…" string of LogQL, PromQL or TraceQL (Go's escapes), so no value of a
// span ends the string it is put in.
func inQuotes(v string) string {
	q := strconv.Quote(v)
	return q[1 : len(q)-1]
}

// fill puts the span's values in a written query's placeholders: tags (the matchers), the IDs, the name, the duration
// and an attribute, each value written as inside a "…" string. A placeholder whose value the span lacks makes no query:
// missing names it. logsql writes ${__tags} as the conditions of a LogsQL stream filter, else as LogQL's.
func fill(q string, tags []matcher, s Span, namespaceAttribute string, logsql bool) (out, missing string) {
	out = placeholder.ReplaceAllStringFunc(q, func(m string) string {
		var v string
		switch word := wordOf(m); {
		case word == "tags":
			if len(tags) == 0 {
				missing = "the tags"
			}
			if logsql {
				return joinLogsQL(tags)
			}
			return join(tags)
		case word == "trace.traceId" || word == "span.traceId":
			v = TraceID(s.TraceID)
		case word == "span.spanId":
			v = SpanID(s.SpanID)
		case word == "span.name":
			v = s.Name
		case word == "span.duration":
			if !s.End.Before(s.Start) && !s.Start.IsZero() {
				v = s.End.Sub(s.Start).Round(time.Millisecond).String()
			}
		case strings.HasPrefix(word, "span.tags."):
			v = s.attr(strings.TrimPrefix(word, "span.tags."), namespaceAttribute)
		}
		if v == "" && missing == "" {
			missing = m
		}
		return inQuotes(v)
	})
	return out, missing
}

func window(s Span, start, end string, def time.Duration) (time.Time, time.Time) {
	from := s.Start.Add(shift(start, -def))
	to := s.End.Add(shift(end, def))
	if !from.Before(to) {
		to = from.Add(time.Second)
	}
	return from.UTC(), to.UTC()
}

// SpanToLogs is link ③ of the span: a LogQL query of the span's namespace and its pod or service (the tags whose span
// value is there and whose label the log store holds), filtered by the trace ID when the logs carry it, else by the span
// ID when the rules say the logs carry that, else marked approximate; or why not. Without the namespace condition and
// the pod or service condition no query is made: nothing is looked for more widely.
func (c Config) SpanToLogs(cluster string, auto Auto, stores Stores, s Span, ch Checks) Answer {
	a := Answer{Mode: c.ModeOf(cluster), Kind: KindSpanToLogs, Logs: &LogsLink{}}
	l := a.Logs
	if r := c.Off(KindSpanToLogs, cluster, auto, stores); r != "" {
		l.Reason = r
		return a
	}
	if ch.Logs != "" {
		l.Reason = ch.Logs
		return a
	}
	all := c.rulesFor(a.Mode, auto)
	rules := all.Logs
	nsAttr := auto.namespaceAttribute()
	var selector []matcher
	var podFilter *matcher
	missingLabels := map[string]bool{}
	for _, t := range rules.Tags {
		v := s.attr(t.Key, nsAttr)
		label := LabelOf(t)
		// a pod that is no pod name names no pod: it is left out, not looked for
		if v == "" || (t.Key == AttrPod && !PodName(v)) {
			continue
		}
		if auto.PodInMetadata && label == auto.PodLabel {
			podFilter = &matcher{label, v}
			continue
		}
		if ch.LogLabels != nil && !ch.LogLabels[label] {
			missingLabels[label] = true
			continue
		}
		selector = append(selector, matcher{label, v})
	}
	for label := range missingLabels {
		l.Dropped = append(l.Dropped, label)
	}
	sort.Strings(l.Dropped)
	has := func(label string) bool {
		for _, m := range selector {
			if m.label == label && label != "" {
				return true
			}
		}
		return false
	}
	namespaceOK := has(auto.NamespaceLabel) && NamespaceName(s.Namespace)
	podOrService := has(auto.PodLabel) || has(auto.ServiceLabel) || podFilter != nil
	l.Start, l.End = window(s, rules.SpanStartTimeShift, rules.SpanEndTimeShift, LogsShift)
	l.Title = rules.Title
	if l.Title == "" {
		l.Title = "Logs for this span"
	}
	traceID, spanID := TraceID(s.TraceID), SpanID(s.SpanID)
	if rules.Query != "" {
		q, missing := fill(rules.Query, selector, s, nsAttr, auto.QueryLogsQL)
		used, _ := checkQuery(rules.Query)
		switch {
		case auto.LogsQL != auto.QueryLogsQL:
			l.Reason = "the written query is " + queryLanguage(auto.QueryLogsQL) + " (the installation's log store), and this cluster's log store is " + storeName(auto.LogsQL)
		case missing != "":
			l.Reason = "the span has no value for " + missing + l.droppedSays()
		case used.tags && !(namespaceOK && podOrService):
			l.Reason = narrowReason(auto, s, missingLabels)
		default:
			l.On, l.Query = true, q
			l.Filter = "query"
			if auto.QueryLogsQL {
				l.Store = StoreVictoriaLogs
			}
			if !used.id {
				l.Approximate, l.Note = true, "the query holds no trace or span ID: the lines are those of the span's time"
			}
		}
		return finishLogs(a)
	}
	if !namespaceOK || !podOrService {
		l.Reason = narrowReason(auto, s, missingLabels)
		return finishLogs(a)
	}
	if auto.LogsQL {
		return finishLogs(logsqlLink(a, auto, all, rules, selector, podFilter, traceID, spanID))
	}
	q := "{" + join(selector) + "}"
	if podFilter != nil {
		q += " | " + podFilter.text()
	}
	byTrace := rules.FilterByTraceID != nil && *rules.FilterByTraceID
	bySpan := rules.FilterBySpanID != nil && *rules.FilterBySpanID
	switch {
	case byTrace && traceID != "" && len(all.TraceIDLabels) > 0:
		parts := []string{}
		for _, label := range all.TraceIDLabels {
			parts = append(parts, matcher{label, traceID}.text())
		}
		q += " | " + strings.Join(parts, " or ")
		l.Filter = "traceId"
	case byTrace && traceID != "" && all.TraceIDPattern != "":
		q += " |~ " + strconv.Quote("(?i)"+traceID)
		l.Filter = "traceId"
	case bySpan && spanID != "":
		label := rules.SpanIDLabel
		if label == "" {
			label = "span_id"
		}
		q += " | " + matcher{label, spanID}.text()
		l.Filter = "spanId"
	default:
		l.Filter, l.Approximate = "none", true
		switch {
		case traceID == "" && (byTrace || bySpan):
			l.Note = "the span has no trace ID: the lines are the pod's or the service's in the span's time"
		default:
			l.Note = "the logs carry no trace ID: the lines are the pod's or the service's in the span's time"
		}
	}
	l.On, l.Query = true, q
	return finishLogs(a)
}

func queryLanguage(logsql bool) string {
	if logsql {
		return "LogsQL"
	}
	return "LogQL"
}

func storeName(victoriaLogs bool) string {
	if victoriaLogs {
		return "VictoriaLogs"
	}
	return "Loki"
}

// StoreVictoriaLogs is LogsLink.Store of a link whose query is LogsQL.
const StoreVictoriaLogs = "victorialogs"

// logsqlLink is the span's logs link as a LogsQL query: the stream filter of the selector, the pod as a field filter
// when it is structured metadata, then the trace ID (the trace ID fields, else the pattern), else the span ID, else none.
func logsqlLink(a Answer, auto Auto, all Rules, rules LogsRules, selector []matcher, podFilter *matcher, traceID, spanID string) Answer {
	l := a.Logs
	streams := make([]string, len(selector))
	for i, m := range selector {
		streams[i] = m.logsqlText()
	}
	q := "{" + strings.Join(streams, ",") + "}"
	if podFilter != nil {
		q += " " + podFilter.logsqlFilter()
	}
	byTrace := rules.FilterByTraceID != nil && *rules.FilterByTraceID
	bySpan := rules.FilterBySpanID != nil && *rules.FilterBySpanID
	switch {
	case byTrace && traceID != "" && len(all.TraceIDLabels) > 0:
		parts := make([]string, len(all.TraceIDLabels))
		for i, label := range all.TraceIDLabels {
			parts[i] = matcher{label, traceID}.logsqlFilter()
		}
		q += " (" + strings.Join(parts, " or ") + ")"
		l.Filter = "traceId"
	case byTrace && traceID != "" && all.TraceIDPattern != "":
		q += " _msg:~" + strconv.Quote("(?i)"+traceID)
		l.Filter = "traceId"
	case bySpan && spanID != "":
		label := rules.SpanIDLabel
		if label == "" {
			label = "span_id"
		}
		q += " " + matcher{label, spanID}.logsqlFilter()
		l.Filter = "spanId"
	default:
		l.Filter, l.Approximate = "none", true
		if traceID == "" && (byTrace || bySpan) {
			l.Note = "the span has no trace ID: the lines are the pod's or the service's in the span's time"
		} else {
			l.Note = "the logs carry no trace ID: the lines are the pod's or the service's in the span's time"
		}
	}
	l.On, l.Query, l.Store = true, q, StoreVictoriaLogs
	return a
}

func (l *LogsLink) droppedSays() string {
	if len(l.Dropped) == 0 {
		return ""
	}
	return "; the log store holds no label " + strings.Join(l.Dropped, ", ")
}

func narrowReason(auto Auto, s Span, missingLabels map[string]bool) string {
	var why []string
	switch {
	case s.Namespace == "":
		why = append(why, "the span has no "+auto.namespaceAttribute())
	case !NamespaceName(s.Namespace):
		why = append(why, "the span's namespace is not a namespace name")
	case missingLabels[auto.NamespaceLabel]:
		why = append(why, "the log store holds no label "+auto.NamespaceLabel)
	}
	if s.Pod == "" && s.Service == "" {
		why = append(why, "the span has neither "+AttrPod+" nor "+AttrService)
	} else if missingLabels[auto.PodLabel] && (s.Service == "" || missingLabels[auto.ServiceLabel]) {
		why = append(why, "the log store holds no label "+auto.PodLabel+" or "+auto.ServiceLabel)
	}
	if len(why) == 0 {
		why = append(why, "the tags give no namespace and pod or service condition")
	}
	return strings.Join(why, "; ") + ": no query of every namespace is made"
}

func finishLogs(a Answer) Answer {
	if !a.Logs.On {
		a.Logs.Query, a.Logs.Filter, a.Logs.Approximate, a.Logs.Note, a.Logs.Store = "", "", false, "", ""
	}
	return a
}

// SpanToMetrics is link ④ of the span: with written queries those, else (a) TraceQL metrics of the span's service and
// route — rate, errors and p95 — (b) cAdvisor's CPU and memory of the span's pod and, when the metrics store holds them,
// (c) the span metrics of its service and name; over the span's time and two minutes each side. Each group without its
// condition or its reads is left out with why; none left is no link.
func (c Config) SpanToMetrics(cluster string, auto Auto, stores Stores, s Span, ch Checks) Answer {
	a := Answer{Mode: c.ModeOf(cluster), Kind: KindSpanToMetrics, Metrics: &MetricsLink{}}
	m := a.Metrics
	if r := c.Off(KindSpanToMetrics, cluster, auto, stores); r != "" {
		m.Reason = r
		return a
	}
	rules := c.rulesFor(a.Mode, auto).Metrics
	nsAttr := auto.namespaceAttribute()
	m.Start, m.End = window(s, rules.SpanStartTimeShift, rules.SpanEndTimeShift, MetricsShift)
	m.Title = rules.Title
	if m.Title == "" {
		m.Title = "Metrics for this span"
	}
	off := func(name, reason string) { m.Off = append(m.Off, QueryOff{Name: name, Reason: reason}) }
	var tags []matcher
	for _, t := range rules.Tags {
		if v := s.attr(t.Key, nsAttr); v != "" {
			tags = append(tags, matcher{LabelOf(t), v})
		}
	}
	if len(rules.Queries) > 0 {
		for _, q := range rules.Queries {
			if ch.Metrics != "" {
				off(q.Name, ch.Metrics)
				continue
			}
			text, missing := fill(q.Query, tags, s, nsAttr, false)
			if missing != "" {
				off(q.Name, "the span has no value for "+missing)
				continue
			}
			m.Queries = append(m.Queries, MetricQuery{Name: q.Name, Store: "prometheus", Query: text})
		}
		return finishMetrics(a)
	}
	// (a) TraceQL metrics of the service and its route (or the span's name)
	switch {
	case ch.Traces != "":
		off("Requests (TraceQL)", ch.Traces)
	case s.Service == "":
		off("Requests (TraceQL)", "the span has no "+AttrService)
	default:
		cond := "resource.service.name = " + strconv.Quote(s.Service)
		if route := s.Attributes[AttrRoute]; route != "" {
			cond += " && span.http.route = " + strconv.Quote(route)
		} else if s.Name != "" {
			cond += " && name = " + strconv.Quote(s.Name)
		}
		m.Queries = append(m.Queries,
			MetricQuery{Name: "Request rate", Store: "tempo", Query: "{" + cond + "} | rate()"},
			MetricQuery{Name: "Error rate", Store: "tempo", Query: "{" + cond + " && status = error} | rate()"},
			MetricQuery{Name: "Duration p95", Store: "tempo", Query: "{" + cond + "} | quantile_over_time(duration, .95)"},
		)
	}
	// (b) cAdvisor's CPU and memory of the pod
	nsLabel := auto.metricsNamespaceLabel()
	switch {
	case ch.Metrics != "":
		off("Pod CPU and memory", ch.Metrics)
	case !NamespaceName(s.Namespace) || !PodName(s.Pod):
		off("Pod CPU and memory", "the span has no "+nsAttr+" and "+AttrPod)
	default:
		sel := join([]matcher{{nsLabel, s.Namespace}, {"pod", s.Pod}}) + `, container!="", container!="POD"`
		m.Queries = append(m.Queries,
			MetricQuery{Name: "Pod CPU (cores)", Store: "prometheus", Query: "sum by (container) (rate(container_cpu_usage_seconds_total{" + sel + "}[2m]))"},
			MetricQuery{Name: "Pod memory (working set)", Store: "prometheus", Query: "sum by (container) (container_memory_working_set_bytes{" + sel + "})"},
		)
	}
	// (c) the span metrics, when the store holds them
	if ch.Metrics == "" && s.Service != "" {
		m.Queries = append(m.Queries, spanMetricQueries(ch.SpanMetrics, s)...)
	}
	return finishMetrics(a)
}

// spanMetricQueries are the queries of the span metrics the store holds: Tempo's metrics-generator
// (traces_spanmetrics_*, label service) or the OpenTelemetry Collector's spanmetrics connector (traces_span_metrics_*,
// label service_name), each the calls and the p95 of the span's service and name.
func spanMetricQueries(names []string, s Span) []MetricQuery {
	var out []MetricQuery
	for _, family := range []struct{ prefix, service string }{{"traces_spanmetrics_", "service"}, {"traces_span_metrics_", "service_name"}} {
		var calls, bucket string
		for _, n := range names {
			switch {
			case n == family.prefix+"calls_total":
				calls = n
			case strings.HasPrefix(n, family.prefix) && strings.HasSuffix(n, "_bucket") && bucket == "":
				bucket = n
			}
		}
		sel := []matcher{{family.service, s.Service}}
		if s.Name != "" {
			sel = append(sel, matcher{"span_name", s.Name})
		}
		if calls != "" {
			out = append(out, MetricQuery{Name: "Span calls", Store: "prometheus", Query: "sum(rate(" + calls + "{" + join(sel) + "}[2m]))"})
		}
		if bucket != "" {
			out = append(out, MetricQuery{Name: "Span duration p95", Store: "prometheus", Query: "histogram_quantile(0.95, sum by (le) (rate(" + bucket + "{" + join(sel) + "}[2m])))"})
		}
		if calls != "" || bucket != "" {
			break
		}
	}
	return out
}

func finishMetrics(a Answer) Answer {
	m := a.Metrics
	m.On = len(m.Queries) > 0
	if !m.On {
		var why []string
		for _, o := range m.Off {
			why = append(why, o.Name+": "+o.Reason)
		}
		m.Reason = strings.Join(why, "; ")
		if m.Reason == "" {
			m.Reason = "no query of the span's metrics could be made"
		}
	}
	return a
}

// SpanToPod is link ⑤ of the span: the drawer of the pod its resource names, on the same cluster, or why not.
func (c Config) SpanToPod(cluster string, auto Auto, stores Stores, s Span, ch Checks) Answer {
	a := Answer{Mode: c.ModeOf(cluster), Kind: KindSpanToPod, Pod: &PodTarget{}}
	p := a.Pod
	switch {
	case c.Off(KindSpanToPod, cluster, auto, stores) != "":
		p.Reason = c.Off(KindSpanToPod, cluster, auto, stores)
	case s.Namespace == "" || s.Pod == "":
		p.Reason = "the span has no " + auto.namespaceAttribute() + " and " + AttrPod
	case !NamespaceName(s.Namespace) || !PodName(s.Pod):
		p.Reason = "the span's namespace or pod is not a Kubernetes name"
	case ch.Pod != "":
		p.Reason = ch.Pod
	default:
		p.On, p.Namespace, p.Pod = true, s.Namespace, s.Pod
	}
	return a
}

// PodToTraces is link ⑦ of the pod: a TraceQL search of its service's spans in its namespace over the trace store's
// default range, in Kubeast's trace search, or why not.
func (c Config) PodToTraces(cluster string, auto Auto, stores Stores, p Pod, ch Checks) Answer {
	a := Answer{Mode: c.ModeOf(cluster), Kind: KindPodToTraces, Traces: &TracesLink{}}
	t := a.Traces
	switch {
	case c.Off(KindPodToTraces, cluster, auto, stores) != "":
		t.Reason = c.Off(KindPodToTraces, cluster, auto, stores)
	case strings.TrimSpace(p.Service) == "":
		t.Reason = "the pod has no service name"
	case !NamespaceName(p.Namespace):
		t.Reason = "the pod's namespace is not a namespace name"
	case ch.Traces != "":
		t.Reason = ch.Traces
	default:
		t.On = true
		t.Query = "{resource.service.name = " + strconv.Quote(p.Service) + " && resource." + auto.namespaceAttribute() + " = " + strconv.Quote(p.Namespace) + "}"
		t.RangeSeconds = int(auto.traceRange() / time.Second)
	}
	return a
}

// LogLabelsNeeded says whether link ③ of the span reads the log store's label names first: the kind can be asked and a
// tag of the rules has a span value whose label is a stream label.
func (c Config) LogLabelsNeeded(cluster string, auto Auto, stores Stores, s Span) bool {
	if c.Off(KindSpanToLogs, cluster, auto, stores) != "" {
		return false
	}
	rules := c.rulesFor(c.ModeOf(cluster), auto).Logs
	for _, t := range rules.Tags {
		if s.attr(t.Key, auto.namespaceAttribute()) != "" && !(auto.PodInMetadata && LabelOf(t) == auto.PodLabel) {
			return true
		}
	}
	return false
}
