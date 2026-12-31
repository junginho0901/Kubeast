package k8s

import (
	"context"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	discoveryv1 "k8s.io/api/discovery/v1"
	networkingv1 "k8s.io/api/networking/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/intstr"
	fakedynamic "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

func gwObj(kind, ns, name string, spec, status map[string]interface{}) *unstructured.Unstructured {
	o := &unstructured.Unstructured{Object: map[string]interface{}{"spec": spec}}
	if status != nil {
		o.Object["status"] = status
	}
	o.SetAPIVersion("gateway.networking.k8s.io/v1")
	o.SetKind(kind)
	o.SetNamespace(ns)
	o.SetName(name)
	return o
}

func cond(t, s string) map[string]interface{} {
	return map[string]interface{}{"type": t, "status": s, "reason": "R", "message": "m"}
}

func epSlice(ns, svc, port, pod string, ready bool) *discoveryv1.EndpointSlice {
	r := ready
	return &discoveryv1.EndpointSlice{
		ObjectMeta: metav1.ObjectMeta{Namespace: ns, Name: svc + "-abc", Labels: map[string]string{discoveryv1.LabelServiceName: svc}},
		Ports:      []discoveryv1.EndpointPort{{Name: &port}},
		Endpoints: []discoveryv1.Endpoint{{Addresses: []string{"10.0.0.1"}, Conditions: discoveryv1.EndpointConditions{Ready: &r},
			TargetRef: &corev1.ObjectReference{Kind: "Pod", Name: pod}}},
	}
}

func svcObj(ns, name, app string) *corev1.Service {
	return &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{Namespace: ns, Name: name},
		Spec:       corev1.ServiceSpec{Selector: map[string]string{"app": app}, Ports: []corev1.ServicePort{{Name: "http", Port: 80, TargetPort: intstr.FromInt(8080)}}},
	}
}

func gv(res string) schema.GroupVersionResource {
	return schema.GroupVersionResource{Group: gatewayAPIGroup, Version: "v1", Resource: res}
}

func pathReaderOf(kube []runtime.Object, gw ...runtime.Object) (*pathReader, *fake.Clientset) {
	base := []runtime.Object{
		npNamespace("shop", nil), npNamespace("edge", map[string]string{"team": "edge"}), npNamespace("other", nil),
		npPod("shop", "web-1", "10.244.0.10", map[string]string{"app": "web"}),
		npPod("edge", "envoy-1", "10.244.5.5", map[string]string{"app": "envoy"}),
		svcObj("shop", "web", "web"), svcObj("shop", "empty", "none"), svcObj("other", "api", "api"),
		epSlice("shop", "web", "http", "web-1", true), epSlice("shop", "empty", "http", "x", false), epSlice("other", "api", "http", "api-1", true),
	}
	cs := fake.NewSimpleClientset(append(base, kube...)...)
	dyn := fakedynamic.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), map[schema.GroupVersionResource]string{
		gv("httproutes"): "HTTPRouteList", gv("grpcroutes"): "GRPCRouteList", gv("gateways"): "GatewayList", gv("referencegrants"): "ReferenceGrantList",
	})
	// the fake client files an object under the plural it guesses from the kind, which for Gateway is "gatewaies"
	for _, o := range gw {
		u := o.(*unstructured.Unstructured)
		if _, err := dyn.Resource(gv(strings.ToLower(u.GetKind())+"s")).Namespace(u.GetNamespace()).Create(context.Background(), u, metav1.CreateOptions{}); err != nil {
			panic(err)
		}
	}
	np := &netpolReader{cs: cs, unevaluated: func(context.Context, string) []NetpolUnevaluated { return []NetpolUnevaluated{} }}
	return &pathReader{cs: cs, dyn: dyn, gvr: gv, np: np, nsLabel: map[string]map[string]string{}}, cs
}

func ingressTo(svc string) *networkingv1.Ingress {
	pt := networkingv1.PathTypePrefix
	return &networkingv1.Ingress{
		ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: "site"},
		Spec: networkingv1.IngressSpec{Rules: []networkingv1.IngressRule{{Host: "a.example.com", IngressRuleValue: networkingv1.IngressRuleValue{HTTP: &networkingv1.HTTPIngressRuleValue{
			Paths: []networkingv1.HTTPIngressPath{{Path: "/", PathType: &pt, Backend: networkingv1.IngressBackend{Service: &networkingv1.IngressServiceBackend{Name: svc, Port: networkingv1.ServiceBackendPort{Number: 80}}}}},
		}}}}},
	}
}

