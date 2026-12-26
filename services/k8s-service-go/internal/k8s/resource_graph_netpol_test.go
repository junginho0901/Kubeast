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
