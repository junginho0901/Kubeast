package k8s

import (
	"context"
	"fmt"
	"sync/atomic"
	"testing"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/intstr"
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