func traceOf(t *testing.T, r *pathReader, start string, port string) *NetworkPathResult {
	t.Helper()
	ps, err := ParsePathStart(start)
	if err != nil {
		t.Fatal(err)
	}
	res, err := r.trace(context.Background(), ps, port)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func kinds(h []PathHop) []string {
	out := []string{}
	for _, x := range h {
		out = append(out, x.Kind+":"+x.Status+":"+x.Code)
	}
	return out
}

func TestPathIngressReachableWhenNotIsolated(t *testing.T) {
	r, _ := pathReaderOf([]runtime.Object{ingressTo("web")})
	res := traceOf(t, r, "ingress/shop/site", "")
	if len(res.Legs) != 1 || res.Legs[0].Result != PathReachable || res.Legs[0].FirstIssue != -1 {
		t.Fatalf("%+v", res.Legs)
	}
	want := []string{"Ingress:ok:", "Service:ok:", "EndpointSlice:ok:", "NetworkPolicy:ok:netpol_not_isolated"}
	if got := kinds(res.Legs[0].Hops); len(got) != 4 || got[1] != want[1] || got[3] != want[3] {
		t.Fatalf("%v", got)
	}
}

func TestPathServiceWithNoReadyEndpointsBreaksThere(t *testing.T) {
	r, _ := pathReaderOf([]runtime.Object{ingressTo("empty")})
	leg := traceOf(t, r, "ingress/shop/site", "").Legs[0]
	if leg.Result != PathBrokenAt || leg.Hops[leg.FirstIssue].Code != "no_ready_endpoints" || leg.Hops[leg.FirstIssue].Kind != "EndpointSlice" {
		t.Fatalf("%+v", leg)
	}
}

func TestPathMissingServiceAndPort(t *testing.T) {
	r, _ := pathReaderOf([]runtime.Object{ingressTo("ghost")})
	leg := traceOf(t, r, "ingress/shop/site", "").Legs[0]
	if leg.Result != PathBrokenAt || leg.Hops[1].Code != "service_not_found" {
		t.Fatalf("%+v", leg)
	}
	hops, err := r.serviceHops(context.Background(), "shop", "web", "", 81, "")
	if err != nil || hops[0].Code != "service_port_missing" {
		t.Fatalf("%v %v", hops, err)
	}
}

func TestPathForbiddenReadIsNotVisible(t *testing.T) {
	r, cs := pathReaderOf([]runtime.Object{ingressTo("web")})
	cs.PrependReactor("get", "services", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewForbidden(schema.GroupResource{Resource: "services"}, "web", nil)
	})
	leg := traceOf(t, r, "ingress/shop/site", "").Legs[0]
	if leg.Result != PathUnsure || leg.Hops[1].Status != PathNotVisible {
		t.Fatalf("%+v", leg)
	}
}

func TestPathOutsideGrantIsNotVisible(t *testing.T) {
	r, _ := pathReaderOf([]runtime.Object{ingressTo("web")})
	r.allowed = func(ns string) bool { return ns == "edge" }
	ps, _ := ParsePathStart("ingress/shop/site")
	if _, err := r.trace(context.Background(), ps, ""); !apierrors.IsForbidden(err) {
		t.Fatalf("start in a namespace outside the grant is forbidden: %v", err)
	}
	r.allowed = func(ns string) bool { return ns != "other" }
	hops, _ := r.serviceHops(context.Background(), "other", "api", "", 80, "")
	if hops[0].Status != PathNotVisible || hops[0].Code != "outside_grant" {
		t.Fatalf("%v", hops)
	}
}

