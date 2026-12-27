package k8s

import (
	"slices"
	"testing"

	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// A NetworkPolicy's edges go to the pods its podSelector selects, with a selector's own meaning.
func TestResourceGraphNetworkPolicySelector(t *testing.T) {
	in := func(op metav1.LabelSelectorOperator, key string, values ...string) []metav1.LabelSelectorRequirement {
		return []metav1.LabelSelectorRequirement{{Key: key, Operator: op, Values: values}}
	}
	for _, c := range []struct {
		name     string
		selector metav1.LabelSelector
		want     []string
	}{
		{"empty selects every pod of the namespace", metav1.LabelSelector{}, []string{"api", "bare", "web"}},
		{"empty matchLabels too", metav1.LabelSelector{MatchLabels: map[string]string{}}, []string{"api", "bare", "web"}},
		{"In", metav1.LabelSelector{MatchExpressions: in(metav1.LabelSelectorOpIn, "app", "web")}, []string{"web"}},
		{"NotIn", metav1.LabelSelector{MatchExpressions: in(metav1.LabelSelectorOpNotIn, "app", "web")}, []string{"api", "bare"}},
		{"Exists", metav1.LabelSelector{MatchExpressions: in(metav1.LabelSelectorOpExists, "app")}, []string{"api", "web"}},
		{"DoesNotExist", metav1.LabelSelector{MatchExpressions: in(metav1.LabelSelectorOpDoesNotExist, "app")}, []string{"bare"}},
		{"matchLabels and matchExpressions both hold", metav1.LabelSelector{MatchLabels: map[string]string{"tier": "x"},
			MatchExpressions: in(metav1.LabelSelectorOpNotIn, "app", "web")}, []string{"api"}},
		{"an invalid selector selects none", metav1.LabelSelector{MatchExpressions: in("Near", "app")}, nil},
	} {
		res := &rgResources{
			pods: []rgPod{
				{name: "web", namespace: "shop", labels: map[string]string{"app": "web", "tier": "x"}},
				{name: "api", namespace: "shop", labels: map[string]string{"app": "api", "tier": "x"}},
				{name: "bare", namespace: "shop"},
				{name: "other", namespace: "tills", labels: map[string]string{"app": "web", "tier": "x"}},
			},
			networkPolicies: []networkingv1.NetworkPolicy{{ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: "p"},
				Spec: networkingv1.NetworkPolicySpec{PodSelector: c.selector}}},
		}
		_, edges := buildResourceGraph(res, nil, ResourceGraphOptions{})
		var got []string
		for _, e := range edges {
			if e.Type == RGEdgeNetworkPolicy {
				got = append(got, e.Target[len("Pod/shop/"):])
			}
		}
		slices.Sort(got)
		if !slices.Equal(got, c.want) {
			t.Errorf("%s: selected %v, want %v", c.name, got, c.want)
		}
	}
}

// A pod on its node's network says so in the answer, alone or in a box, and never shares a box with pods that are not.
func TestResourceGraphSaysAPodUsesTheHostNetwork(t *testing.T) {
	res := webGraph(24)
	for i := range res.pods {
		res.pods[i].hostNetwork = i < 12
	}
	nodes, edges := buildResourceGraph(res, []string{"shop"}, ResourceGraphOptions{GroupPods: true})
	on := map[int]int{}
	for _, n := range groupsOf(nodes) {
		if n.HostNetwork {
			on[n.Count]++
		}
	}
	if len(groupsOf(nodes)) != 2 || on[12] != 1 {
		t.Fatalf("groups %+v", groupsOf(nodes))
	}
	said := 0
	for _, n := range buildResourceGraphResponse(nodes, edges)["nodes"].([]map[string]interface{}) {
		if n["hostNetwork"] == true {
			said++
		}
	}
	if said != 1 {
		t.Errorf("hostNetwork said on %d nodes, want 1", said)
	}
	p := groupTestPod("cni", "DaemonSet", "cni", "node-a")
	p.Spec.HostNetwork = true
	alone, _ := buildResourceGraph(&rgResources{pods: []rgPod{toRGPod(&p)}}, []string{"shop"}, ResourceGraphOptions{GroupPods: true})
	if !alone["Pod/shop/cni"].HostNetwork {
		t.Errorf("a pod on its own does not say it: %+v", alone)
	}
}
