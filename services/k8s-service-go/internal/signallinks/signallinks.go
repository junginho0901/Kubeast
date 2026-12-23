// Package signallinks is the dashboards module's signal links (decision D-10): from a log line of a logs panel to its
// trace (①) and to its pod's drawer (②), from a span of a trace to its logs (③), its metrics (④) and its pod's drawer
// (⑤), and from a pod's drawer to its service's traces (⑦). Each cluster has a mode: off (the default: no link),
// manual (the rules written in the chart, as Grafana's trace to logs and trace to metrics settings are) or auto (the
// rules the console already reads — features.tracing for the trace ID and where a trace opens, features.logSearch.labels
// for the log labels, features.traceStore.attributes for the span's namespace — with each rule written for manual laid
// over them). Each kind can be turned off for every cluster. A link carries no data: the screen opens where it points
// and reads there again as the person, through the same routes. A line or a span without the label, the attribute or the
// trace ID a link needs gets no link and the screen says why; nothing is looked for more widely. Links between dashboards
// and to addresses (⑧) are the dashboard model's own links and need nothing here; exemplars (⑥) read only the kind's
// switch here.
package signallinks

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

// The modes of a cluster.
const (
	ModeOff    = "off"
	ModeManual = "manual"
	ModeAuto   = "auto"
)

// The kinds of link.
const (
	KindLogToTrace      = "logToTrace"
	KindLogToPod        = "logToPod"
	KindSpanToLogs      = "spanToLogs"
	KindSpanToMetrics   = "spanToMetrics"
	KindSpanToPod       = "spanToPod"
	KindPodToTraces     = "podToTraces"
	KindExemplarToTrace = "exemplarToTrace"
	KindSpanToAddress   = "spanToAddress"
)

// Kinds are the kinds kinds may turn off, in their order.
var Kinds = []string{KindLogToTrace, KindLogToPod, KindSpanToLogs, KindSpanToMetrics, KindSpanToPod, KindPodToTraces, KindExemplarToTrace, KindSpanToAddress}

func isKind(k string) bool {
	for _, n := range Kinds {
		if n == k {
			return true
		}
	}
	return false
}

// Placeholder is where a trace address takes the trace ID: the console's own trace links' word (features.tracing's
// traceUrl, frontend utils/traceLinks.ts), so an address auto takes from the console needs nothing more.
const Placeholder = "{{traceId}}"

// IDPattern is what counts as a trace ID, as the console reads one (internal/tracing): 16 or 32 hex digits, lower-cased
// before it is matched, not all zeros. The screen puts only such a value, URI-encoded, in Placeholder's place.
const IDPattern = `^(?:[0-9a-f]{16}|[0-9a-f]{32})$`

// Rules are the parts of a link: the labels a log line's trace ID is read from first, the pattern of the line's text
// it is read from otherwise (one capture group), the address a trace opens at (Placeholder is replaced, in its path,
// query or fragment), and the labels of a line's namespace and pod; and the rules of a span's logs (③) and metrics (④).
type Rules struct {
	TraceIDLabels  []string     `json:"traceIdLabels,omitempty"`
	TraceIDPattern string       `json:"traceIdPattern,omitempty"`
	TraceURL       string       `json:"traceUrl,omitempty"`
	NamespaceLabel string       `json:"namespaceLabel,omitempty"`
	PodLabel       string       `json:"podLabel,omitempty"`
	Logs           LogsRules    `json:"logs,omitempty"`
	Metrics        MetricsRules `json:"metrics,omitempty"`
	// ValueLinks are the addresses a span attribute's value opens (spanToAddress), written by the installer only.
	ValueLinks []ValueLink `json:"valueLinks,omitempty"`
}

// Config is the chart's modules.dashboards.signalLinks as SIGNAL_LINKS holds it (JSON).
type Config struct {
	// Mode is every cluster's mode but those of Clusters.
	Mode     string            `json:"mode"`
	Clusters map[string]string `json:"clusters,omitempty"`
	// Kinds turns a kind off for every cluster (false); a kind not named is on.
	Kinds  map[string]bool `json:"kinds,omitempty"`
	Manual Rules           `json:"manual"`
}