func TestPathNetworkPolicyWithSender(t *testing.T) {
	deny := &networkingv1.NetworkPolicy{
		ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: "web-only-shop"},
		Spec: networkingv1.NetworkPolicySpec{
			PodSelector: metav1.LabelSelector{MatchLabels: map[string]string{"app": "web"}},
			PolicyTypes: []networkingv1.PolicyType{networkingv1.PolicyTypeIngress},
			Ingress: []networkingv1.NetworkPolicyIngressRule{{From: []networkingv1.NetworkPolicyPeer{
				{NamespaceSelector: &metav1.LabelSelector{MatchLabels: map[string]string{"team": "ops"}}},
			}}},
		},
	}
	r, _ := pathReaderOf([]runtime.Object{ingressTo("web"), deny})
	leg := traceOf(t, r, "ingress/shop/site", "").Legs[0]
	if last := leg.Hops[len(leg.Hops)-1]; last.Status != PathUnknown || last.Code != "netpol_isolated_name_sender" {
		t.Fatalf("isolated without a named sender is unknown: %+v", last)
	}
	r.from = &NetpolRef{Kind: "pod", Namespace: "edge", Name: "envoy-1"}
	leg = traceOf(t, r, "ingress/shop/site", "").Legs[0]
	last := leg.Hops[len(leg.Hops)-1]
	if leg.Result != PathBrokenAt || last.Status != PathBlocked || last.Code != "netpol_denied" {
		t.Fatalf("edge has no team=ops label: %+v", leg)
	}
}

func TestPathReadsTheSenderOnceForAllLegs(t *testing.T) {
	r, cs := pathReaderOf(nil)
	r.from = &NetpolRef{Kind: "pod", Namespace: "edge", Name: "envoy-1"}
	for _, to := range [][2]string{{"shop", "web"}, {"other", "api"}} {
		if _, err := r.serviceHops(context.Background(), to[0], to[1], "http", 80, corev1.ProtocolTCP); err != nil {
			t.Fatal(err)
		}
	}
	read := 0
	for _, a := range cs.Actions() {
		if get, ok := a.(k8stesting.GetAction); ok && a.GetResource().Resource == "pods" && get.GetName() == "envoy-1" {
			read++
		}
	}
	if read != 1 {
		t.Errorf("the sender was read %d times", read)
	}
}

func listener(name, proto, host, from string) map[string]interface{} {
	l := map[string]interface{}{"name": name, "protocol": proto, "port": int64(80), "allowedRoutes": map[string]interface{}{"namespaces": map[string]interface{}{"from": from}}}
	if host != "" {
		l["hostname"] = host
	}
	return l
}

func gatewayOf(ns, name string, programmed string, ls ...map[string]interface{}) *unstructured.Unstructured {
	list, status := []interface{}{}, []interface{}{}
	for _, l := range ls {
		list = append(list, l)
		status = append(status, map[string]interface{}{"name": l["name"], "conditions": []interface{}{cond("Accepted", "True"), cond("Programmed", "True"), cond("ResolvedRefs", "True"), cond("Conflicted", "False")}})
	}
	return gwObj("Gateway", ns, name, map[string]interface{}{"listeners": list},
		map[string]interface{}{"conditions": []interface{}{cond("Accepted", "True"), cond("Programmed", programmed)}, "listeners": status})
}

func routeOf(ns, name string, hosts []interface{}, backendNS string, accepted string) *unstructured.Unstructured {
	b := map[string]interface{}{"name": "web", "port": int64(80)}
	if backendNS != "" {
		b["namespace"] = backendNS
	}
	return gwObj("HTTPRoute", ns, name, map[string]interface{}{
		"hostnames":  hosts,
		"parentRefs": []interface{}{map[string]interface{}{"name": "gw", "namespace": "edge"}},
		"rules":      []interface{}{map[string]interface{}{"backendRefs": []interface{}{b}}},
	}, map[string]interface{}{"parents": []interface{}{map[string]interface{}{
		"parentRef":  map[string]interface{}{"name": "gw", "namespace": "edge"},
		"conditions": []interface{}{cond("Accepted", accepted), cond("ResolvedRefs", "True")},
	}}})
}

func TestPathRouteThroughGateway(t *testing.T) {
	r, _ := pathReaderOf(nil, gatewayOf("edge", "gw", "True", listener("http", "HTTP", "*.example.com", "All")),
		routeOf("shop", "r", []interface{}{"a.example.com"}, "", "True"))
	leg := traceOf(t, r, "httproute/shop/r", "").Legs[0]
	if leg.Result != PathReachable || leg.Hops[0].Kind != "Gateway" || leg.Hops[1].Kind != "HTTPRoute" || leg.Hops[2].Kind != "Service" {
		t.Fatalf("%v", kinds(leg.Hops))
	}
}

