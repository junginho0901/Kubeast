package cluster

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
)

// The names a cluster's reads use in place of the install's: the label names of its log store, the attribute names of
// its trace store, the label names of its profile store and the cluster label of its metrics store. They are kept as
// one JSONB value (clusters.label_names); NULL means the install's names everywhere.
//
// A name is put into a LogQL matcher, a Pyroscope selector, a TraceQL attribute and a PromQL matcher without quotes,
// so each kind takes only the grammar the install's own check takes, and nothing that could end a matcher.

// Signals a cluster can name labels for.
const (
	LabelSignalLogs     = "logs"
	LabelSignalTraces   = "traces"
	LabelSignalProfiles = "profiles"
	LabelSignalMetrics  = "metrics"
)

const maxLabelNameLen = 100

var (
	lokiLabelName    = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]*$`)
	vlogsFieldName   = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.]*$`)
	traceAttribute   = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.\-]*$`)
	profileLabelName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,99}$`)
	metricsLabelName = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]*$`)
)

// LogNames are the names of a cluster's log store. Kind says which kind of store they are for (loki or victorialogs)
// and is required with any name; a store of the other kind keeps the defaults of its kind.
type LogNames struct {
	Kind          string `json:"kind,omitempty"`
	Cluster       string `json:"cluster,omitempty"`
	Namespace     string `json:"namespace,omitempty"`
	Pod           string `json:"pod,omitempty"`
	Container     string `json:"container,omitempty"`
	Service       string `json:"service,omitempty"`
	PodInMetadata *bool  `json:"pod_in_metadata,omitempty"`
}

// TraceNames are the span attribute names of a cluster's trace store.
type TraceNames struct {
	Cluster   string `json:"cluster,omitempty"`
	Namespace string `json:"namespace,omitempty"`
}

// ProfileNames are the label names of a cluster's profile store.
type ProfileNames struct {
	Cluster   string `json:"cluster,omitempty"`
	Namespace string `json:"namespace,omitempty"`
	Service   string `json:"service,omitempty"`
}

// MetricNames is the cluster label a central metrics store gives this cluster's series.
type MetricNames struct {
	Cluster string `json:"cluster,omitempty"`
}

// LabelNames is a cluster's checked names; a nil signal uses the install's.
type LabelNames struct {
	Logs     *LogNames     `json:"logs,omitempty"`
	Traces   *TraceNames   `json:"traces,omitempty"`
	Profiles *ProfileNames `json:"profiles,omitempty"`
	Metrics  *MetricNames  `json:"metrics,omitempty"`
}

// LabelNameProblem is a signal's stored names that were not taken.
type LabelNameProblem struct {
	Signal string
	Err    error
}

func (p LabelNameProblem) Error() string { return p.Err.Error() }

// shown is a value as an error message names it; a long one is named by its length.
func shown(v string) string {
	if len(v) > maxLabelNameLen {
		return fmt.Sprintf("a name of %d characters", len(v))
	}
	return fmt.Sprintf("%q", v)
}

func checkName(path, v string, re *regexp.Regexp, what string) error {
	if v == "" {
		return nil
	}
	if len(v) > maxLabelNameLen || !re.MatchString(v) {
		return fmt.Errorf("%s: %s is not %s", path, shown(v), what)
	}
	if strings.HasPrefix(v, "__") {
		return fmt.Errorf("%s: %s starts with \"__\", which is reserved", path, shown(v))
	}
	return nil
}

// distinct refuses one name given to two fields; pairs are field name, value.
func distinct(prefix string, pairs ...string) error {
	for i := 0; i+1 < len(pairs); i += 2 {
		if pairs[i+1] == "" {
			continue
		}
		for j := i + 2; j+1 < len(pairs); j += 2 {
			if pairs[i+1] == pairs[j+1] {
				return fmt.Errorf("%s.%s: %s is also the %s name", prefix, pairs[j], shown(pairs[j+1]), pairs[i])
			}
		}
	}
	return nil
}

func (n *LogNames) empty() bool {
	return n.Cluster == "" && n.Namespace == "" && n.Pod == "" && n.Container == "" && n.Service == "" && n.PodInMetadata == nil
}

func (n *LogNames) validate() error {
	const p = "label_names.logs"
	if n.Kind != "" && n.Kind != LogStoreKindLoki && n.Kind != LogStoreKindVictoriaLogs {
		return fmt.Errorf("%s.kind: %s is not loki or victorialogs", p, shown(n.Kind))
	}
	if !n.empty() && n.Kind == "" {
		return fmt.Errorf("%s.kind: names need the kind of store they are for (loki or victorialogs)", p)
	}
	re, what := lokiLabelName, "a Loki label name"
	if n.Kind == LogStoreKindVictoriaLogs {
		re, what = vlogsFieldName, "a VictoriaLogs field name"
	}
	for _, f := range []struct{ name, v string }{{"cluster", n.Cluster}, {"namespace", n.Namespace}, {"pod", n.Pod}, {"container", n.Container}, {"service", n.Service}} {
		if err := checkName(p+"."+f.name, f.v, re, what); err != nil {
			return err
		}
	}
	return distinct(p, "cluster", n.Cluster, "namespace", n.Namespace, "pod", n.Pod, "container", n.Container)
}

func (n *TraceNames) empty() bool { return n.Cluster == "" && n.Namespace == "" }

func (n *TraceNames) validate() error {
	const p = "label_names.traces"
	for _, f := range []struct{ name, v string }{{"cluster", n.Cluster}, {"namespace", n.Namespace}} {
		if err := checkName(p+"."+f.name, f.v, traceAttribute, "a span attribute name"); err != nil {
			return err
		}
	}
	return distinct(p, "cluster", n.Cluster, "namespace", n.Namespace)
}

func (n *ProfileNames) empty() bool { return n.Cluster == "" && n.Namespace == "" && n.Service == "" }

func (n *ProfileNames) validate() error {
	const p = "label_names.profiles"
	for _, f := range []struct{ name, v string }{{"cluster", n.Cluster}, {"namespace", n.Namespace}, {"service", n.Service}} {
		if err := checkName(p+"."+f.name, f.v, profileLabelName, "a profile label name"); err != nil {
			return err
		}
		// the pod label is fixed by the store's own reads
		if f.v == "pod" {
			return fmt.Errorf("%s.%s: \"pod\" is the label the store's reads give a pod", p, f.name)
		}
	}
	return distinct(p, "cluster", n.Cluster, "namespace", n.Namespace, "service", n.Service)
}

func (n *MetricNames) empty() bool { return n.Cluster == "" }

func (n *MetricNames) validate() error {
	return checkName("label_names.metrics.cluster", n.Cluster, metricsLabelName, "a Prometheus label name")
}

func decodeStrict(raw []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return err
	}
	if dec.More() {
		return fmt.Errorf("more than one value")
	}
	return nil
}

var jsonNull = json.RawMessage("null")

// checkSignal reads and checks one signal's value. normalized is "null" for a value that clears the signal (null, or
// nothing but a kind) and the object written without empty fields otherwise; set is the value for the signal's field.
func checkSignal(signal string, raw json.RawMessage, into *LabelNames) (normalized json.RawMessage, err error) {
	if string(bytes.TrimSpace(raw)) == "null" {
		return jsonNull, nil
	}
	wrap := func(err error) error { return fmt.Errorf("label_names.%s: %w", signal, err) }
	switch signal {
	case LabelSignalLogs:
		var n LogNames
		if err := decodeStrict(raw, &n); err != nil {
			return nil, wrap(err)
		}
		if err := n.validate(); err != nil {
			return nil, err
		}
		if n.empty() {
			return jsonNull, nil
		}
		if into != nil {
			into.Logs = &n
		}
		return marshalNames(n)
	case LabelSignalTraces:
		var n TraceNames
		if err := decodeStrict(raw, &n); err != nil {
			return nil, wrap(err)
		}
		if err := n.validate(); err != nil {
			return nil, err
		}
		if n.empty() {
			return jsonNull, nil
		}
		if into != nil {
			into.Traces = &n
		}
		return marshalNames(n)
	case LabelSignalProfiles:
		var n ProfileNames
		if err := decodeStrict(raw, &n); err != nil {
			return nil, wrap(err)
		}
		if err := n.validate(); err != nil {
			return nil, err
		}
		if n.empty() {
			return jsonNull, nil
		}
		if into != nil {
			into.Profiles = &n
		}
		return marshalNames(n)
	case LabelSignalMetrics:
		var n MetricNames
		if err := decodeStrict(raw, &n); err != nil {
			return nil, wrap(err)
		}
		if err := n.validate(); err != nil {
			return nil, err
		}
		if n.empty() {
			return jsonNull, nil
		}
		if into != nil {
			into.Metrics = &n
		}
		return marshalNames(n)
	}
	return nil, fmt.Errorf("label_names.%s: not a signal (logs, traces, profiles or metrics)", signal)
}

func marshalNames(v any) (json.RawMessage, error) {
	b, err := json.Marshal(v)
	return b, err
}

func splitSignals(raw []byte) (map[string]json.RawMessage, []string, error) {
	var m map[string]json.RawMessage
	if err := decodeStrict(raw, &m); err != nil || m == nil {
		if err == nil {
			err = fmt.Errorf("not an object")
		}
		return nil, nil, fmt.Errorf("label_names: %w", err)
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return m, keys, nil
}

// NormalizeLabelNamesPatch checks the value of a PATCH's label_names and returns what the row takes: an object that
// holds, for each signal the patch names, its names without empty fields or null (a signal cleared). A signal the
// patch does not name stays as the row has it. nil when the patch names no signal.
func NormalizeLabelNamesPatch(raw json.RawMessage) (json.RawMessage, error) {
	m, keys, err := splitSignals(raw)
	if err != nil {
		return nil, err
	}
	if len(keys) == 0 {
		return nil, nil
	}
	var out bytes.Buffer
	out.WriteByte('{')
	for i, k := range keys {
		norm, err := checkSignal(k, m[k], nil)
		if err != nil {
			return nil, err
		}
		if i > 0 {
			out.WriteByte(',')
		}
		kb, _ := json.Marshal(k)
		out.Write(kb)
		out.WriteByte(':')
		out.Write(norm)
	}
	out.WriteByte('}')
	return out.Bytes(), nil
}

// ApplyLabelNamesPatch is the label_names a row holds after a patch that NormalizeLabelNamesPatch wrote: each signal the
// patch names is replaced (null clears it), the others stay. "" for a row left with none.
func ApplyLabelNamesPatch(current string, patch json.RawMessage) string {
	var cur, p map[string]json.RawMessage
	if t := bytes.TrimSpace([]byte(current)); len(t) > 0 && string(t) != "null" {
		_ = json.Unmarshal(t, &cur)
	}
	if json.Unmarshal(patch, &p) != nil {
		return current
	}
	if cur == nil {
		cur = map[string]json.RawMessage{}
	}
	for k, v := range p {
		if string(bytes.TrimSpace(v)) == "null" {
			delete(cur, k)
		} else {
			cur[k] = v
		}
	}
	if len(cur) == 0 {
		return ""
	}
	b, _ := json.Marshal(cur)
	return string(b)
}

// ParseLabelNames reads what a row holds. A signal whose names do not pass (a row changed by hand, a rule that
// became stricter) is left out and named in the problems: the others are kept. nil, nil for a row with none.
func ParseLabelNames(raw []byte) (*LabelNames, []LabelNameProblem) {
	if len(bytes.TrimSpace(raw)) == 0 || string(bytes.TrimSpace(raw)) == "null" {
		return nil, nil
	}
	m, keys, err := splitSignals(raw)
	if err != nil {
		return nil, []LabelNameProblem{{Err: err}}
	}
	var out LabelNames
	var problems []LabelNameProblem
	for _, k := range keys {
		if _, err := checkSignal(k, m[k], &out); err != nil {
			problems = append(problems, LabelNameProblem{Signal: k, Err: err})
			// a signal that failed after it was set must not stay
			switch k {
			case LabelSignalLogs:
				out.Logs = nil
			case LabelSignalTraces:
				out.Traces = nil
			case LabelSignalProfiles:
				out.Profiles = nil
			case LabelSignalMetrics:
				out.Metrics = nil
			}
		}
	}
	if out == (LabelNames{}) {
		return nil, problems
	}
	return &out, problems
}
