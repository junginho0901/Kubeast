package k8s

import (
	"context"
	"fmt"
	"strings"
	"sync/atomic"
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
	k8stesting "k8s.io/client-go/testing"

	npeval "github.com/junginho0901/kubeast/services/pkg/netpol"
)

// A Service whose named targetPort no pod declares, asked with a sender, gives a verdict with no ingress side: the
// trace answers unknown and does not panic.
func TestPathNamedTargetPortMissingWithSenderIsUnknown(t *testing.T) {
	named := &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: "named"},
		Spec: corev1.ServiceSpec{Selector: map[string]string{"app": "web"},
			Ports: []corev1.ServicePort{{Name: "http", Port: 80, TargetPort: intstr.FromString("http")}}},
	}
	r, _ := pathReaderOf([]runtime.Object{named, epSlice("shop", "named", "http", "web-1", true)})
	r.from = &NetpolRef{Kind: "pod", Namespace: "edge", Name: "envoy-1"}
	leg := traceOf(t, r, "service/shop/named", "").Legs[0]
	last := leg.Hops[len(leg.Hops)-1]
	if last.Kind != "NetworkPolicy" || last.Status != PathUnknown || leg.Result == PathBrokenAt {
		t.Fatalf("%+v", leg)
	}
}

// A Service step outside the grant reads nothing in that namespace, the plugin policy lists included.
func TestPathOutsideGrantReadsNothingInThatNamespace(t *testing.T) {
	gw := gatewayOf("edge", "gw", "True", listener("http", "HTTP", "", "All"))
	rt := routeOf("shop", "r", nil, "other", "True")
	r, cs := pathReaderOf(nil, gw, rt)
	r.allowed = func(ns string) bool { return ns != "other" }
	var listed []string
	r.np.unevaluated = func(_ context.Context, ns string) []NetpolUnevaluated { listed = append(listed, ns); return nil }
	touched := 0
	cs.PrependReactor("*", "*", func(a k8stesting.Action) (bool, runtime.Object, error) {
		if a.GetNamespace() == "other" {
			touched++
		}
		return false, nil, nil
	})
	res := traceOf(t, r, "httproute/shop/r", "")
	if res.Legs[0].Hops[len(res.Legs[0].Hops)-1].Status != PathNotVisible {
		t.Fatalf("%v", kinds(res.Legs[0].Hops))
	}
	for _, ns := range listed {
		if ns == "other" {
			t.Fatalf("listed policies of a namespace outside the grant: %v", listed)
		}
	}
	if touched != 0 {
		t.Fatalf("%d reads in the namespace outside the grant", touched)
	}
	r2, _ := pathReaderOf([]runtime.Object{ingressTo("web")})
	var listed2 []string
	r2.np.unevaluated = func(_ context.Context, ns string) []NetpolUnevaluated { listed2 = append(listed2, ns); return nil }
	traceOf(t, r2, "ingress/shop/site", "")
	if len(listed2) != 1 || listed2[0] != "shop" {
		t.Fatalf("a visible Service namespace is listed once: %v", listed2)
	}
}

// ResolvedRefs false on one backend stops that backend only.
func TestPathUnresolvedRefsStopOnlyTheBadBackend(t *testing.T) {
	gw := gatewayOf("edge", "gw", "True", listener("http", "HTTP", "", "All"))
	rt := gwObj("HTTPRoute", "shop", "r", map[string]interface{}{
		"parentRefs": []interface{}{map[string]interface{}{"name": "gw", "namespace": "edge"}},
		"rules": []interface{}{map[string]interface{}{"backendRefs": []interface{}{
			map[string]interface{}{"name": "web", "port": int64(80)},
			map[string]interface{}{"name": "ghost", "port": int64(80)},
		}}},
	}, map[string]interface{}{"parents": []interface{}{map[string]interface{}{
		"parentRef":  map[string]interface{}{"name": "gw", "namespace": "edge"},
		"conditions": []interface{}{cond("Accepted", "True"), cond("ResolvedRefs", "False")},
	}}})
	r, _ := pathReaderOf(nil, gw, rt)
	res := traceOf(t, r, "httproute/shop/r", "")
	if len(res.Legs) != 2 || res.Legs[0].Result != PathReachable || res.Legs[1].Result != PathBrokenAt {
		t.Fatalf("%+v", res.Legs)
	}
	if res.Legs[1].Hops[res.Legs[1].FirstIssue].Code != "service_not_found" {
		t.Fatalf("%v", kinds(res.Legs[1].Hops))
	}
	if len(res.Notes) != 1 || res.Notes[0].Code != "route_refs_unresolved" {
		t.Fatalf("%+v", res.Notes)
	}
}