var labelName = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]*$`)

// Parse reads SIGNAL_LINKS: empty is every cluster off. A value it cannot read is an error, which the server reads as
// off (the chart refuses such values before).
func Parse(raw string) (Config, error) {
	c := Config{Mode: ModeOff}
	if strings.TrimSpace(raw) == "" {
		return c, nil
	}
	if err := json.Unmarshal([]byte(raw), &c); err != nil {
		return Config{Mode: ModeOff}, fmt.Errorf("SIGNAL_LINKS: %w", err)
	}
	if c.Mode == "" {
		c.Mode = ModeOff
	}
	modes := map[string]bool{ModeOff: true, ModeManual: true, ModeAuto: true}
	if !modes[c.Mode] {
		return Config{Mode: ModeOff}, fmt.Errorf("SIGNAL_LINKS: mode must be off, manual or auto (got %q)", c.Mode)
	}
	for id, m := range c.Clusters {
		if !modes[m] {
			return Config{Mode: ModeOff}, fmt.Errorf("SIGNAL_LINKS: cluster %s: mode must be off, manual or auto (got %q)", id, m)
		}
	}
	for k := range c.Kinds {
		if !isKind(k) {
			return Config{Mode: ModeOff}, fmt.Errorf("SIGNAL_LINKS: kinds: %q is not a kind (%s)", k, strings.Join(Kinds, ", "))
		}
	}
	if err := c.Manual.check(); err != nil {
		return Config{Mode: ModeOff}, fmt.Errorf("SIGNAL_LINKS: manual: %w", err)
	}
	return c, nil
}

// Set says whether any cluster has a mode other than off.
func (c Config) Set() bool {
	if c.Mode != ModeOff && c.Mode != "" {
		return true
	}
	for _, m := range c.Clusters {
		if m != ModeOff {
			return true
		}
	}
	return false
}

func (r Rules) check() error {
	for _, l := range append(append([]string(nil), r.TraceIDLabels...), r.NamespaceLabel, r.PodLabel) {
		if l != "" && !labelName.MatchString(l) {
			return fmt.Errorf("%q is not a label name", l)
		}
	}
	if r.TraceIDPattern != "" {
		re, err := regexp.Compile(r.TraceIDPattern)
		if err != nil {
			return fmt.Errorf("traceIdPattern: %w", err)
		}
		if re.NumSubexp() < 1 {
			return fmt.Errorf("traceIdPattern needs a capture group for the trace ID")
		}
	}
	if r.TraceURL != "" {
		if !strings.HasPrefix(r.TraceURL, "http://") && !strings.HasPrefix(r.TraceURL, "https://") {
			return fmt.Errorf("traceUrl must be an http(s) URL")
		}
		if !traceAddress(r.TraceURL) {
			return fmt.Errorf("traceUrl must hold %s after its host, in the path, the query or the fragment (got %q)", Placeholder, r.TraceURL)
		}
	}
	if err := r.Logs.check(); err != nil {
		return fmt.Errorf("logs: %w", err)
	}
	if err := r.Metrics.check(); err != nil {
		return fmt.Errorf("metrics: %w", err)
	}
	if err := checkValueLinks(r.ValueLinks); err != nil {
		return fmt.Errorf("valueLinks: %w", err)
	}
	return nil
}

// placeholderAddress says whether u is an http(s) address with word past its host, in the path, the query or the
// fragment, so what takes the word's place never names where a link goes.
func placeholderAddress(u, word string) bool {
	return regexp.MustCompile(`^https?://[^/?#{}]+[/?#].*` + regexp.QuoteMeta(word)).MatchString(u)
}

func traceAddress(u string) bool {
	return placeholderAddress(u, Placeholder)
}

// over is r with each part of top that is written in its place.
func (r Rules) over(top Rules) Rules {
	if len(top.TraceIDLabels) > 0 {
		r.TraceIDLabels = top.TraceIDLabels
	}
	if top.TraceIDPattern != "" {
		r.TraceIDPattern = top.TraceIDPattern
	}
	if top.TraceURL != "" {
		r.TraceURL = top.TraceURL
	}
	if top.NamespaceLabel != "" {
		r.NamespaceLabel = top.NamespaceLabel
	}
	if top.PodLabel != "" {
		r.PodLabel = top.PodLabel
	}
	r.Logs = r.Logs.over(top.Logs)
	r.Metrics = r.Metrics.over(top.Metrics)
	if len(top.ValueLinks) > 0 {
		r.ValueLinks = top.ValueLinks
	}
	return r
}

