package templates

import (
	"regexp"
	"slices"
	"strings"
	"testing"
)

func exprsOf(t *testing.T, id string) []string {
	t.Helper()
	for _, tpl := range All() {
		if tpl.ID == id {
			var out []string
			for _, p := range tpl.Dashboard.Spec.Panels {
				for _, q := range p.Queries {
					out = append(out, q.Expr)
				}
			}
			slices.Sort(out)
			return out
		}
	}
	t.Fatalf("no template %s", id)
	return nil
}

// Two kube-state-metrics (or one scraped twice) give every object two series, which a sum adds twice.
func TestNoTemplateAddsAKubeStateMetricsSeriesTwice(t *testing.T) {
	read := regexp.MustCompile(`kube_(?:pod|node)_[a-z_]+`)
	// the sum's own selector: a metric directly inside sum (…) with nothing that takes each object once
	for _, tpl := range All() {
		for id, p := range tpl.Dashboard.Spec.Panels {
			for _, q := range p.Queries {
				if strings.Contains(q.Expr, "sum") && read.MatchString(q.Expr) && !strings.Contains(q.Expr, "max by (") && !strings.Contains(q.Expr, "unless on (") {
					t.Errorf("%s: %s: %s", tpl.ID, id, q.Expr)
				}
			}
		}
	}
}

func TestTheNodeNetworkPanelsLeaveVirtualDevicesOut(t *testing.T) {
	n := 0
	for _, e := range exprsOf(t, "k8s-nodes") {
		if strings.Contains(e, "node_network_") {
			n++
			if !strings.Contains(e, `device!~"lo|veth.+|cali.+|`) {
				t.Error(e)
			}
		}
	}
	if n != 2 {
		t.Errorf("%d network queries", n)
	}
}

func TestPodNetworkPanelsLeaveHostNetworkPodsOutAndStayUsableWithoutKubeStateMetrics(t *testing.T) {
	for _, e := range exprsOf(t, "k8s-network") {
		if strings.Count(e, `unless on (namespace, pod) label_replace(label_replace(max_over_time(kube_pod_info{host_network="true"}[$__rate_interval]), "namespace", "$1", "exported_namespace", "(.+)"), "pod", "$1", "exported_pod", "(.+)")`) != strings.Count(e, "rate(") {
			t.Error(e)
		}
	}
	for _, tpl := range All() {
		if tpl.ID == "k8s-network" && slices.Contains(tpl.Requires, "kube_pod_info") {
			t.Error("kube_pod_info is required")
		}
	}
}

func TestMemoryAgainstLimitsCountsTheContainersThatHaveALimit(t *testing.T) {
	for _, e := range exprsOf(t, "k8s-workloads") {
		if strings.Contains(e, "resource=\"memory\"") {
			if strings.Count(e, "and on (namespace, pod, container)") != 2 {
				t.Error(e)
			}
			return
		}
	}
	t.Fatal("no memory limit query")
}

// A scrape without honor_labels keeps the object's namespace, pod and container in exported_ labels: the workload
// template joins and picks by those where they are.
func TestTheWorkloadTemplateReadsTheObjectsOwnNames(t *testing.T) {
	n := 0
	for _, e := range exprsOf(t, "k8s-workloads") {
		ksm := strings.Count(e, "kube_pod_container_")
		if ksm == 0 {
			continue
		}
		n++
		for _, label := range []string{"namespace", "pod", "container"} {
			if got := strings.Count(e, `"`+label+`", "$1", "exported_`+label+`", "(.+)"`); got < 1 {
				t.Errorf("%s is not taken from exported_%s: %s", label, label, e)
			}
		}
		if strings.Contains(e, `namespace="$namespace"`) && !strings.Contains(e, `exported_namespace="$namespace"`) {
			t.Error(e)
		}
	}
	if n != 3 {
		t.Errorf("%d queries over kube-state-metrics, want 3", n)
	}
}

// cAdvisor's series of a node's own interfaces have no namespace: they are no namespace's traffic.
func TestTheNetworkTemplateLeavesSeriesWithoutANamespaceOut(t *testing.T) {
	for _, e := range exprsOf(t, "k8s-network") {
		if strings.Count(e, `{namespace!=""}[`) != strings.Count(e, "rate(") {
			t.Error(e)
		}
	}
}

// The other templates' panels over kube-state-metrics name the object's namespace, honor_labels or not, and the
// workload template's namespace variable offers the containers' own namespaces.
func TestTheClusterAndPodHealthTemplatesReadTheObjectsOwnNamespace(t *testing.T) {
	want := map[string]int{"k8s-pod-health": 3, "k8s-cluster-overview": 1}
	for id, n := range want {
		got := 0
		for _, e := range exprsOf(t, id) {
			if !strings.Contains(e, "kube_pod_container_status_") && !strings.Contains(e, "kube_deployment_") {
				continue
			}
			got++
			if !strings.Contains(e, `"namespace", "$1", "exported_namespace", "(.+)"`) || strings.Contains(e, "exported_namespace, exported_pod") {
				t.Errorf("%s: %s", id, e)
			}
		}
		if got != n {
			t.Errorf("%s: %d queries, want %d", id, got, n)
		}
	}
	for _, tpl := range All() {
		if tpl.ID != "k8s-workloads" {
			continue
		}
		for _, v := range tpl.Dashboard.Spec.Variables {
			if v.Name == "namespace" && (v.Query == nil || v.Query.Expr != `container_memory_working_set_bytes{container!=""}`) {
				t.Errorf("namespace variable: %+v", v.Query)
			}
		}
	}
}

// No panel of the cluster and pod health templates keeps exported_ labels apart: both kinds of scrape would add a Pod or
// a Node twice.
func TestTheClusterAndPodHealthTemplatesKeepNoExportedLabelApart(t *testing.T) {
	kept := regexp.MustCompile(`by \([^)]*exported_`)
	for _, id := range []string{"k8s-pod-health", "k8s-cluster-overview"} {
		for _, e := range exprsOf(t, id) {
			if kept.MatchString(e) {
				t.Errorf("%s: %s", id, e)
			}
		}
	}
}