// A selector on namespace labels the caller cannot read is unknown, not a broken path.
func TestPathUnreadableNamespaceLabelsAreUnknown(t *testing.T) {
	l := listener("http", "HTTP", "", "Selector")
	l["allowedRoutes"].(map[string]interface{})["namespaces"].(map[string]interface{})["selector"] = map[string]interface{}{
		"matchLabels": map[string]interface{}{"team": "shop"},
	}
	r, cs := pathReaderOf(nil, gatewayOf("edge", "gw", "True", l), routeOf("shop", "r", nil, "", "True"))
	cs.PrependReactor("get", "namespaces", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewForbidden(schema.GroupResource{Resource: "namespaces"}, "shop", nil)
	})
	leg := traceOf(t, r, "httproute/shop/r", "").Legs[0]
	h := leg.Hops[0]
	if leg.Result != PathUnsure || h.Status != PathUnknown || h.Code != "listener_namespace_unreadable" {
		t.Fatalf("%+v", leg)
	}
}

func TestMixedVerdictIsBlockedOnlyWhenSomePortIsDenied(t *testing.T) {
	check := func(res string) NetpolCheck { return NetpolCheck{Verdict: npeval.Verdict{Result: res}} }
	if s, c := mixedVerdict([]NetpolCheck{check(npeval.Allowed), check(npeval.Unknown)}); s != PathUnknown || c != "netpol_unknown" {
		t.Fatalf("%s %s", s, c)
	}
	if s, c := mixedVerdict([]NetpolCheck{check(npeval.Allowed), check(npeval.Denied)}); s != PathBlocked || c != "netpol_denied_some" {
		t.Fatalf("%s %s", s, c)
	}
}

// Many legs of one Ingress stop at the cap, and a Service port reached by all of them is read once.
func TestPathStopsReadingAtTheLegCapAndReadsAPortOnce(t *testing.T) {
	pt := networkingv1.PathTypePrefix
	ing := ingressTo("web")
	var paths []networkingv1.HTTPIngressPath
	for i := 0; i < 120; i++ {
		paths = append(paths, networkingv1.HTTPIngressPath{Path: fmt.Sprintf("/p%d", i), PathType: &pt,
			Backend: networkingv1.IngressBackend{Service: &networkingv1.IngressServiceBackend{Name: "web", Port: networkingv1.ServiceBackendPort{Number: 80}}}})
	}
	ing.Spec.Rules[0].HTTP.Paths = paths
	r, cs := pathReaderOf([]runtime.Object{ing})
	var svcGets atomic.Int32
	cs.PrependReactor("get", "services", func(k8stesting.Action) (bool, runtime.Object, error) {
		svcGets.Add(1)
		return false, nil, nil
	})
	res := traceOf(t, r, "ingress/shop/site", "")
	if !res.Truncated || len(res.Legs) != pathMaxLegs {
		t.Fatalf("truncated=%v legs=%d", res.Truncated, len(res.Legs))
	}
	if n := svcGets.Load(); n != 1 {
		t.Fatalf("the Service was read %d times", n)
	}
}

// A listener the controller reports as not programmed, or conflicted, ends the leg there; one it has not reported on is unknown.
func TestPathListenerStatusDecidesTheLeg(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(gw map[string]interface{})
		status string
		code   string
	}{
		{"programmed false", func(gw map[string]interface{}) {
			gw["status"].(map[string]interface{})["listeners"].([]interface{})[0].(map[string]interface{})["conditions"] = []interface{}{cond("Programmed", "False")}
		}, PathBroken, "listener_not_programmed"},
		{"conflicted", func(gw map[string]interface{}) {
			gw["status"].(map[string]interface{})["listeners"].([]interface{})[0].(map[string]interface{})["conditions"] = []interface{}{cond("Conflicted", "True")}
		}, PathBroken, "listener_conflicted"},
		{"no status", func(gw map[string]interface{}) { delete(gw["status"].(map[string]interface{}), "listeners") }, PathUnknown, "listener_status_missing"},
	}
	for _, c := range cases {
		gw := gatewayOf("edge", "gw", "True", listener("http", "HTTP", "", "All"))
		c.mutate(gw.Object)
		r, _ := pathReaderOf(nil, gw, routeOf("shop", "r", nil, "", "True"))
		h := traceOf(t, r, "httproute/shop/r", "").Legs[0].Hops[0]
		if h.Status != c.status || h.Code != c.code {
			t.Errorf("%s: %+v", c.name, h)
		}
	}
}

