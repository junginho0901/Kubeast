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
	svc := svcWith("shop", "named", "", corev1.ServicePort{Name: "http", Port: 80, TargetPort: intstr.FromString("http")})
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
