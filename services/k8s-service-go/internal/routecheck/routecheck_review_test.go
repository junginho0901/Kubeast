package routecheck

import (
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// a shared Gateway: listeners for other hosts, another port and another protocol, none of which this route can attach to
func sharedGateway() *unstructured.Unstructured {
	listener := func(name string, port int64, proto, host string, attached int64) (m, m) {
		spec := m{"name": name, "port": port, "protocol": proto}
		if host != "" {
			spec["hostname"] = host
		}
		return spec, m{"name": name, "attachedRoutes": attached, "conditions": l{cond("Programmed", "True", "")}}
	}
	aSpec, aStatus := listener("mine", 80, "HTTP", "shop.example", 1)
	bSpec, bStatus := listener("other-host", 80, "HTTP", "blog.example", 0)
	cSpec, cStatus := listener("tls", 443, "TLS", "", 0)
	dSpec, dStatus := listener("other-port", 8080, "HTTP", "", 0)
	return obj("gateway.networking.k8s.io/v1", "Gateway", "web", "edge",
		m{"gatewayClassName": "envoy", "listeners": l{aSpec, bSpec, cSpec, dSpec}},
		m{"conditions": l{cond("Accepted", "True", "r"), cond("Programmed", "True", "r")}, "listeners": l{aStatus, bStatus, cStatus, dStatus}})
}

func inputWith(route *unstructured.Unstructured, gw *unstructured.Unstructured) Input {
	return Input{
		Namespace: "web", Workload: "api", PodLabels: map[string]string{"app": "api"},
		Services: []*unstructured.Unstructured{service("api", m{"app": "api"})},
		Routes:   []*unstructured.Unstructured{route},
		Gateways: map[string]*unstructured.Unstructured{"edge": gw},
	}
}

func TestOnlyTheListenersTheRouteCanAttachToAreJudged(t *testing.T) {
	// no sectionName, host shop.example: the other host, the TLS listener and the other port are not this route's
	res := Check(inputWith(route("r", l{"shop.example"}, l{backend("api")}, "edge", "", true), sharedGateway()), nil)
	for _, f := range res.Findings {
		// the HTTP listener of another port with no hostname can take it (no port is named), so it is judged
		if f.Code == "gateway.listener-no-routes" && (f.Detail == "other-host" || f.Detail == "tls") {
			t.Errorf("a listener the route cannot attach to was judged: %+v", f)
		}
	}
	// a route that names its listener is judged on that one alone, even when others have no routes
	res = Check(inputWith(route("r", l{"shop.example"}, l{backend("api")}, "edge", "other-host", true), sharedGateway()), nil)
	if has(res, "gateway.listener-no-routes", "edge", "mine") || has(res, "gateway.listener-no-routes", "edge", "tls") {
		t.Errorf("another listener judged: %+v", res.Findings)
	}
	// that listener's host does not meet the route's, so it is not one the route can attach to: nothing to say of it
	if has(res, "gateway.listener-no-routes", "edge", "other-host") {
		t.Errorf("a listener of another host judged: %+v", res.Findings)
	}
	// a listener it can attach to with no routes is a problem
	gw := sharedGateway()
	listeners, _ := gw.Object["status"].(m)["listeners"].(l)
	listeners[0].(m)["attachedRoutes"] = int64(0)
	res = Check(inputWith(route("r", l{"shop.example"}, l{backend("api")}, "edge", "", true), gw), nil)
	if !has(res, "gateway.listener-no-routes", "edge", "mine") || has(res, "gateway.listener-no-routes", "edge", "other-host") {
		t.Errorf("findings = %+v", res.Findings)
	}
	// the port a parent reference names narrows it too
	r := route("r", nil, l{backend("api")}, "edge", "", true)
	r.Object["spec"].(m)["parentRefs"] = l{m{"name": "edge", "port": int64(8080)}}
	res = Check(inputWith(r, sharedGateway()), nil)
	if !has(res, "gateway.listener-no-routes", "edge", "other-port") || has(res, "gateway.listener-no-routes", "edge", "mine") {
		t.Errorf("port: %+v", res.Findings)
	}
}

func TestWildcardHostnamesMeet(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want bool
	}{{"*.example", "shop.example", true}, {"shop.example", "*.example", true}, {"*.example", "*.shop.example", true}, {"*.example", "shop.other", false}, {"", "x", true}} {
		if got := hostMatch(c.a, c.b); got != c.want {
			t.Errorf("hostMatch(%q, %q) = %v", c.a, c.b, got)
		}
	}
}