func svcWith(ns, name string, typ corev1.ServiceType, ports ...corev1.ServicePort) *corev1.Service {
	s := &corev1.Service{ObjectMeta: metav1.ObjectMeta{Namespace: ns, Name: name}, Spec: corev1.ServiceSpec{Type: typ, Ports: ports}}
	if typ != corev1.ServiceTypeExternalName {
		s.Spec.Selector = map[string]string{"app": name}
	} else {
		s.Spec.ExternalName = "db.example.com"
	}
	return s
}

// Ready addresses in a slice with no ports do not show which port they serve: the endpoint hop is unknown, not ok.
func TestPathSliceWithoutPortsIsUnknown(t *testing.T) {
	svc := svcWith("shop", "named", "", corev1.ServicePort{Name: "http", Port: 80, TargetPort: intstr.FromInt(8080)})
	sl := epSlice("shop", "named", "http", "web-1", true)
	sl.Ports = nil
	r, _ := pathReaderOf([]runtime.Object{svc, sl})
	leg := traceOf(t, r, "service/shop/named", "").Legs[0]
	if leg.Result != PathUnsure || leg.Hops[1].Kind != "EndpointSlice" || leg.Hops[1].Code != "endpoint_ports_unlisted" {
		t.Fatalf("%v %s", kinds(leg.Hops), leg.Result)
	}
}

// A number shared by a TCP and a UDP Service port: a route or Ingress backend takes TCP, a Service start takes each.
func TestPathSameNumberTCPAndUDP(t *testing.T) {
	svc := svcWith("shop", "dns", "",
		corev1.ServicePort{Name: "dns-tcp", Port: 53, Protocol: corev1.ProtocolTCP, TargetPort: intstr.FromInt(5300)},
		corev1.ServicePort{Name: "dns-udp", Port: 53, Protocol: corev1.ProtocolUDP, TargetPort: intstr.FromInt(5353)})
	udp := epSlice("shop", "dns", "dns-udp", "web-1", true)
	udp.Name = "dns-udp"
	r, _ := pathReaderOf([]runtime.Object{svc, epSlice("shop", "dns", "dns-tcp", "web-1", true), udp})
	hops, _ := r.serviceHops(context.Background(), "shop", "dns", "", 53, "")
	if hops[0].Params["target_port"] != "5300" {
		t.Fatalf("number alone must take TCP: %v", hops[0].Params)
	}
	hops, _ = r.serviceHops(context.Background(), "shop", "dns", "", 53, corev1.ProtocolUDP)
	if hops[0].Params["target_port"] != "5353" {
		t.Fatalf("UDP asked: %v", hops[0].Params)
	}
	res := traceOf(t, r, "service/shop/dns", "")
	if len(res.Legs) != 2 || res.Legs[1].Hops[0].Params["target_port"] != "5353" {
		t.Fatalf("%+v", res.Legs)
	}
}

// UDP listed before TCP must not win for a backend that names only the number.
func TestPathNumberOnlyPrefersTCPWhateverTheOrder(t *testing.T) {
	svc := svcWith("shop", "h3", "",
		corev1.ServicePort{Name: "quic", Port: 443, Protocol: corev1.ProtocolUDP, TargetPort: intstr.FromInt(1)},
		corev1.ServicePort{Name: "https", Port: 443, TargetPort: intstr.FromInt(2)})
	r, _ := pathReaderOf([]runtime.Object{svc})
	hops, _ := r.serviceHops(context.Background(), "shop", "h3", "", 443, "")
	if hops[0].Params["target_port"] != "2" {
		t.Fatalf("%v", hops[0].Params)
	}
}

// An ExternalName Service is not confirmed reachable, and a start on it needs no port.
func TestPathExternalNameIsUnknown(t *testing.T) {
	r, _ := pathReaderOf([]runtime.Object{svcWith("shop", "db", corev1.ServiceTypeExternalName)})
	res := traceOf(t, r, "service/shop/db", "")
	if len(res.Legs) != 1 || res.Legs[0].Result != PathUnsure || res.Legs[0].Hops[0].Code != "external_name" {
		t.Fatalf("%+v", res.Legs)
	}
}

// Slices per address family list one pod twice; it counts once.
func TestPathDualStackCountsPodsOnce(t *testing.T) {
	a := epSlice("shop", "ds", "http", "web-1", true)
	b := epSlice("shop", "ds", "http", "web-1", true)
	b.Name, b.AddressType = "ds-v6", discoveryv1.AddressTypeIPv6
	b.Endpoints[0].Addresses = []string{"fd00::1"}
	r, _ := pathReaderOf([]runtime.Object{svcObj("shop", "ds", "web"), a, b})
	hops, _ := r.serviceHops(context.Background(), "shop", "ds", "", 80, "")
	ep := hops[1]
	if ep.Params["ready"] != "1" || len(ep.Pods) != 1 {
		t.Fatalf("%+v", ep)
	}
}