func TestPathRouteBreaks(t *testing.T) {
	cases := []struct {
		name string
		gw   *unstructured.Unstructured
		rt   *unstructured.Unstructured
		code string
	}{
		{"hostname", gatewayOf("edge", "gw", "True", listener("http", "HTTP", "*.example.com", "All")), routeOf("shop", "r", []interface{}{"a.other.org"}, "", "True"), "hostname_no_match"},
		{"namespace", gatewayOf("edge", "gw", "True", listener("http", "HTTP", "", "Same")), routeOf("shop", "r", nil, "", "True"), "route_not_allowed"},
		{"protocol", gatewayOf("edge", "gw", "True", listener("tcp", "TCP", "", "All")), routeOf("shop", "r", nil, "", "True"), "listener_protocol_mismatch"},
		{"not programmed", gatewayOf("edge", "gw", "False", listener("http", "HTTP", "", "All")), routeOf("shop", "r", nil, "", "True"), "gateway_not_programmed"},
		{"not accepted", gatewayOf("edge", "gw", "True", listener("http", "HTTP", "", "All")), routeOf("shop", "r", nil, "", "False"), "route_not_accepted"},
		{"gateway missing", gatewayOf("edge", "other", "True", listener("http", "HTTP", "", "All")), routeOf("shop", "r", nil, "", "True"), "gateway_not_found"},
		{"no reference grant", gatewayOf("edge", "gw", "True", listener("http", "HTTP", "", "All")), routeOf("shop", "r", nil, "other", "True"), "reference_not_permitted"},
	}
	for _, c := range cases {
		r, _ := pathReaderOf(nil, c.gw, c.rt)
		leg := traceOf(t, r, "httproute/shop/r", "").Legs[0]
		if leg.Result != PathBrokenAt || leg.Hops[leg.FirstIssue].Code != c.code {
			t.Errorf("%s: want %s got %+v", c.name, c.code, kinds(leg.Hops))
		}
	}
}

func TestPathReferenceGrantOpensOtherNamespace(t *testing.T) {
	grant := gwObj("ReferenceGrant", "other", "g", map[string]interface{}{
		"from": []interface{}{map[string]interface{}{"group": gatewayAPIGroup, "kind": "HTTPRoute", "namespace": "shop"}},
		"to":   []interface{}{map[string]interface{}{"group": "", "kind": "Service"}},
	}, nil)
	rt := routeOf("shop", "r", nil, "other", "True")
	// the backend is Service other/web, which the fixture lacks: the grant hop passes and the Service is the break
	r, _ := pathReaderOf(nil, gatewayOf("edge", "gw", "True", listener("http", "HTTP", "", "All")), rt, grant)
	leg := traceOf(t, r, "httproute/shop/r", "").Legs[0]
	if leg.Hops[2].Kind != "ReferenceGrant" || leg.Hops[2].Status != PathOK || leg.Hops[3].Code != "service_not_found" {
		t.Fatalf("%v", kinds(leg.Hops))
	}
}

func TestPathGatewayStartListsAttachedRoutes(t *testing.T) {
	r, _ := pathReaderOf(nil, gatewayOf("edge", "gw", "True", listener("http", "HTTP", "", "All")),
		routeOf("shop", "r", nil, "", "True"))
	res := traceOf(t, r, "gateway/edge/gw", "")
	if len(res.Legs) != 1 || res.Legs[0].Hops[1].Name != "r" {
		t.Fatalf("%+v", res)
	}
	r, _ = pathReaderOf(nil, gatewayOf("edge", "gw", "True", listener("http", "HTTP", "", "All")))
	res = traceOf(t, r, "gateway/edge/gw", "")
	if len(res.Legs) != 0 || len(res.Notes) != 1 || res.Notes[0].Code != "no_routes_attached" {
		t.Fatalf("%+v", res)
	}
}

func TestPathServiceStartPerPort(t *testing.T) {
	r, _ := pathReaderOf(nil)
	res := traceOf(t, r, "service/shop/web", "")
	if len(res.Legs) != 1 || res.Legs[0].Match != "port 80/TCP" || res.Legs[0].Result != PathReachable {
		t.Fatalf("%+v", res.Legs)
	}
	ps, _ := ParsePathStart("service/shop/web")
	if _, err := r.trace(context.Background(), ps, "9999"); err == nil {
		t.Fatal("a port the Service lacks is a bad request")
	}
}

