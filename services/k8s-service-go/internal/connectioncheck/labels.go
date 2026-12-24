package connectioncheck

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// LogLabels are the label names a cluster's log reads use: the install's (features.logSearch.labels) or, where the
// cluster has its own, those (Admin → Clusters → Edit → Label names).
type LogLabels struct {
	// Kind is the store's kind, loki or victorialogs ("" = loki).
	Kind      string
	Cluster   string
	Namespace string
	Pod       string
	Container string
	// Service is the label a line's service name is read from; a suggestion that replaces the cluster's group keeps it.
	Service       string
	PodInMetadata bool
}

// LogProbe is what the store holds under the names a cluster's streams may carry (logsearch.NameProbe).
type LogProbe struct {
	// Cluster is the label that holds the cluster's value ("" for a store of this cluster alone).
	Cluster string
	// Names are the label names the streams it matched carry.
	Names []string
}

type logBundle struct {
	name                      string
	namespace, pod, container string
	podInMetadata             bool
}

// The collectors' usual names: the OTLP file log receiver, Alloy and Promtail, Grafana's k8s-monitoring (no pod label).
var logBundles = []logBundle{
	{"OTLP", "k8s_namespace_name", "k8s_pod_name", "k8s_container_name", false},
	{"Alloy or Promtail", "namespace", "pod", "container", false},
	{"Grafana k8s-monitoring", "namespace", "", "container", true},
}

// The names VictoriaLogs gets from the OTLP file log receiver: its fields keep the dots.
var logBundlesVL = []logBundle{
	{"OTLP", "k8s.namespace.name", "k8s.pod.name", "k8s.container.name", false},
}

func (l LogLabels) bundles() []logBundle {
	if l.Kind == cluster.LogStoreKindVictoriaLogs {
		return logBundlesVL
	}
	return logBundles
}

func (l LogLabels) wanted() []string {
	w := []string{l.Namespace, l.Container}
	if !l.PodInMetadata {
		w = append(w, l.Pod)
	}
	return w
}

// LogLabelsRow compares the configured label names with those the store has on the cluster's streams. An empty
// present list says no streams were found, which says nothing about names.
func LogLabelsRow(cfg LogLabels, present []string) Row {
	return LogLabelsRowWith(cfg, cfg, present, nil)
}

// LogLabelsRowWith is LogLabelsRow for a cluster that may have names of its own: cfg are the names its reads use, base
// the install's, and probe what a read without the namespace matcher found, when the label list under it was empty or
// lacked a name (then the names of the probe's streams are compared instead). A bundle that fits comes with the
// values for every cluster (Fix) and the label_names for this one (Suggest).
func LogLabelsRowWith(cfg, base LogLabels, present []string, probe *LogProbe) Row {
	names, found := present, ""
	if probe != nil && len(probe.Names) > 0 && !hasAll(present, cfg.wanted()) {
		names, found = probe.Names, probe.Cluster
	}
	if len(names) == 0 {
		return Row{ID: "log_labels", State: Unchecked, Detail: "the store has no log streams of this cluster in the last hour, so the label names are not compared"}
	}
	var missing []string
	for _, w := range cfg.wanted() {
		if !slices.Contains(names, w) {
			missing = append(missing, w)
		}
	}
	clusterAway := found != "" && cfg.Cluster != "" && found != cfg.Cluster
	if len(missing) == 0 && !clusterAway {
		return Row{ID: "log_labels", State: Ok, Detail: "the labels " + strings.Join(cfg.wanted(), ", ") + " are on the cluster's log streams"}
	}
	var row Row
	if len(missing) == 0 {
		row = Row{ID: "log_labels", State: Warn, Detail: "the cluster's value is under the label " + found + ", not " + cfg.Cluster + "; the store has " + listCapped(names, 20)}
	} else {
		row = Row{ID: "log_labels", State: Warn, Detail: "not on the cluster's log streams: " + strings.Join(missing, ", ") + "; the store has " + listCapped(names, 20)}
		if clusterAway {
			row.Detail += "; the cluster's value is under the label " + found + ", not " + cfg.Cluster
		}
	}
	for _, b := range cfg.bundles() {
		need := []string{b.namespace, b.container}
		if !b.podInMetadata {
			need = append(need, b.pod)
		}
		if !subset(need, names) {
			continue
		}
		row.Detail += "; the " + b.name + " names fit"
		clusterName := cfg.Cluster
		if clusterAway {
			clusterName = found
		}
		row.Suggest = suggestLogs(cfg, base, b, clusterName)
		if row.Suggest == nil || string(row.Suggest) != `{"logs":null}` {
			row.Fix = &Fix{Kind: "values", Doc: DocLoki, Text: logBundleValues(b)}
		}
		break
	}
	return row
}