// A Service with hundreds of ports stops being read once the answer holds more legs than it shows.
func TestPathServiceWithManyPortsStopsReading(t *testing.T) {
	var ports []corev1.ServicePort
	for i := 0; i < 300; i++ {
		ports = append(ports, corev1.ServicePort{Name: fmt.Sprintf("p%d", i), Port: int32(1000 + i), TargetPort: intstr.FromInt(80)})
	}
	r, cs := pathReaderOf([]runtime.Object{svcWith("shop", "wide", "", ports...)})
	res := traceOf(t, r, "service/shop/wide", "")
	gets := 0
	for _, a := range cs.Actions() {
		if a.Matches("get", "services") {
			gets++
		}
	}
	if !res.Truncated || len(res.Legs) != pathMaxLegs || gets > pathMaxLegs+3 {
		t.Fatalf("truncated=%v legs=%d service reads=%d", res.Truncated, len(res.Legs), gets)
	}
}

// A failed policy call reaches the answer without the address it failed at.
func TestPathPolicyCheckErrorHidesAddress(t *testing.T) {
	r, cs := pathReaderOf(nil)
	r.from = &NetpolRef{Kind: "pod", Namespace: "edge", Name: "envoy-1"}
	cs.PrependReactor("list", "networkpolicies", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, fmt.Errorf(`Get "https://10.1.2.3:443/apis/networking.k8s.io/v1/networkpolicies": dial tcp 10.1.2.3:443: i/o timeout`)
	})
	leg := traceOf(t, r, "service/shop/web", "").Legs[0]
	last := leg.Hops[len(leg.Hops)-1]
	if last.Code != "check_failed" || last.Params["error"] == "" || strings.Contains(last.Params["error"], "10.1.2.3") {
		t.Fatalf("%+v", last)
	}
}

// A listener that takes the route by its spec but is not served does not hide a served one that also takes it.
func TestPathGatewayFallsThroughToServedListener(t *testing.T) {
	gw := gatewayOf("edge", "gw", "True", listener("https", "HTTPS", "", "All"), listener("http", "HTTP", "", "All"))
	st := gw.Object["status"].(map[string]interface{})["listeners"].([]interface{})
	st[0].(map[string]interface{})["conditions"] = []interface{}{cond("Accepted", "True"), cond("Programmed", "True"), cond("ResolvedRefs", "False"), cond("Conflicted", "False")}
	r, _ := pathReaderOf(nil, gw, routeOf("shop", "r", nil, "", "True"))
	leg := traceOf(t, r, "httproute/shop/r", "").Legs[0]
	if leg.Hops[0].Status != PathOK || leg.Hops[0].Params["listener"] != "http" {
		t.Fatalf("%+v", leg.Hops[0])
	}
	// and when every listener is unserved the break is named
	gw2 := gatewayOf("edge", "gw", "True", listener("https", "HTTPS", "", "All"))
	gw2.Object["status"].(map[string]interface{})["listeners"].([]interface{})[0].(map[string]interface{})["conditions"] = []interface{}{cond("Accepted", "True"), cond("Programmed", "True"), cond("ResolvedRefs", "False"), cond("Conflicted", "False")}
	r2, _ := pathReaderOf(nil, gw2, routeOf("shop", "r", nil, "", "True"))
	leg2 := traceOf(t, r2, "httproute/shop/r", "").Legs[0]
	if leg2.Hops[0].Status != PathBroken || leg2.Hops[0].Code != "listener_not_resolvedrefs" {
		t.Fatalf("%+v", leg2.Hops[0])
	}
}

// The ReferenceGrant read that fails says why, so the screen sentence has its value.
func TestPathReferenceGrantReadErrorCarriesReason(t *testing.T) {
	r, _ := pathReaderOf(nil, gatewayOf("edge", "gw", "True", listener("http", "HTTP", "", "All")), routeOf("shop", "r", nil, "other", "True"))
	r.dyn.(*fakedynamic.FakeDynamicClient).PrependReactor("list", "referencegrants", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, fmt.Errorf("boom")
	})
	hop := traceOf(t, r, "httproute/shop/r", "").Legs[0].Hops[2]
	if hop.Kind != "ReferenceGrant" || hop.Code != "check_failed" || hop.Params["error"] != "boom" {
		t.Fatalf("%+v", hop)
	}
}