// TraceLink is link ①: on, or off and why. On, Placeholder is the word of URL the trace ID takes the place of and
// IDPattern what a value must match, lower-cased, to be one. View: the trace opens in Kubeast's own trace view (the
// query pool reads the cluster's traces), the screen's ?trace=<id>; URL, when set, is where it opens otherwise.
type TraceLink struct {
	On          bool     `json:"on"`
	View        bool     `json:"view,omitempty"`
	Labels      []string `json:"labels,omitempty"`
	Pattern     string   `json:"pattern,omitempty"`
	URL         string   `json:"url,omitempty"`
	Placeholder string   `json:"placeholder,omitempty"`
	IDPattern   string   `json:"idPattern,omitempty"`
	Reason      string   `json:"reason,omitempty"`
}

// PodLink is link ②: on, or off and why.
type PodLink struct {
	On             bool   `json:"on"`
	NamespaceLabel string `json:"namespaceLabel,omitempty"`
	PodLabel       string `json:"podLabel,omitempty"`
	Reason         string `json:"reason,omitempty"`
}

// KindState is whether a kind of link can be asked on the cluster, and why not. A link of a span or a pod is made only
// when the person clicks it (Config.SpanToLogs and the others): this says nothing of one span.
type KindState struct {
	On     bool   `json:"on"`
	Reason string `json:"reason,omitempty"`
}

// Links are a cluster's links: its mode, and with a mode other than off each kind.
type Links struct {
	Mode            string     `json:"mode"`
	LogToTrace      *TraceLink `json:"logToTrace,omitempty"`
	LogToPod        *PodLink   `json:"logToPod,omitempty"`
	SpanToLogs      *KindState `json:"spanToLogs,omitempty"`
	SpanToMetrics   *KindState `json:"spanToMetrics,omitempty"`
	SpanToPod       *KindState `json:"spanToPod,omitempty"`
	PodToTraces     *KindState `json:"podToTraces,omitempty"`
	ExemplarToTrace *KindState `json:"exemplarToTrace,omitempty"`
	SpanToAddress   *KindState `json:"spanToAddress,omitempty"`
	// SpanValues are the value links of the cluster (spanToAddress on): the screen offers one on a span that has the
	// attribute and makes the address with valueHref. Nothing is read for them.
	SpanValues []ValueLink `json:"spanValues,omitempty"`
}

// Stores are what this server reads of a cluster: its traces (Kubeast's trace view opens a trace) and its logs.
type Stores struct {
	Traces bool
	Logs   bool
}

// ModeOf is the cluster's mode.
func (c Config) ModeOf(cluster string) string {
	if m, ok := c.Clusters[cluster]; ok {
		return m
	}
	if c.Mode == "" {
		return ModeOff
	}
	return c.Mode
}

// rulesFor are the rules of a cluster in mode: manual's alone, or auto's with each part of manual written laid over them.
func (c Config) rulesFor(mode string, auto Auto) Rules {
	if mode == ModeAuto {
		return auto.rules().over(c.Manual)
	}
	return c.Manual
}

