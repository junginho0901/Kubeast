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
		if strings.Count(e, `unless on (namespace, pod) max_over_time(kube_pod_info{host_network="true",exported_pod=""}[$__rate_interval])`) != strings.Count(e, "rate(") {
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