// A backend on the load balancer controller's use-annotation port is an action, not a Service: no service_not_found.
func TestPathUseAnnotationBackendIsAnAction(t *testing.T) {
	ing := ingressTo("ssl-redirect")
	ing.Spec.Rules[0].HTTP.Paths[0].Backend.Service.Port = networkingv1.ServiceBackendPort{Name: "use-annotation"}
	r, _ := pathReaderOf([]runtime.Object{ing})
	leg := traceOf(t, r, "ingress/shop/site", "").Legs[0]
	last := leg.Hops[len(leg.Hops)-1]
	if last.Code != "backend_action" || last.Status != PathUnknown || leg.Result != PathUnsure {
		t.Fatalf("%v", kinds(leg.Hops))
	}
}

// A named targetPort no pod declares: ready addresses exist, none for this port (an empty slice, or a slice of another
// port), and kube-proxy rejects it. A numeric targetPort or a headless Service stays unknown.
func TestPathNamedTargetPortNoPodDeclaresIsBroken(t *testing.T) {
	named := svcWith("shop", "named", "", corev1.ServicePort{Name: "http", Port: 80, TargetPort: intstr.FromString("web")}, corev1.ServicePort{Name: "metrics", Port: 9090, TargetPort: intstr.FromInt(9090)})
	empty := epSlice("shop", "named", "http", "web-1", true)
	empty.Ports = nil
	other := epSlice("shop", "named", "metrics", "web-2", true)
	other.Name = "named-metrics"
	for name, objs := range map[string][]runtime.Object{"empty ports": {named, empty}, "another port's slice": {named, other}} {
		r, _ := pathReaderOf(objs)
		leg := traceOf(t, r, "service/shop/named", "http").Legs[0]
		ep := leg.Hops[1]
		if leg.Result != PathBrokenAt || ep.Code != "target_port_not_on_pod" || ep.Params["target_port"] != "web" {
			t.Fatalf("%s: %v %+v", name, kinds(leg.Hops), ep.Params)
		}
	}
	headless := svcWith("shop", "named", "", corev1.ServicePort{Name: "http", Port: 80, TargetPort: intstr.FromString("web")})
	headless.Spec.ClusterIP = corev1.ClusterIPNone
	r, _ := pathReaderOf([]runtime.Object{headless, empty})
	if ep := traceOf(t, r, "service/shop/named", "").Legs[0].Hops[1]; ep.Status != PathUnknown {
		t.Fatalf("headless: %+v", ep)
	}
}

// Not-ready addresses of a slice with no ports are counted in what the hop says.
func TestPathEmptyPortsSliceCountsNotReady(t *testing.T) {
	sl := epSlice("shop", "named", "http", "web-1", false)
	sl.Ports = nil
	r, _ := pathReaderOf([]runtime.Object{svcWith("shop", "named", "", corev1.ServicePort{Name: "http", Port: 80, TargetPort: intstr.FromInt(8080)}), sl})
	ep := traceOf(t, r, "service/shop/named", "").Legs[0].Hops[1]
	if ep.Code != "no_ready_endpoints" || ep.Params["not_ready"] != "1" {
		t.Fatalf("%+v", ep)
	}
}

// A UDP-only port used by an Ingress or route backend has no TCP port to carry it.
func TestPathUDPOnlyPortAsBackendIsBroken(t *testing.T) {
	r, _ := pathReaderOf([]runtime.Object{svcWith("shop", "dns", "", corev1.ServicePort{Name: "dns", Port: 53, Protocol: corev1.ProtocolUDP, TargetPort: intstr.FromInt(53)}), ingressTo("dns")})
	ing := ingressTo("dns")
	ing.Name = "dns"
	ing.Spec.Rules[0].HTTP.Paths[0].Backend.Service.Port = networkingv1.ServiceBackendPort{Number: 53}
	r, _ = pathReaderOf([]runtime.Object{svcWith("shop", "dns", "", corev1.ServicePort{Name: "dns", Port: 53, Protocol: corev1.ProtocolUDP, TargetPort: intstr.FromInt(53)}), ing})
	leg := traceOf(t, r, "ingress/shop/dns", "").Legs[0]
	if leg.Result != PathBrokenAt || leg.Hops[1].Code != "backend_port_not_tcp" {
		t.Fatalf("%v", kinds(leg.Hops))
	}
}

