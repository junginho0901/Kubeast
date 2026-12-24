package signallinks

import (
	"fmt"
	"regexp"
	"strings"
	"time"
)

// Tag maps a span attribute (Key) to a label of the store (Value): Grafana's trace to logs and trace to metrics tags. An
// empty Value is the attribute's name with each character a label name does not take written as "_", as Loki names an
// OTLP resource attribute (service.name → service_name).
type Tag struct {
	Key   string `json:"key"`
	Value string `json:"value,omitempty"`
}

// LogsRules are the rules of a span's logs (③), Grafana's trace to logs fields: the tags, the shifts of the span's start
// and end that make the window (Go durations, -2s and 2s when not written), whether the lines are filtered by the trace
// ID (the trace ID labels or pattern of Rules) or by the span ID (SpanIDLabel), a query written in place of the one the
// tags make (LogQL with ${__tags}, ${__trace.traceId}, ${__span.spanId} and the other placeholders of Placeholders), and
// the link's title.
type LogsRules struct {
	Tags               []Tag  `json:"tags,omitempty"`
	SpanStartTimeShift string `json:"spanStartTimeShift,omitempty"`
	SpanEndTimeShift   string `json:"spanEndTimeShift,omitempty"`
	FilterByTraceID    *bool  `json:"filterByTraceId,omitempty"`
	FilterBySpanID     *bool  `json:"filterBySpanId,omitempty"`
	SpanIDLabel        string `json:"spanIdLabel,omitempty"`
	Query              string `json:"query,omitempty"`
	Title              string `json:"title,omitempty"`
}

// MetricsQuery is one query of a span's metrics: its name and PromQL with $__tags and the span placeholders.
type MetricsQuery struct {
	Name  string `json:"name"`
	Query string `json:"query"`
}

// MetricsRules are the rules of a span's metrics (④), Grafana's trace to metrics fields: the tags, the shifts of the
// window (-2m and 2m when not written), the queries in place of the ones made from the span, and the link's title.
type MetricsRules struct {
	Tags               []Tag          `json:"tags,omitempty"`
	SpanStartTimeShift string         `json:"spanStartTimeShift,omitempty"`
	SpanEndTimeShift   string         `json:"spanEndTimeShift,omitempty"`
	Queries            []MetricsQuery `json:"queries,omitempty"`
	Title              string         `json:"title,omitempty"`
}

// Defaults of the windows (Grafana recommends -2s and 2s for logs; its trace to metrics default is -2m and 2m).
const (
	LogsShift    = 2 * time.Second
	MetricsShift = 2 * time.Minute
	// MaxShift is the most a shift may move the span's start or end.
	MaxShift = time.Hour
	// MaxQueryLength caps a query written in the rules (logsearch.MaxLogQLLength).
	MaxQueryLength = 4096
	// MaxMetricsQueries caps the queries of a span's metrics.
	MaxMetricsQueries = 10
	maxTitle          = 100
)

var (
	attributeName = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.\-]*$`)
	// placeholder is a word a written query takes a span's value at (Grafana's custom query variables).
	placeholder = regexp.MustCompile(`\$\{__([A-Za-z_.]+)(?:\["([^"\]]*)"\])?\}|\$__tags\b|\$\{[^}]*\}`)
)

// Placeholders are the words of a written query, beside ${__span.tags.<attribute>} and ${__span.tags["<attribute>"]}.
var Placeholders = []string{"${__tags}", "$__tags", "${__trace.traceId}", "${__span.traceId}", "${__span.spanId}", "${__span.name}", "${__span.duration}"}

func (r LogsRules) check() error {
	if err := checkTags(r.Tags); err != nil {
		return err
	}
	if err := checkShifts(r.SpanStartTimeShift, r.SpanEndTimeShift); err != nil {
		return err
	}
	if r.SpanIDLabel != "" && !labelName.MatchString(r.SpanIDLabel) {
		return fmt.Errorf("spanIdLabel %q is not a label name", r.SpanIDLabel)
	}
	if r.Query != "" {
		used, err := checkQuery(r.Query)
		if err != nil {
			return fmt.Errorf("query: %w", err)
		}
		if !used.tags && !used.id {
			return fmt.Errorf("query must hold ${__tags} or the trace or span ID (${__trace.traceId}, ${__span.spanId}), so it reads one span's lines")
		}
	}
	if len([]rune(r.Title)) > maxTitle {
		return fmt.Errorf("title is longer than %d characters", maxTitle)
	}
	return nil
}

