package k8s

import (
	"context"
	"reflect"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	fakediscovery "k8s.io/client-go/discovery/fake"
	fakedynamic "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"
)

// Envoy Gateway's and kgateway's targetSelectors pick the objects of a kind by their labels; each entry is one target
// named by its selector as kubectl prints it, next to the targetRefs of the same policy.
func TestPolicyTargets_TargetSelectors(t *testing.T) {
	spec := map[string]interface{}{
		"targetRefs": []interface{}{map[string]interface{}{"group": "gateway.networking.k8s.io", "kind": "Gateway", "name": "gw"}},
		"targetSelectors": []interface{}{
			map[string]interface{}{
				"group": "gateway.networking.k8s.io", "kind": "HTTPRoute",
				"matchLabels": map[string]interface{}{"tier": "front", "app": "web"},
			},
			map[string]interface{}{
				"kind": "HTTPRoute",
				"matchExpressions": []interface{}{
					map[string]interface{}{"key": "env", "operator": "In", "values": []interface{}{"prod", "stage"}},
					map[string]interface{}{"key": "canary", "operator": "DoesNotExist"},
				},
				"namespaces": map[string]interface{}{"from": "All"},
			},
			map[string]interface{}{
				"kind": "Gateway", "sectionName": "https",
				"matchLabels": map[string]interface{}{"edge": "true"},
				"namespaces":  map[string]interface{}{"from": "Selector", "selector": map[string]interface{}{"matchLabels": map[string]interface{}{"team": "a"}}},
			},
			map[string]interface{}{"kind": "HTTPRoute", "namespaces": map[string]interface{}{"from": "Same"}},
			"not an object",
		},
	}
	got := policyTargets(spec)
	want := []map[string]interface{}{
		{"kind": "Gateway", "name": "gw", "group": "gateway.networking.k8s.io"},
		{"kind": "HTTPRoute", "name": "app=web,tier=front", "group": "gateway.networking.k8s.io", "selector": true},
		{"kind": "HTTPRoute", "name": "!canary,env in (prod,stage)", "namespace": "*", "selector": true},
		{"kind": "Gateway", "name": "edge=true", "section": "https", "namespace": "team=a", "selector": true},
		{"kind": "HTTPRoute", "name": "<none>", "selector": true},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("targets\n got %v\nwant %v", got, want)
	}
	// the selector entries do not touch the object they were read from
	if _, ok := spec["targetSelectors"].([]interface{})[0].(map[string]interface{})["matchExpressions"]; ok {
		t.Error("reading a selector added a field to the policy")
	}
}

// A policy with targetSelectors alone was listed with no target before; Istio's selector and host shapes still come
// only when nothing else names a target.
func TestPolicyTargets_TargetSelectorsAloneAndOlderShapes(t *testing.T) {
	alone := policyTargets(map[string]interface{}{"targetSelectors": []interface{}{
		map[string]interface{}{"kind": "Service", "group": "", "matchLabels": map[string]interface{}{"app": "api"}},
	}})
	if len(alone) != 1 || alone[0]["kind"] != "Service" || alone[0]["name"] != "app=api" || alone[0]["selector"] != true {
		t.Errorf("targetSelectors alone = %v", alone)
	}
	if _, ok := alone[0]["group"]; ok {
		t.Errorf("the core group is written as no group: %v", alone[0])
	}
	for _, c := range []struct {
		spec map[string]interface{}
		want []map[string]interface{}
	}{
		{map[string]interface{}{"targetRef": map[string]interface{}{"kind": "Gateway", "name": "gw"}}, []map[string]interface{}{{"kind": "Gateway", "name": "gw"}}},
		{map[string]interface{}{"selector": map[string]interface{}{"matchLabels": map[string]interface{}{"app": "web"}}}, []map[string]interface{}{{"kind": "selector", "name": "app=web"}}},
		{map[string]interface{}{"host": "web.web.svc.cluster.local"}, []map[string]interface{}{{"kind": "host", "name": "web.web.svc.cluster.local"}}},
		{map[string]interface{}{"targetSelectors": []interface{}{}}, []map[string]interface{}{}},
	} {
		if got := policyTargets(c.spec); !reflect.DeepEqual(got, c.want) {
			t.Errorf("policyTargets(%v) = %v, want %v", c.spec, got, c.want)
		}
	}
}

// kgateway's policy CRDs carry the GEP-713 label, so a TrafficPolicy is found without a table entry, and its
// targetSelectors name its targets.
func TestGetGatewayPolicies_KgatewayByLabelWithTargetSelectors(t *testing.T) {
	fakeCS := fake.NewSimpleClientset()
	disc := fakeCS.Discovery().(*fakediscovery.FakeDiscovery)
	disc.Resources = []*metav1.APIResourceList{
		{GroupVersion: "gateway.kgateway.dev/v1alpha1", APIResources: []metav1.APIResource{{Name: "trafficpolicies", Kind: "TrafficPolicy", Namespaced: true}}},
	}
	crd := obj("apiextensions.k8s.io/v1", "CustomResourceDefinition", "", "trafficpolicies.gateway.kgateway.dev", map[string]interface{}{
		"group": "gateway.kgateway.dev", "scope": "Namespaced",
		"names":    map[string]interface{}{"plural": "trafficpolicies", "kind": "TrafficPolicy"},
		"versions": []interface{}{map[string]interface{}{"name": "v1alpha1", "served": true, "storage": true}},
	}, nil)
	crd.Object["metadata"].(map[string]interface{})["labels"] = map[string]interface{}{gatewayPolicyLabel: "Direct"}
	tp := obj("gateway.kgateway.dev/v1alpha1", "TrafficPolicy", "web", "rate", map[string]interface{}{
		"targetSelectors": []interface{}{map[string]interface{}{
			"group": "gateway.networking.k8s.io", "kind": "HTTPRoute", "matchLabels": map[string]interface{}{"app": "web"},
		}},
	}, nil)
	dyn := fakedynamic.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), map[schema.GroupVersionResource]string{
		crdGVR: "CustomResourceDefinitionList",
		{Group: "gateway.kgateway.dev", Version: "v1alpha1", Resource: "trafficpolicies"}: "TrafficPolicyList",
	}, crd, tp)
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{dynamic: dyn, discovery: disc})

	out, err := s.GetGatewayPolicies(context.Background(), "", nil)
	if err != nil {
		t.Fatalf("GetGatewayPolicies: %v", err)
	}
	items := out["items"].([]map[string]interface{})
	if len(items) != 1 {
		t.Fatalf("items = %v, want the one TrafficPolicy", items)
	}
	if items[0]["source"] != "label" {
		t.Errorf("source = %v, want label", items[0]["source"])
	}
	want := []map[string]interface{}{{"kind": "HTTPRoute", "name": "app=web", "group": "gateway.networking.k8s.io", "selector": true}}
	if got := items[0]["targets"]; !reflect.DeepEqual(got, want) {
		t.Errorf("targets = %v, want %v", got, want)
	}
}
