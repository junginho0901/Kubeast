package k8s

import (
	"context"
	"fmt"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	discoveryv1 "k8s.io/api/discovery/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
)

func lastHop(t *testing.T, r *pathReader) PathHop {
	t.Helper()
	leg := traceOf(t, r, "ingress/shop/site", "").Legs[0]
	return leg.Hops[len(leg.Hops)-1]
}

func unreadKinds(count int) func(context.Context, string) []NetpolUnevaluated {
	return func(context.Context, string) []NetpolUnevaluated {
		return []NetpolUnevaluated{{Kind: "CiliumNetworkPolicy", Group: "cilium.io", Count: count}}
	}
}

func denyIngress() *networkingv1.NetworkPolicy {
	return &networkingv1.NetworkPolicy{ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: "deny"},
		Spec: networkingv1.NetworkPolicySpec{PolicyTypes: []networkingv1.PolicyType{networkingv1.PolicyTypeIngress}}}
}

// A kind that could not be listed is not said to exist, and beside plugin policies a refusal is not the last word.
func TestPathPluginPolicies(t *testing.T) {
	r, _ := pathReaderOf([]runtime.Object{ingressTo("web")})
	r.np.unevaluated = unreadKinds(-1)
	if h := lastHop(t, r); h.Code != "netpol_other_policies_unread" {
		t.Errorf("%+v", h)
	}
	r, _ = pathReaderOf([]runtime.Object{ingressTo("web"), denyIngress()})
	r.np.unevaluated = unreadKinds(1)
	r.from = &NetpolRef{Kind: "pod", Namespace: "edge", Name: "envoy-1"}
	if h := lastHop(t, r); h.Status != PathUnknown || h.Code != "netpol_denied_other_policies" || h.Params["kinds"] != "CiliumNetworkPolicy" {
		t.Errorf("%+v", h)
	}
}

// With a sender, only the first pods of a large Service are judged: that is not "every one is reached".
func TestPathSenderWithMorePodsThanLookedAtIsNotReachable(t *testing.T) {
	ready, port := true, "http"
	slice := &discoveryv1.EndpointSlice{ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: "web-many", Labels: map[string]string{discoveryv1.LabelServiceName: "web"}},
		Ports: []discoveryv1.EndpointPort{{Name: &port}}}
	objects := []runtime.Object{ingressTo("web"), slice}
	for i := range netpolMaxPods + 5 {
		name, ip := fmt.Sprintf("web-m%03d", i), fmt.Sprintf("10.244.1.%d", i)
		objects = append(objects, npPod("shop", name, ip, map[string]string{"app": "web"}))
		slice.Endpoints = append(slice.Endpoints, discoveryv1.Endpoint{Addresses: []string{ip}, Conditions: discoveryv1.EndpointConditions{Ready: &ready},
			TargetRef: &corev1.ObjectReference{Kind: "Pod", Name: name}})
	}
	r, _ := pathReaderOf(objects)
	r.from = &NetpolRef{Kind: "pod", Namespace: "edge", Name: "envoy-1"}
	if h := lastHop(t, r); h.Status != PathUnknown || h.Code != "netpol_pods_unchecked" {
		t.Errorf("%+v", h)
	}
	// the pods looked at are refused: the rest were not, so only some are said to be
	r, _ = pathReaderOf(append(objects, denyIngress()))
	r.from = &NetpolRef{Kind: "pod", Namespace: "edge", Name: "envoy-1"}
	if h := lastHop(t, r); h.Status != PathBlocked || h.Code != "netpol_denied_some" {
		t.Errorf("%+v", h)
	}
}

// The sender is judged by its template: having more pods than are read says nothing about the backends.
func TestPathLargeSenderWithFewBackendsIsReachable(t *testing.T) {
	labels := map[string]string{"app": "agent"}
	objects := []runtime.Object{ingressTo("web"), &appsv1.DaemonSet{ObjectMeta: metav1.ObjectMeta{Namespace: "edge", Name: "agent"},
		Spec: appsv1.DaemonSetSpec{Selector: &metav1.LabelSelector{MatchLabels: labels},
			Template: corev1.PodTemplateSpec{ObjectMeta: metav1.ObjectMeta{Labels: labels}}}}}
	for i := range netpolMaxPods + 10 {
		objects = append(objects, npPod("edge", fmt.Sprintf("agent-%03d", i), fmt.Sprintf("10.244.2.%d", i), labels))
	}
	r, _ := pathReaderOf(objects)
	r.from = &NetpolRef{Kind: "daemonset", Namespace: "edge", Name: "agent"}
	if h := lastHop(t, r); h.Status != PathOK {
		t.Errorf("%+v", h)
	}
}

// A baseline policy is looked at after NetworkPolicy, so it cannot open what one refused.
func TestPathBaselinePolicyDoesNotOpenARefusal(t *testing.T) {
	r, _ := pathReaderOf([]runtime.Object{ingressTo("web"), denyIngress()})
	r.np.unevaluated = func(context.Context, string) []NetpolUnevaluated {
		return []NetpolUnevaluated{{Kind: "BaselineAdminNetworkPolicy", Group: "policy.networking.k8s.io", Count: 1}}
	}
	r.from = &NetpolRef{Kind: "pod", Namespace: "edge", Name: "envoy-1"}
	if h := lastHop(t, r); h.Status != PathBlocked || h.Code != "netpol_denied" {
		t.Errorf("%+v", h)
	}
}

// MIG's mixed strategy time-slices per profile: gpu.replicas 1 beside mig-1g.5gb.replicas 4 is shared.
func TestGPUDashboard_MIGProfileReplicasAreTimeSlicing(t *testing.T) {
	labels := map[string]string{"nvidia.com/gpu.product": "A100", "nvidia.com/gpu.replicas": "1", "nvidia.com/mig-1g.5gb.replicas": "4"}
	api := &listAPI{objects: map[string]any{"/api/v1/nodes": corev1.NodeList{Items: []corev1.Node{
		gpuNodeObj("a100", corev1.ConditionTrue, false, labels, gpuList("nvidia.com/mig-1g.5gb", "7"))}}}}
	res, err := api.serve(t).GetGPUDashboard(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	cfg, _ := res["time_slicing_config"].(map[string]interface{})
	if res["time_slicing_enabled"] != true || cfg["node_label"] != "nvidia.com/mig-1g.5gb.replicas" {
		t.Errorf("%v %v", res["time_slicing_enabled"], cfg)
	}
}

// A whole-GPU series beside its instances is not memory on top of theirs.
func TestGPUMetrics_WholeGPUBesideItsInstancesIsCountedOnce(t *testing.T) {
	rows := []dcgmRow{}
	for id, used := range map[string]float64{"": 400, "7": 100, "8": 300} {
		labels := map[string]string{"__name__": "DCGM_FI_DEV_FB_USED", "UUID": "GPU-a"}
		free := map[string]string{"__name__": "DCGM_FI_DEV_FB_FREE", "UUID": "GPU-a"}
		if id != "" {
			labels["GPU_I_ID"], free["GPU_I_ID"] = id, id
		}
		rows = append(rows, dcgmRow{labels, used}, dcgmRow{free, 1000})
	}
	got, err := dcgmStoreService(t, rows, "").GetGPUMetrics(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got["total_memory_used_mb"] != 400.0 {
		t.Errorf("%v", got["total_memory_used_mb"])
	}
}