func (r MetricsRules) check() error {
	if err := checkTags(r.Tags); err != nil {
		return err
	}
	if err := checkShifts(r.SpanStartTimeShift, r.SpanEndTimeShift); err != nil {
		return err
	}
	if len(r.Queries) > MaxMetricsQueries {
		return fmt.Errorf("at most %d queries", MaxMetricsQueries)
	}
	for i, q := range r.Queries {
		if strings.TrimSpace(q.Name) == "" || len([]rune(q.Name)) > maxTitle {
			return fmt.Errorf("queries[%d]: a name of 1 to %d characters", i, maxTitle)
		}
		used, err := checkQuery(q.Query)
		if err != nil {
			return fmt.Errorf("queries[%d]: %w", i, err)
		}
		if !used.tags && !used.span {
			return fmt.Errorf("queries[%d] must hold $__tags or a span placeholder, so it reads one span's series", i)
		}
	}
	if len([]rune(r.Title)) > maxTitle {
		return fmt.Errorf("title is longer than %d characters", maxTitle)
	}
	return nil
}

func checkTags(tags []Tag) error {
	for _, t := range tags {
		if !attributeName.MatchString(t.Key) {
			return fmt.Errorf("tag key %q is not an attribute name", t.Key)
		}
		if t.Value != "" && !labelName.MatchString(t.Value) {
			return fmt.Errorf("tag value %q is not a label name", t.Value)
		}
	}
	return nil
}

func checkShifts(start, end string) error {
	for name, v := range map[string]string{"spanStartTimeShift": start, "spanEndTimeShift": end} {
		if v == "" {
			continue
		}
		d, err := time.ParseDuration(v)
		if err != nil {
			return fmt.Errorf("%s %q is not a duration such as -2s", name, v)
		}
		if d > MaxShift || d < -MaxShift {
			return fmt.Errorf("%s %q moves the window more than %s", name, v, MaxShift)
		}
	}
	return nil
}

// uses is what a written query takes of a span.
type uses struct{ tags, id, span bool }

func checkQuery(q string) (uses, error) {
	var u uses
	if strings.TrimSpace(q) == "" {
		return u, fmt.Errorf("empty")
	}
	if len(q) > MaxQueryLength {
		return u, fmt.Errorf("longer than %d bytes", MaxQueryLength)
	}
	var bad string
	placeholder.ReplaceAllStringFunc(q, func(m string) string {
		switch word := wordOf(m); {
		case word == "tags":
			u.tags = true
		case word == "trace.traceId" || word == "span.traceId" || word == "span.spanId":
			u.id, u.span = true, true
		case word == "span.name" || word == "span.duration" || strings.HasPrefix(word, "span.tags."):
			u.span = true
		default:
			if bad == "" {
				bad = m
			}
		}
		return m
	})
	if bad != "" {
		return u, fmt.Errorf("%s is not a placeholder (%s, ${__span.tags.<attribute>})", bad, strings.Join(Placeholders, ", "))
	}
	return u, nil
}

// wordOf is the word of a placeholder match: tags, trace.traceId, span.tags.<attribute>, … ("" for one it does not know).
func wordOf(m string) string {
	if m == "$__tags" {
		return "tags"
	}
	sub := placeholder.FindStringSubmatch(m)
	if len(sub) < 3 || sub[1] == "" {
		return ""
	}
	word := sub[1]
	if strings.HasSuffix(m, `"]}`) {
		if word != "span.tags" || !attributeName.MatchString(sub[2]) {
			return ""
		}
		return "span.tags." + sub[2]
	}
	if strings.HasPrefix(word, "span.tags.") {
		if !attributeName.MatchString(strings.TrimPrefix(word, "span.tags.")) {
			return ""
		}
		return word
	}
	switch word {
	case "tags", "trace.traceId", "span.traceId", "span.spanId", "span.name", "span.duration":
		return word
	}
	return ""
}