// A skipped listener is named when another serves the route; one the controller has not reported on makes the hop unknown.
func TestPathSkippedListenersAreNamedAndMissingStatusIsUnknown(t *testing.T) {
	gw := gatewayOf("edge", "gw", "True", listener("https", "HTTPS", "", "All"), listener("http", "HTTP", "", "All"))
	gw.Object["status"].(map[string]interface{})["listeners"].([]interface{})[0].(map[string]interface{})["conditions"] = []interface{}{cond("Accepted", "True"), cond("Programmed", "True"), cond("ResolvedRefs", "False"), cond("Conflicted", "False")}
	r, _ := pathReaderOf(nil, gw, routeOf("shop", "r", nil, "", "True"))
	res := traceOf(t, r, "httproute/shop/r", "")
	found := false
	for _, n := range res.Notes {
		found = found || (n.Code == "listener_skipped" && n.Params["listener"] == "https" && n.Params["gateway"] == "edge/gw" && n.Params["reason"] == "R")
	}
	if !found {
		t.Fatalf("%+v", res.Notes)
	}
	gw2 := gatewayOf("edge", "gw", "True", listener("https", "HTTPS", "", "All"), listener("http", "HTTP", "", "All"))
	st := gw2.Object["status"].(map[string]interface{})
	st["listeners"] = st["listeners"].([]interface{})[1:] // https has no status entry
	gw2.Object["status"].(map[string]interface{})["listeners"].([]interface{})[0].(map[string]interface{})["conditions"] = []interface{}{cond("Accepted", "True"), cond("Programmed", "True"), cond("ResolvedRefs", "False"), cond("Conflicted", "False")}
	r2, _ := pathReaderOf(nil, gw2, routeOf("shop", "r", nil, "", "True"))
	hop := traceOf(t, r2, "httproute/shop/r", "").Legs[0].Hops[0]
	if hop.Status != PathUnknown || hop.Code != "listener_status_missing" {
		t.Fatalf("%+v", hop)
	}
}

// Without a sender the failed policy read says why too (N2).
func TestPathPolicyReadErrorWithoutSenderCarriesReason(t *testing.T) {
	r, cs := pathReaderOf(nil)
	cs.PrependReactor("list", "networkpolicies", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, fmt.Errorf("boom")
	})
	last := traceOf(t, r, "service/shop/web", "").Legs[0].Hops
	h := last[len(last)-1]
	if h.Code != "check_failed" || !strings.Contains(h.Params["error"], "boom") {
		t.Fatalf("%+v", h)
	}
}

// Routes of a Gateway are kept page by page: of 5 pages of routes only those attached are held.
func TestPathRouteListKeepsOnlyAttachedPerPage(t *testing.T) {
	gw := gatewayOf("edge", "gw", "True", listener("http", "HTTP", "", "All"))
	r, _ := pathReaderOf(nil, gw)
	page := 0
	r.dyn.(*fakedynamic.FakeDynamicClient).PrependReactor("list", "httproutes", func(k8stesting.Action) (bool, runtime.Object, error) {
		page++
		l := &unstructured.UnstructuredList{}
		l.SetKind("HTTPRouteList")
		l.SetAPIVersion("gateway.networking.k8s.io/v1")
		l.Items = append(l.Items, *routeOf("shop", fmt.Sprintf("mine-%d", page), nil, "", "True"), *gwObj("HTTPRoute", "shop", fmt.Sprintf("other-%d", page),
			map[string]interface{}{"parentRefs": []interface{}{map[string]interface{}{"name": "else", "namespace": "edge"}}}, nil))
		if page < 5 {
			l.SetContinue(fmt.Sprintf("t%d", page))
		}
		return true, l, nil
	})
	items, capped, err := r.listRoutes(context.Background(), "HTTPRoute", func(rt *unstructured.Unstructured) bool {
		return refersToGateway(rt, &routeParent{namespace: "edge", name: "gw"})
	})
	if err != nil || capped || len(items) != 5 || page != 5 {
		t.Fatalf("items=%d capped=%v pages=%d err=%v", len(items), capped, page, err)
	}
}

func unserve(gw *unstructured.Unstructured, idx int) {
	gw.Object["status"].(map[string]interface{})["listeners"].([]interface{})[idx].(map[string]interface{})["conditions"] =
		[]interface{}{cond("Accepted", "True"), cond("Programmed", "True"), cond("ResolvedRefs", "False"), cond("Conflicted", "False")}
}

func skippedListeners(res *NetworkPathResult) []string {
	var out []string
	for _, n := range res.Notes {
		if n.Code == "listener_skipped" {
			out = append(out, n.Params["listener"]+":"+n.Params["reason"])
		}
	}
	return out
}