func TestAServiceListThatWasNotReadJudgesNoBackendMissing(t *testing.T) {
	in := inputWith(route("r", l{"shop.example"}, l{backend("api")}, "edge", "mine", true), sharedGateway())
	in.Services, in.ServicesUnread = nil, true
	in.Ingresses = []*unstructured.Unstructured{ingress("i", "nginx", "api", true)}
	res := Check(in, nil)
	for _, f := range res.Findings {
		if f.Code == "httproute.backend-missing" || f.Code == "ingress.backend-missing" {
			t.Errorf("a backend judged missing without the Services: %+v", f)
		}
	}
}

func TestAnEmptySelectorTakesInNoService(t *testing.T) {
	own := OwnServices("api", []*unstructured.Unstructured{service("all", m{}), service("none", nil), service("api-x", m{"app": "api"})}, map[string]string{"app": "api"})
	if own["all"] || own["none"] || !own["api-x"] || !own["api"] {
		t.Errorf("own = %v", own)
	}
	// and a workload whose Pod labels were not found is matched by name only
	own = OwnServices("api", []*unstructured.Unstructured{service("api-x", m{"app": "api"})}, nil)
	if own["api-x"] {
		t.Errorf("own = %v", own)
	}
}

func TestABackendInAnotherNamespaceIsNeitherMissingNorTheWorkloads(t *testing.T) {
	r := route("r", l{"shop.example"}, l{m{"name": "api", "namespace": "backend", "port": int64(80)}}, "edge", "mine", true)
	in := inputWith(r, sharedGateway())
	in.Services = nil
	res := Check(in, nil)
	if len(res.HTTPRoutes) != 0 {
		t.Errorf("a route to another namespace's api was taken as the workload's: %v", res.HTTPRoutes)
	}
	// the same name beside one that is this namespace's: only that one is judged
	r2 := route("r2", l{"shop.example"}, l{m{"name": "gone", "namespace": "backend", "port": int64(80)}, backend("api")}, "edge", "mine", true)
	res = Check(inputWith(r2, sharedGateway()), nil)
	if has(res, "httproute.backend-missing", "r2", "gone") {
		t.Errorf("another namespace's backend judged missing: %+v", res.Findings)
	}
}

func TestAnUnknownAcceptedIsNotAcceptedYet(t *testing.T) {
	r := route("r", l{"shop.example"}, l{backend("api")}, "edge", "mine", true)
	r.Object["status"] = m{"parents": l{m{"parentRef": m{"name": "edge"}, "conditions": l{cond("Accepted", "Unknown", "Pending"), cond("ResolvedRefs", "Unknown", "Pending")}}}}
	res := Check(inputWith(r, sharedGateway()), nil)
	if !has(res, "httproute.not-accepted", "r", "Pending") {
		t.Errorf("findings = %+v", res.Findings)
	}
	// an unknown ResolvedRefs is not a failed reference
	if has(res, "httproute.refs-unresolved", "r", "Pending") {
		t.Errorf("Unknown ResolvedRefs said unresolved: %+v", res.Findings)
	}
	gw := sharedGateway()
	gw.Object["status"].(m)["conditions"] = l{cond("Accepted", "Unknown", "Pending"), cond("Programmed", "True", "r")}
	res = Check(inputWith(route("r", l{"shop.example"}, l{backend("api")}, "edge", "mine", true), gw), nil)
	if !has(res, "gateway.not-accepted", "edge", "Pending") {
		t.Errorf("gateway: %+v", res.Findings)
	}
}