// NamesNotUsed says on a row that the label names saved for this cluster are not the ones its reads use (they would make
// two labels one with the install's): an Ok row becomes a Warn, since what is saved does nothing.
func NamesNotUsed(row Row, why string) Row {
	if row.State == Ok {
		row.State = Warn
	}
	row.Detail += "; this cluster's saved label names are not used: " + why
	return row
}

func hasAll(have, want []string) bool { return len(have) > 0 && subset(want, have) }

// suggestLogs is the label_names value that gives this cluster the bundle's names: the fields that differ from the
// install's, {"logs": null} when they are the install's and the cluster has names of its own, none when they are the
// install's and it has none.
func suggestLogs(cfg, base LogLabels, b logBundle, clusterName string) json.RawMessage {
	kind := cfg.Kind
	if kind == "" {
		kind = cluster.LogStoreKindLoki
	}
	n := cluster.LogNames{Kind: kind}
	set := func(dst *string, v, baseV string) {
		if v != "" && v != baseV {
			*dst = v
		}
	}
	set(&n.Cluster, clusterName, base.Cluster)
	set(&n.Namespace, b.namespace, base.Namespace)
	set(&n.Container, b.container, base.Container)
	set(&n.Service, cfg.Service, base.Service)
	if !b.podInMetadata {
		set(&n.Pod, b.pod, base.Pod)
	}
	if b.podInMetadata != base.PodInMetadata {
		v := b.podInMetadata
		n.PodInMetadata = &v
	}
	if n == (cluster.LogNames{Kind: kind}) {
		if cfg == base {
			return nil
		}
		return json.RawMessage(`{"logs":null}`)
	}
	out, err := json.Marshal(map[string]*cluster.LogNames{"logs": &n})
	if err != nil {
		return nil
	}
	return out
}

func logBundleValues(b logBundle) string {
	var s strings.Builder
	s.WriteString("features:\n  logSearch:\n    labels:\n")
	fmt.Fprintf(&s, "      namespace: %s\n", b.namespace)
	if b.podInMetadata {
		s.WriteString("      podInMetadata: true\n")
	} else {
		fmt.Fprintf(&s, "      pod: %s\n", b.pod)
	}
	fmt.Fprintf(&s, "      container: %s\n", b.container)
	return s.String()
}

// TraceAttrs are the resource attribute names a cluster's trace reads use.
type TraceAttrs struct{ Cluster, Namespace string }

// TraceProbe is what the store holds under the cluster attribute names a collector may use (traces.AttributeProbe).
type TraceProbe struct {
	// Cluster is the attribute that carries the cluster's value ("" = none of the candidates did).
	Cluster string
	// Names are the resource attribute names of those spans.
	Names []string
}

// The namespace attribute names a collector may give, after the effective one.
var traceNamespaceNames = []string{"k8s.namespace.name", "namespace", "k8s.namespace"}

// TraceNamespaceNames is a copy of those names, so a caller cannot change the table.
func TraceNamespaceNames() []string { return slices.Clone(traceNamespaceNames) }