// The skipped listeners are named whatever the order of the listeners, with the controller's reason.
func TestPathSkippedListenerNoteDoesNotDependOnOrder(t *testing.T) {
	for name, order := range map[string][]string{"served first": {"http", "https"}, "served last": {"https", "http"}} {
		var ls []map[string]interface{}
		for _, n := range order {
			proto := "HTTP"
			if n == "https" {
				proto = "HTTPS"
			}
			ls = append(ls, listener(n, proto, "", "All"))
		}
		gw := gatewayOf("edge", "gw", "True", ls...)
		for i, n := range order {
			if n == "https" {
				unserve(gw, i)
			}
		}
		r, _ := pathReaderOf(nil, gw, routeOf("shop", "r", nil, "", "True"))
		res := traceOf(t, r, "httproute/shop/r", "")
		got := skippedListeners(res)
		if len(got) != 1 || got[0] != "https:R" || res.Legs[0].Hops[0].Status != PathOK || res.Legs[0].Hops[0].Params["listener"] != "http" {
			t.Fatalf("%s: notes=%v hop=%+v", name, got, res.Legs[0].Hops[0])
		}
	}
}

// A listener that is broken and one with no status at all: the hop is unknown, whatever the order (the first one found
// must not decide it).
func TestPathBrokenThenUnreportedListenerIsUnknown(t *testing.T) {
	gw := gatewayOf("edge", "gw", "True", listener("https", "HTTPS", "", "All"), listener("http", "HTTP", "", "All"))
	unserve(gw, 0)
	st := gw.Object["status"].(map[string]interface{})
	st["listeners"] = st["listeners"].([]interface{})[:1] // http has no status entry
	r, _ := pathReaderOf(nil, gw, routeOf("shop", "r", nil, "", "True"))
	hop := traceOf(t, r, "httproute/shop/r", "").Legs[0].Hops[0]
	if hop.Status != PathUnknown || hop.Code != "listener_status_missing" || hop.Params["listener"] != "http" {
		t.Fatalf("%+v", hop)
	}
}

// A route the Gateway did not accept is broken at the route; no "another listener takes it" note goes with it.
func TestPathNoSkippedNoteWhenTheRouteIsNotAccepted(t *testing.T) {
	gw := gatewayOf("edge", "gw", "True", listener("https", "HTTPS", "", "All"), listener("http", "HTTP", "", "All"))
	unserve(gw, 0)
	r, _ := pathReaderOf(nil, gw, routeOf("shop", "r", nil, "", "False"))
	res := traceOf(t, r, "httproute/shop/r", "")
	if got := skippedListeners(res); len(got) != 0 || res.Legs[0].Hops[0].Code != "route_not_accepted" {
		t.Fatalf("%v %+v", got, res.Legs[0].Hops[0])
	}
}

// Rollout: the old pod is ready and does not declare the port, the new pod declares it and is not ready yet. No ready pod
// serves it. A Service with no selector keeps the earlier verdict; with a name used for TCP and UDP, only the protocol
// that is declared counts.
func TestPathNamedTargetPortRolloutNoSelectorAndProtocol(t *testing.T) {
	svc := svcWith("shop", "named", "", corev1.ServicePort{Name: "http", Port: 80, TargetPort: intstr.FromString("web")})
	oldPod := epSlice("shop", "named", "http", "old-1", true)
	oldPod.Ports = []discoveryv1.EndpointPort{}
	newPod := epSlice("shop", "named", "http", "new-1", false)
	newPod.Name = "named-new"
	r, _ := pathReaderOf([]runtime.Object{svc, oldPod, newPod})
	ep := traceOf(t, r, "service/shop/named", "").Legs[0].Hops[1]
	if ep.Code != "target_port_not_on_pod" || ep.Params["protocol"] != "TCP" || ep.Params["not_ready"] != "1" {
		t.Fatalf("rollout: %+v", ep)
	}
	bare := svc.DeepCopy()
	bare.Spec.Selector = nil
	r, _ = pathReaderOf([]runtime.Object{bare, oldPod.DeepCopy(), newPod.DeepCopy()})
	if ep := traceOf(t, r, "service/shop/named", "").Legs[0].Hops[1]; ep.Code == "target_port_not_on_pod" {
		t.Fatalf("no selector: %+v", ep)
	}
	both := svcWith("shop", "both", "", corev1.ServicePort{Name: "https", Port: 443, Protocol: corev1.ProtocolTCP, TargetPort: intstr.FromString("https")},
		corev1.ServicePort{Name: "https", Port: 443, Protocol: corev1.ProtocolUDP, TargetPort: intstr.FromString("https")})
	tcp, udp := corev1.ProtocolTCP, corev1.ProtocolUDP
	sl := epSlice("shop", "both", "https", "web-1", true)
	sl.Ports[0].Protocol = &tcp
	r, _ = pathReaderOf([]runtime.Object{both, sl})
	hops, _ := r.serviceHops(context.Background(), "shop", "both", "", 443, udp)
	if hops[1].Code != "target_port_not_on_pod" || hops[1].Params["protocol"] != "UDP" {
		t.Fatalf("udp: %+v", hops[1])
	}
	if hops, _ = r.serviceHops(context.Background(), "shop", "both", "", 443, tcp); hops[1].Code != "" || hops[1].Status != PathOK {
		t.Fatalf("tcp: %+v", hops[1])
	}
}