// For is the cluster's links. auto are the rules the console reads (its trace links, log labels and the trace store's
// namespace attribute); stores what this server reads of the cluster. A trace link needs a label or a pattern to read
// the ID with and somewhere to open the trace: Kubeast's trace view, else the address of traceUrl; a pod link both
// label names. The kinds of a span or a pod say only whether they can be asked here.
func (c Config) For(cluster string, auto Auto, stores Stores) Links {
	mode := c.ModeOf(cluster)
	if mode == ModeOff {
		return Links{Mode: ModeOff}
	}
	rules := c.rulesFor(mode, auto)
	trace := &TraceLink{Labels: rules.TraceIDLabels, Pattern: rules.TraceIDPattern, URL: rules.TraceURL}
	if trace.URL != "" && !traceAddress(trace.URL) {
		trace.URL = ""
	}
	switch {
	case turnedOff(c.Kinds, KindLogToTrace):
		trace = &TraceLink{Reason: "turned off (modules.dashboards.signalLinks.kinds.logToTrace)"}
	case !stores.Traces && rules.TraceURL == "":
		trace.Reason = "no address to open a trace at (" + sourceOf(mode, "traceUrl", "features.tracing.traceUrl") + ") and the query pool reads no traces of this cluster (features.traceStore)"
	case !stores.Traces && !traceAddress(rules.TraceURL):
		trace.Reason = "the address to open a trace at has no " + Placeholder + " after its host (" + sourceOf(mode, "traceUrl", "features.tracing.traceUrl") + ")"
	case len(rules.TraceIDLabels) == 0 && rules.TraceIDPattern == "":
		trace.Reason = "no label or pattern to read a trace ID with (" + sourceOf(mode, "traceIdLabels or traceIdPattern", "features.tracing.traceIdLabels") + ")"
	default:
		trace.On, trace.View = true, stores.Traces
		trace.Placeholder, trace.IDPattern = Placeholder, IDPattern
	}
	pod := &PodLink{NamespaceLabel: rules.NamespaceLabel, PodLabel: rules.PodLabel}
	switch {
	case turnedOff(c.Kinds, KindLogToPod):
		pod = &PodLink{Reason: "turned off (modules.dashboards.signalLinks.kinds.logToPod)"}
	case rules.NamespaceLabel == "" || rules.PodLabel == "":
		pod.Reason = "no namespace or pod label to open the pod with (" + sourceOf(mode, "namespaceLabel and podLabel", "features.logSearch.labels") + ")"
	default:
		pod.On = true
	}
	if !trace.On {
		trace.Labels, trace.Pattern, trace.URL = nil, "", ""
	}
	if !pod.On {
		pod.NamespaceLabel, pod.PodLabel = "", ""
	}
	l := Links{Mode: mode, LogToTrace: trace, LogToPod: pod}
	l.SpanToLogs = c.state(KindSpanToLogs, func() string {
		switch {
		case !stores.Logs:
			return "no log store for this cluster (features.logSearch)"
		case len(rules.Logs.Tags) == 0 && rules.Logs.Query == "":
			return "no tags to read the span's labels with (" + sourceOf(mode, "logs.tags or logs.query", "features.logSearch.labels") + ")"
		}
		return ""
	})
	l.SpanToMetrics = c.state(KindSpanToMetrics, func() string { return "" })
	l.SpanToPod = c.state(KindSpanToPod, func() string { return "" })
	l.PodToTraces = c.state(KindPodToTraces, func() string {
		if !stores.Traces {
			return "the query pool reads no traces of this cluster (features.traceStore)"
		}
		return ""
	})
	l.ExemplarToTrace = c.state(KindExemplarToTrace, func() string { return "" })
	l.SpanToAddress = c.state(KindSpanToAddress, func() string {
		if len(rules.ValueLinks) == 0 {
			return "no value links written (modules.dashboards.signalLinks.manual.valueLinks)"
		}
		return ""
	})
	if l.SpanToAddress.On {
		l.SpanValues = rules.ValueLinks
	}
	return l
}

// state is a kind's state on a cluster whose mode is not off: turned off, or off for why's reason, or on.
func (c Config) state(kind string, why func() string) *KindState {
	if turnedOff(c.Kinds, kind) {
		return &KindState{Reason: "turned off (modules.dashboards.signalLinks.kinds." + kind + ")"}
	}
	if r := why(); r != "" {
		return &KindState{Reason: r}
	}
	return &KindState{On: true}
}

// turnedOff: the kind is named false.
func turnedOff(kinds map[string]bool, kind string) bool {
	on, named := kinds[kind]
	return named && !on
}

func sourceOf(mode, manual, auto string) string {
	if mode == ModeManual {
		return "modules.dashboards.signalLinks.manual." + manual
	}
	return auto + " or modules.dashboards.signalLinks.manual"
}