func TestParsePathStartAndHostOverlap(t *testing.T) {
	for _, s := range []string{"", "ingress/x", "node/a/b", "ingress//b"} {
		if _, err := ParsePathStart(s); err == nil {
			t.Errorf("%q should fail", s)
		}
	}
	for _, c := range []struct {
		a, b string
		want bool
	}{{"a.com", "a.com", true}, {"*.a.com", "x.a.com", true}, {"x.a.com", "*.a.com", true}, {"*.a.com", "a.com", false}, {"*.a.com", "*.b.a.com", true}, {"*.a.com", "*.b.com", false}} {
		if hostsOverlap(c.a, c.b) != c.want {
			t.Errorf("%s %s", c.a, c.b)
		}
	}
}

// Without a sender every ready pod's isolation counts, not the first one's, and pods of the same labels are one judgement.
func TestPathNetworkPolicyLooksAtEveryBackendPod(t *testing.T) {
	ready := true
	port := "http"
	slice := &discoveryv1.EndpointSlice{ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: "web-two", Labels: map[string]string{discoveryv1.LabelServiceName: "web"}},
		Ports: []discoveryv1.EndpointPort{{Name: &port}},
		Endpoints: []discoveryv1.Endpoint{{Addresses: []string{"10.244.0.11"}, Conditions: discoveryv1.EndpointConditions{Ready: &ready},
			TargetRef: &corev1.ObjectReference{Kind: "Pod", Name: "web-2"}}}}
	canary := &networkingv1.NetworkPolicy{ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: "canary"},
		Spec: networkingv1.NetworkPolicySpec{PodSelector: metav1.LabelSelector{MatchLabels: map[string]string{"track": "canary"}}, PolicyTypes: []networkingv1.PolicyType{networkingv1.PolicyTypeIngress}}}
	r, _ := pathReaderOf([]runtime.Object{ingressTo("web"), slice, canary, npPod("shop", "web-2", "10.244.0.11", map[string]string{"app": "web", "track": "canary"})})
	leg := traceOf(t, r, "ingress/shop/site", "").Legs[0]
	last := leg.Hops[len(leg.Hops)-1]
	if last.Status != PathUnknown || last.Code != "netpol_isolated_some" || last.Params["isolated"] != "1" || last.Params["checked"] != "2" {
		t.Fatalf("%+v", last)
	}
}

// A plugin's policy objects are not evaluated: "every sender is allowed" cannot be said beside them.
func TestPathNetworkPolicyWithOtherPolicyKindsIsUnknown(t *testing.T) {
	r, _ := pathReaderOf([]runtime.Object{ingressTo("web")})
	r.np.unevaluated = func(context.Context, string) []NetpolUnevaluated {
		return []NetpolUnevaluated{{Kind: "CiliumNetworkPolicy", Group: "cilium.io", Count: 1}}
	}
	leg := traceOf(t, r, "ingress/shop/site", "").Legs[0]
	if last := leg.Hops[len(leg.Hops)-1]; last.Status != PathUnknown || last.Code != "netpol_other_policies" {
		t.Fatalf("%+v", last)
	}
}

// GRPCRoutes that end in a 404 on a later page are said to be unread, and the HTTPRoute paths stay.
func TestPathGatewayStartKeepsHTTPRoutesWhenGRPCRoutesEndOnALaterPage(t *testing.T) {
	r, _ := pathReaderOf(nil, gatewayOf("edge", "gw", "True", listener("http", "HTTP", "", "All")),
		routeOf("shop", "r", nil, "", "True"))
	pages := 0
	r.dyn.(*fakedynamic.FakeDynamicClient).PrependReactor("list", "grpcroutes", func(k8stesting.Action) (bool, runtime.Object, error) {
		if pages++; pages > 1 {
			return true, nil, apierrors.NewNotFound(schema.GroupResource{Resource: "grpcroutes"}, "")
		}
		l := &unstructured.UnstructuredList{Object: map[string]interface{}{"apiVersion": "gateway.networking.k8s.io/v1", "kind": "GRPCRouteList"}}
		l.SetContinue("2")
		return true, l, nil
	})
	res := traceOf(t, r, "gateway/edge/gw", "")
	if len(res.Legs) != 1 || res.Legs[0].Hops[1].Name != "r" {
		t.Fatalf("%+v", res.Legs)
	}
	if len(res.Notes) != 1 || res.Notes[0].Code != "routes_list_unfinished" || res.Notes[0].Params["kind"] != "GRPCRoute" {
		t.Fatalf("%+v", res.Notes)
	}
}