// A headless Service with two ports whose ready addresses are listed for the other port only: unknown, not broken.
func TestPathHeadlessWithAddressesForAnotherPortIsUnknown(t *testing.T) {
	svc := svcWith("shop", "hl", "", corev1.ServicePort{Name: "http", Port: 80, TargetPort: intstr.FromString("web")}, corev1.ServicePort{Name: "metrics", Port: 9090, TargetPort: intstr.FromInt(9090)})
	svc.Spec.ClusterIP = corev1.ClusterIPNone
	other := epSlice("shop", "hl", "metrics", "web-1", true)
	r, _ := pathReaderOf([]runtime.Object{svc, other})
	if ep := traceOf(t, r, "service/shop/hl", "http").Legs[0].Hops[1]; ep.Status != PathUnknown || ep.Code != "endpoint_ports_unlisted" {
		t.Fatalf("%+v", ep)
	}
}

// listRoutes keeps its place among bigReadSlots from the second page on and gives it back at the end.
func TestPathRouteListTakesAPlaceFromTheSecondPage(t *testing.T) {
	r, _ := pathReaderOf(nil)
	base := bigReadSlots.InUse()
	var inUse []int
	page := 0
	r.dyn.(*fakedynamic.FakeDynamicClient).PrependReactor("list", "httproutes", func(k8stesting.Action) (bool, runtime.Object, error) {
		page++
		inUse = append(inUse, bigReadSlots.InUse()-base)
		l := &unstructured.UnstructuredList{}
		l.SetKind("HTTPRouteList")
		l.SetAPIVersion("gateway.networking.k8s.io/v1")
		if page < 3 {
			l.SetContinue("more")
		}
		return true, l, nil
	})
	if _, _, err := r.listRoutes(context.Background(), "HTTPRoute", func(*unstructured.Unstructured) bool { return true }); err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(inUse) != "[0 1 1]" || bigReadSlots.InUse() != base {
		t.Fatalf("places per page %v, in use after %d (base %d)", inUse, bigReadSlots.InUse(), base)
	}
}

// A Service with a cluster IP and no selector, a hand-made slice that names another port: its slices name its ports, so
// this one has no endpoint and is broken (not unknown).
func TestPathSelectorlessServiceWithSliceOfAnotherPortNameIsBroken(t *testing.T) {
	svc := svcWith("shop", "manual", "", corev1.ServicePort{Name: "web", Port: 80, TargetPort: intstr.FromInt(8080)})
	svc.Spec.Selector = nil
	r, _ := pathReaderOf([]runtime.Object{svc, epSlice("shop", "manual", "http", "web-1", true)})
	leg := traceOf(t, r, "service/shop/manual", "").Legs[0]
	if leg.Result != PathBrokenAt || leg.Hops[1].Code != "no_ready_endpoints" {
		t.Fatalf("%v", kinds(leg.Hops))
	}
}

// Not-ready pods whose slice lists another port are counted, not shown as "0 not ready".
func TestPathNotReadyPodsInASliceOfAnotherPortAreCounted(t *testing.T) {
	svc := svcWith("shop", "nr", "", corev1.ServicePort{Name: "http", Port: 80, TargetPort: intstr.FromInt(8080)})
	r, _ := pathReaderOf([]runtime.Object{svc, epSlice("shop", "nr", "metrics", "web-1", false)})
	if ep := traceOf(t, r, "service/shop/nr", "").Legs[0].Hops[1]; ep.Params["not_ready"] != "1" {
		t.Fatalf("%+v", ep)
	}
}

// A skipped listener the controller has not reported on gets its own note code, not an English phrase in the reason.
func TestPathSkippedUnreportedListenerHasItsOwnNote(t *testing.T) {
	gw := gatewayOf("edge", "gw", "True", listener("http", "HTTP", "", "All"), listener("https", "HTTPS", "", "All"))
	st := gw.Object["status"].(map[string]interface{})
	st["listeners"] = st["listeners"].([]interface{})[:1] // https has no status entry
	r, _ := pathReaderOf(nil, gw, routeOf("shop", "r", nil, "", "True"))
	res := traceOf(t, r, "httproute/shop/r", "")
	for _, n := range res.Notes {
		if n.Code == "listener_skipped_unreported" && n.Params["listener"] == "https" && n.Params["reason"] == "" {
			return
		}
	}
	t.Fatalf("%+v", res.Notes)
}