func (r LogsRules) over(top LogsRules) LogsRules {
	if len(top.Tags) > 0 {
		r.Tags = top.Tags
	}
	if top.SpanStartTimeShift != "" {
		r.SpanStartTimeShift = top.SpanStartTimeShift
	}
	if top.SpanEndTimeShift != "" {
		r.SpanEndTimeShift = top.SpanEndTimeShift
	}
	if top.FilterByTraceID != nil {
		r.FilterByTraceID = top.FilterByTraceID
	}
	if top.FilterBySpanID != nil {
		r.FilterBySpanID = top.FilterBySpanID
	}
	if top.SpanIDLabel != "" {
		r.SpanIDLabel = top.SpanIDLabel
	}
	if top.Query != "" {
		r.Query = top.Query
	}
	if top.Title != "" {
		r.Title = top.Title
	}
	return r
}

func (r MetricsRules) over(top MetricsRules) MetricsRules {
	if len(top.Tags) > 0 {
		r.Tags = top.Tags
	}
	if top.SpanStartTimeShift != "" {
		r.SpanStartTimeShift = top.SpanStartTimeShift
	}
	if top.SpanEndTimeShift != "" {
		r.SpanEndTimeShift = top.SpanEndTimeShift
	}
	if len(top.Queries) > 0 {
		r.Queries = top.Queries
	}
	if top.Title != "" {
		r.Title = top.Title
	}
	return r
}

// Auto is what auto builds every kind's rules from besides Rules' log line parts: the log store's labels
// (features.logSearch.labels), the trace store's namespace attribute (features.traceStore.attributes.namespace), the
// metrics store's namespace label (features.prometheus.namespaceLabel) and the trace store's default range.
type Auto struct {
	Rules
	ServiceLabel   string
	ContainerLabel string
	// PodInMetadata: the pod is structured metadata in the log store, matched after the selector, and no label name.
	PodInMetadata bool
	// LogsQL: the cluster's log store is VictoriaLogs, so the logs link is a LogsQL query (Loki's otherwise).
	LogsQL bool
	// QueryLogsQL: the installation's log store (logsearch Config.Backend) is VictoriaLogs, so a query written by hand (logs.query) is LogsQL.
	QueryLogsQL           bool
	NamespaceAttribute    string
	MetricsNamespaceLabel string
	TraceRange            time.Duration
}

// The OpenTelemetry resource attributes a span's pod, container and service are read from.
const (
	AttrPod       = "k8s.pod.name"
	AttrContainer = "k8s.container.name"
	AttrService   = "service.name"
	AttrNamespace = "k8s.namespace.name"
	// AttrRoute is the span attribute of the route a server span served (OpenTelemetry HTTP semantic conventions).
	AttrRoute = "http.route"
)

func (a Auto) namespaceAttribute() string {
	if a.NamespaceAttribute != "" {
		return a.NamespaceAttribute
	}
	return AttrNamespace
}

func (a Auto) metricsNamespaceLabel() string {
	if a.MetricsNamespaceLabel != "" {
		return a.MetricsNamespaceLabel
	}
	return "namespace"
}

func (a Auto) traceRange() time.Duration {
	if a.TraceRange > 0 {
		return a.TraceRange
	}
	return time.Hour
}

// rules are auto's rules of every kind: the log line parts as the console reads them, a span's logs by its namespace,
// pod, container and service labels (each label empty: the OTLP rule), filtered by the trace ID when the console reads
// one from the lines, and a span's metrics by the namespace and pod labels cAdvisor's series carry.
func (a Auto) rules() Rules {
	r := a.Rules
	r.Logs = LogsRules{
		Tags: []Tag{
			{Key: a.namespaceAttribute(), Value: a.NamespaceLabel},
			{Key: AttrPod, Value: a.PodLabel},
			{Key: AttrContainer, Value: a.ContainerLabel},
			{Key: AttrService, Value: a.ServiceLabel},
		},
	}
	on := len(a.TraceIDLabels) > 0 || a.TraceIDPattern != ""
	r.Logs.FilterByTraceID = &on
	r.Metrics = MetricsRules{Tags: []Tag{{Key: a.namespaceAttribute(), Value: a.metricsNamespaceLabel()}, {Key: AttrPod, Value: "pod"}}}
	return r
}

// LabelOf is the label of an attribute: the tag's value, else the attribute's name with each character a label name
// does not take as "_" (Loki's OTLP rule).
func LabelOf(t Tag) string {
	if t.Value != "" {
		return t.Value
	}
	b := []byte(t.Key)
	for i, c := range b {
		if !(c == '_' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' && i > 0) {
			b[i] = '_'
		}
	}
	return string(b)
}

func shift(v string, def time.Duration) time.Duration {
	if v == "" {
		return def
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		return def
	}
	return d
}
