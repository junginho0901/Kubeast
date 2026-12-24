package connectioncheck

import (
	"fmt"
	"slices"
	"strings"
)

// Presence ids and the series each one asks for.
const (
	PresCAdvisor     = "cadvisor"
	PresKSM          = "kube_state_metrics"
	PresNode         = "node"
	PresVolume       = "volume_stats"
	PresOpenCost     = "opencost"
	PresServiceGraph = "service_graph"
	PresServiceNS    = "service_graph_namespace"
)

type presence struct{ id, expr, label string }

var presences = []presence{
	{PresCAdvisor, "count(container_cpu_usage_seconds_total)", "cAdvisor (container_cpu_usage_seconds_total)"},
	{PresKSM, "count(kube_pod_info)", "kube-state-metrics (kube_pod_info)"},
	{PresNode, "count(node_load1 or system_cpu_load_average_1m)", "node-exporter or hostmetrics (node_load1, system_cpu_load_average_1m)"},
	{PresVolume, "count(kubelet_volume_stats_used_bytes)", "kubelet volume stats (kubelet_volume_stats_used_bytes)"},
	{PresOpenCost, "count(node_total_hourly_cost)", "OpenCost (node_total_hourly_cost)"},
	{PresServiceGraph, "count(traces_service_graph_request_total)", "the traces' service graph (traces_service_graph_request_total)"},
	{PresServiceNS, `count(traces_service_graph_request_total{client_k8s_namespace_name!=""})`, "the service graph's client_k8s_namespace_name"},
}

// PresenceIDs are the ids asked for, in the order the row lists them: opencost and the service graph only when on.
func PresenceIDs(costOn, callGraphOn bool) []string {
	ids := []string{PresCAdvisor, PresKSM, PresNode, PresVolume}
	if costOn {
		ids = append(ids, PresOpenCost)
	}
	if callGraphOn {
		ids = append(ids, PresServiceGraph, PresServiceNS)
	}
	return ids
}

// PresenceQuery is one instant query that answers for every id: each part is a count labelled with its id, so the series
// that come back name the ones that exist.
func PresenceQuery(ids []string) string {
	var parts []string
	for _, p := range presences {
		if slices.Contains(ids, p.id) {
			parts = append(parts, fmt.Sprintf(`label_replace(%s, "m", "%s", "", "")`, p.expr, p.id))
		}
	}
	return strings.Join(parts, " or ")
}

// PresenceRow turns the ids the query returned into the row.
func PresenceRow(ids []string, found []string) Row {
	var missing []string
	for _, p := range presences {
		if slices.Contains(ids, p.id) && !slices.Contains(found, p.id) {
			if p.id == PresServiceNS && !slices.Contains(found, PresServiceGraph) {
				continue // no service graph at all: that is the line above
			}
			missing = append(missing, p.label)
		}
	}
	if len(missing) == 0 {
		return Row{ID: "metric_presence", State: Ok, Detail: "every series Kubeast reads is in Prometheus"}
	}
	row := Row{ID: "metric_presence", State: Warn, Detail: "not in Prometheus: " + strings.Join(missing, "; "), Fix: &Fix{Kind: "command", Doc: DocPrometheus}}
	if slices.Contains(missing, presences[6].label) {
		row.Fix.Kind = "values"
		row.Fix.Doc = DocTempo
		row.Fix.Text = "metrics_generator:\n  processor:\n    service_graphs:\n      dimensions: [k8s.namespace.name]\n      enable_client_server_prefix: true"
	} else {
		row.Fix.Text = "see the step that installs it in " + DocStack
	}
	return row
}

// SharedStoreNote adds to a presence row that found none of the series what a cluster of a shared store may do about it:
// every query of this cluster is narrowed by one label of the store, and a cluster whose series carry its value under
// another name matches nothing.
func SharedStoreNote(row Row, found []string, labelName, labelValue string) Row {
	if len(found) > 0 || row.State == Ok || labelName == "" || labelValue == "" {
		return row
	}
	row.Detail += fmt.Sprintf("; the cluster label %s=%q matched no series: if this cluster's series carry the value under another label, set Edit → Label names → Metrics", labelName, labelValue)
	return row
}

// Node is a node's name and addresses.
type Node struct {
	Name string
	IPs  []string
}

// NodeMatchRow compares the instance label of the node metrics with the nodes' names and addresses.
func NodeMatchRow(instances []string, nodes []Node) Row {
	if len(instances) == 0 || len(nodes) == 0 {
		return Row{ID: "node_label_match", State: Unchecked, Detail: "not compared: no node metrics or no node list to compare"}
	}
	hosts := map[string]bool{}
	for _, n := range nodes {
		hosts[n.Name] = true
		hosts[strings.SplitN(n.Name, ".", 2)[0]] = true
		for _, ip := range n.IPs {
			hosts[ip] = true
		}
	}
	matched := 0
	for _, in := range instances {
		host := in
		if i := strings.LastIndex(in, ":"); i > 0 && !strings.Contains(in[i:], "]") {
			host = in[:i]
		}
		if hosts[host] {
			matched++
		}
	}
	if matched > 0 {
		return Row{ID: "node_label_match", State: Ok, Detail: fmt.Sprintf("%d of %d node metric instances name a node or its address", matched, len(instances))}
	}
	return Row{ID: "node_label_match", State: Warn,
		Detail: "no node metric instance (" + listCapped(instances, 3) + ") names a node or its address: the node screens read the series of the instance that is the node",
		Fix:    &Fix{Kind: "values", Doc: DocPrometheus, Text: "# kube-prometheus-stack\nprometheus-node-exporter:\n  prometheus:\n    monitor:\n      relabelings:\n        - action: replace\n          sourceLabels: [__meta_kubernetes_pod_node_name]\n          targetLabel: instance\n---\n# prometheus chart\nserverFiles:\n  prometheus.yml:\n    scrape_configs:\n      - job_name: node-exporter\n        relabel_configs:\n          - action: replace\n            source_labels: [__meta_kubernetes_pod_node_name]\n            target_label: instance"}}
}