// TraceAttributesRow compares the resource attributes the install reads (cluster, namespace) with the tags the store
// lists. clusterValue is what the span attribute of this cluster has to say.
func TraceAttributesRow(clusterAttr, namespaceAttr, clusterValue string, present []string) Row {
	a := TraceAttrs{clusterAttr, namespaceAttr}
	return TraceAttributesRowWith(a, a, clusterValue, present, nil)
}

// TraceAttributesRowWith is TraceAttributesRow for a cluster that may have attribute names of its own: eff are the
// ones its reads use, base the install's, and probe what a read under other cluster attribute names found when the tag
// list under the effective one was empty. A cluster attribute that is under another name, or a namespace attribute that
// is under one of the usual names alone, comes with the label_names value for this cluster (Suggest).
func TraceAttributesRowWith(eff, base TraceAttrs, clusterValue string, present []string, probe *TraceProbe) Row {
	foundCluster := eff.Cluster
	if len(present) == 0 {
		if probe == nil || probe.Cluster == "" || probe.Cluster == eff.Cluster {
			return Row{ID: "trace_attributes", State: Unchecked, Detail: "the store lists no resource attributes in the last hour, so they are not compared"}
		}
		present, foundCluster = probe.Names, probe.Cluster
	}
	var missing []string
	row := Row{ID: "trace_attributes", Fix: &Fix{Kind: "values", Doc: DocTempo}}
	var snippets []string
	if foundCluster != eff.Cluster || !slices.Contains(present, eff.Cluster) {
		missing = append(missing, eff.Cluster)
		snippets = append(snippets, fmt.Sprintf("processors:\n  resource/cluster:\n    attributes:\n      - key: %s\n        value: %s\n        action: upsert", eff.Cluster, clusterValue))
	}
	namespace := eff.Namespace
	nsFound := slices.Contains(present, eff.Namespace)
	if !nsFound {
		missing = append(missing, eff.Namespace)
		snippets = append(snippets, fmt.Sprintf("processors:\n  k8sattributes:\n    extract:\n      metadata: [k8s.namespace.name]  # written as %s", eff.Namespace))
	}
	if len(missing) == 0 {
		row.State, row.Fix = Ok, nil
		row.Detail = "the resource attributes " + eff.Cluster + " and " + eff.Namespace + " are on the spans"
		return row
	}
	row.State = Warn
	row.Detail = "not on the spans: " + strings.Join(missing, ", ") + "; the collector has to add them (a resource or k8sattributes processor)"
	row.Fix.Text = strings.Join(snippets, "\n---\n")
	if foundCluster != eff.Cluster {
		row.Detail += "; this cluster's value is under the attribute " + foundCluster
	}
	resolved := true
	if !nsFound {
		var cands []string
		for _, c := range traceNamespaceNames {
			if slices.Contains(present, c) {
				cands = append(cands, c)
			}
		}
		if len(cands) == 1 {
			namespace = cands[0]
			row.Detail += "; the namespace is under the attribute " + namespace
		} else {
			resolved = false
		}
	}
	if resolved {
		row.Suggest = suggestTraces(eff, base, foundCluster, namespace)
	}
	return row
}

func suggestTraces(eff, base TraceAttrs, clusterAttr, namespaceAttr string) json.RawMessage {
	n := cluster.TraceNames{}
	if clusterAttr != base.Cluster {
		n.Cluster = clusterAttr
	}
	if namespaceAttr != base.Namespace {
		n.Namespace = namespaceAttr
	}
	if n == (cluster.TraceNames{}) {
		if eff == base {
			return nil
		}
		return json.RawMessage(`{"traces":null}`)
	}
	out, err := json.Marshal(map[string]*cluster.TraceNames{"traces": &n})
	if err != nil {
		return nil
	}
	return out
}

func subset(need, have []string) bool {
	for _, n := range need {
		if !slices.Contains(have, n) {
			return false
		}
	}
	return true
}

func listCapped(items []string, n int) string {
	if len(items) <= n {
		return strings.Join(items, ", ")
	}
	return strings.Join(items[:n], ", ") + fmt.Sprintf(" and %d more", len(items)-n)
}
