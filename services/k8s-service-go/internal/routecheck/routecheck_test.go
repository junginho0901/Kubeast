package routecheck

import (
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

type m = map[string]interface{}
type l = []interface{}

func obj(apiVersion, kind, ns, name string, spec, status m) *unstructured.Unstructured {
	o := &unstructured.Unstructured{Object: m{"apiVersion": apiVersion, "kind": kind, "metadata": m{"name": name}}}
	if ns != "" {
		o.SetNamespace(ns)
	}
	if spec != nil {
		o.Object["spec"] = spec
	}
	if status != nil {
		o.Object["status"] = status
	}
	return o
}

func cond(kind, status, reason string) m {
	return m{"type": kind, "status": status, "reason": reason}
}

func service(name string, selector m) *unstructured.Unstructured {
	return obj("v1", "Service", "web", name, m{"selector": selector}, nil)
}

func route(name string, hostnames l, backends l, parent string, section string, ok bool) *unstructured.Unstructured {
	ref := m{"name": parent}
	if section != "" {
		ref["sectionName"] = section
	}
	status := m{"parents": l{m{"parentRef": m{"name": parent}, "conditions": l{cond("Accepted", "True", "Accepted"), cond("ResolvedRefs", "True", "ResolvedRefs")}}}}
	if !ok {
		status = m{"parents": l{m{"parentRef": m{"name": parent}, "conditions": l{cond("Accepted", "False", "NotAllowedByListeners"), cond("ResolvedRefs", "False", "BackendNotFound")}}}}
	}
	spec := m{"parentRefs": l{ref}, "rules": l{m{"backendRefs": backends}}}
	if hostnames != nil {
		spec["hostnames"] = hostnames
	}
	return obj("gateway.networking.k8s.io/v1", "HTTPRoute", "web", name, spec, status)
}

func gateway(name, class string, accepted, programmed string, attached int64) *unstructured.Unstructured {
	return obj("gateway.networking.k8s.io/v1", "Gateway", "web", name,
		m{"gatewayClassName": class, "listeners": l{m{"name": "http"}}},
		m{"conditions": l{cond("Accepted", accepted, "r"), cond("Programmed", programmed, "r")},
			"listeners": l{m{"name": "http", "attachedRoutes": attached, "conditions": l{cond("Programmed", "True", "")}}}})
}

func class(name, accepted string) *unstructured.Unstructured {
	return obj("gateway.networking.k8s.io/v1", "GatewayClass", "", name, m{"controllerName": "x"}, m{"conditions": l{cond("Accepted", accepted, "r")}})
}

func codes(r Result) map[string]Finding {
	out := map[string]Finding{}
	for _, f := range r.Findings {
		out[f.Code+"|"+f.Name+"|"+f.Detail] = f
	}
	return out
}

func has(r Result, code, name, detail string) bool {
	_, ok := codes(r)[code+"|"+name+"|"+detail]
	return ok
}

func backend(name string) m { return m{"name": name, "port": int64(80)} }

func TestAHealthyChainHasNoProblem(t *testing.T) {
	in := Input{
		Namespace: "web", Workload: "api", PodLabels: map[string]string{"app": "api"},
		Services:       []*unstructured.Unstructured{service("api-svc", m{"app": "api"}), service("other", m{"app": "other"})},
		Routes:         []*unstructured.Unstructured{route("r", l{"a.example"}, l{backend("api-svc")}, "edge", "http", true)},
		Gateways:       map[string]*unstructured.Unstructured{"edge": gateway("edge", "envoy", "True", "True", 1)},
		GatewayClasses: map[string]*unstructured.Unstructured{"envoy": class("envoy", "True")},
	}
	res := Check(in, nil)
	if len(res.Findings) != 0 {
		t.Fatalf("findings = %+v", res.Findings)
	}
	if len(res.Services) != 1 || res.Services[0] != "api-svc" || len(res.HTTPRoutes) != 1 {
		t.Errorf("chain = %+v", res)
	}
}

// the 09-20 incident: a route that names no hostnames
func TestARouteWithoutHostnamesIsANote(t *testing.T) {
	in := Input{
		Namespace: "web", Workload: "api", PodLabels: map[string]string{"app": "api"},
		Services: []*unstructured.Unstructured{service("api-svc", m{"app": "api"})},
		Routes:   []*unstructured.Unstructured{route("r", nil, l{backend("api-svc")}, "edge", "", true)},
		Gateways: map[string]*unstructured.Unstructured{"edge": gateway("edge", "envoy", "True", "True", 1)},
	}
	res := Check(in, nil)
	f, ok := codes(res)["httproute.no-hostnames|r|"]
	if !ok || f.Severity != Note || f.Kind != "HTTPRoute" {
		t.Fatalf("findings = %+v", res.Findings)
	}
}

func TestARouteToAServiceThatDoesNotExistIsFoundByTheWorkloadName(t *testing.T) {
	in := Input{
		Namespace: "web", Workload: "api", PodLabels: map[string]string{"app": "api"},
		Services: []*unstructured.Unstructured{service("other", m{"app": "other"})},
		Routes: []*unstructured.Unstructured{
			route("r", l{"a"}, l{backend("api")}, "edge", "", true),
			route("unrelated", l{"b"}, l{backend("other")}, "edge", "", true),
		},
		Gateways: map[string]*unstructured.Unstructured{"edge": gateway("edge", "envoy", "True", "True", 1)},
	}
	res := Check(in, nil)
	if !has(res, "httproute.backend-missing", "r", "api") {
		t.Errorf("findings = %+v", res.Findings)
	}
	if len(res.HTTPRoutes) != 1 {
		t.Errorf("routes = %v", res.HTTPRoutes)
	}
}

func TestARouteTheControllerRefusedIsSaidWithItsReasons(t *testing.T) {
	in := Input{
		Namespace: "web", Workload: "api", PodLabels: map[string]string{"app": "api"},
		Services: []*unstructured.Unstructured{service("api", m{"app": "api"})},
		Routes:   []*unstructured.Unstructured{route("r", l{"a"}, l{backend("api")}, "edge", "", false)},
		Gateways: map[string]*unstructured.Unstructured{"edge": gateway("edge", "envoy", "True", "True", 1)},
	}
	res := Check(in, nil)
	if !has(res, "httproute.not-accepted", "r", "NotAllowedByListeners") || !has(res, "httproute.refs-unresolved", "r", "BackendNotFound") {
		t.Errorf("findings = %+v", res.Findings)
	}
}

func TestAPartiallyInvalidRouteIsSaid(t *testing.T) {
	r := route("r", l{"a"}, l{backend("api")}, "edge", "", true)
	for _, p := range listOf(mapOf(r.Object, "status"), "parents") {
		p["conditions"] = append(p["conditions"].([]interface{}), map[string]interface{}{"type": "PartiallyInvalid", "status": "True", "reason": "UnsupportedValue"})
	}
	res := Check(Input{
		Namespace: "web", Workload: "api", PodLabels: map[string]string{"app": "api"},
		Services: []*unstructured.Unstructured{service("api", m{"app": "api"})},
		Routes:   []*unstructured.Unstructured{r},
		Gateways: map[string]*unstructured.Unstructured{"edge": gateway("edge", "envoy", "True", "True", 1)},
	}, nil)
	if !has(res, "httproute.partially-invalid", "r", "UnsupportedValue") {
		t.Errorf("findings = %+v", res.Findings)
	}
}

func TestAGatewayThatIsMissingOrNotReadyIsSaid(t *testing.T) {
	base := func() Input {
		return Input{
			Namespace: "web", Workload: "api", PodLabels: map[string]string{"app": "api"},
			Services: []*unstructured.Unstructured{service("api", m{"app": "api"})},
			Routes:   []*unstructured.Unstructured{route("r", l{"a"}, l{backend("api")}, "edge", "http", true)},
		}
	}
	in := base()
	in.Gateways = map[string]*unstructured.Unstructured{"edge": nil}
	if res := Check(in, nil); !has(res, "gateway.missing", "edge", "") {
		t.Errorf("missing: %+v", res.Findings)
	}

	in = base()
	in.Gateways = map[string]*unstructured.Unstructured{"edge": gateway("edge", "envoy", "False", "False", 0)}
	in.GatewayClasses = map[string]*unstructured.Unstructured{"envoy": class("envoy", "False")}
	res := Check(in, nil)
	for _, want := range []string{"gateway.not-accepted|edge|r", "gateway.not-programmed|edge|r", "gateway.listener-no-routes|edge|http", "gatewayclass.not-accepted|envoy|r"} {
		if _, ok := codes(res)[want]; !ok {
			t.Errorf("no %s in %+v", want, res.Findings)
		}
	}

	in = base()
	in.Routes = []*unstructured.Unstructured{route("r", l{"a"}, l{backend("api")}, "edge", "nope", true)}
	in.Gateways = map[string]*unstructured.Unstructured{"edge": gateway("edge", "envoy", "True", "True", 1)}
	in.GatewayClasses = map[string]*unstructured.Unstructured{"envoy": nil}
	res = Check(in, nil)
	if !has(res, "gateway.listener-missing", "edge", "nope") || !has(res, "gatewayclass.missing", "envoy", "") {
		t.Errorf("listener/class: %+v", res.Findings)
	}
}

func TestAParentInAnotherNamespaceIsNotReadAndIsANote(t *testing.T) {
	r := route("r", l{"a"}, l{backend("api")}, "edge", "", true)
	spec := r.Object["spec"].(m)
	spec["parentRefs"] = l{m{"name": "edge", "namespace": "infra"}}
	in := Input{
		Namespace: "web", Workload: "api", PodLabels: map[string]string{"app": "api"},
		Services: []*unstructured.Unstructured{service("api", m{"app": "api"})},
		Routes:   []*unstructured.Unstructured{r},
	}
	same, other := ParentGateways("web", in.Routes)
	if len(same) != 0 || len(other) != 1 || other[0] != "infra/edge" {
		t.Fatalf("parents = %v %v", same, other)
	}
	res := Check(in, nil)
	f, ok := codes(res)["gateway.other-namespace|edge|infra"]
	if !ok || f.Severity != Note {
		t.Errorf("findings = %+v", res.Findings)
	}
}

func ingress(name, class, backendName string, addressed bool) *unstructured.Unstructured {
	spec := m{"rules": l{m{"host": "a.example", "http": m{"paths": l{m{"path": "/", "backend": m{"service": m{"name": backendName}}}}}}}}
	if class != "" {
		spec["ingressClassName"] = class
	}
	o := obj("networking.k8s.io/v1", "Ingress", "web", name, spec, nil)
	if addressed {
		o.Object["status"] = m{"loadBalancer": m{"ingress": l{m{"hostname": "lb"}}}}
	}
	return o
}

func TestIngressChecks(t *testing.T) {
	ic := obj("networking.k8s.io/v1", "IngressClass", "", "nginx", m{"controller": "x"}, nil)
	in := Input{
		Namespace: "web", Workload: "api", PodLabels: map[string]string{"app": "api"},
		Services: []*unstructured.Unstructured{service("api", m{"app": "api"})},
		Ingresses: []*unstructured.Unstructured{
			ingress("good", "nginx", "api", true),
			ingress("noclass", "", "api", true),
			ingress("badclass", "gone", "api", true),
			ingress("nobackend", "nginx", "api-v2", true),
			ingress("noaddr", "nginx", "api", false),
			ingress("unrelated", "nginx", "elsewhere", true),
		},
		IngressClasses: []*unstructured.Unstructured{ic}, ClassesRead: true,
	}
	res := Check(in, nil)
	if len(res.Ingresses) != 4 || has(res, "ingress.backend-missing", "unrelated", "elsewhere") {
		t.Errorf("ingresses = %v", res.Ingresses)
	}
	for _, want := range []string{"ingress.no-class|noclass|", "ingress.class-missing|badclass|gone", "ingress.no-address|noaddr|"} {
		if _, ok := codes(res)[want]; !ok {
			t.Errorf("no %s in %+v", want, res.Findings)
		}
	}
	// "nobackend" names api-v2, which does not reach the workload by name or selector, so it is not this workload's
	if has(res, "ingress.backend-missing", "nobackend", "api-v2") {
		t.Errorf("an Ingress of another service was judged: %+v", res.Findings)
	}
	// a default class makes a classless Ingress fine
	def := obj("networking.k8s.io/v1", "IngressClass", "", "nginx", m{"controller": "x"}, nil)
	def.SetAnnotations(map[string]string{defaultClassAnnotation: "true"})
	in.IngressClasses = []*unstructured.Unstructured{def}
	if res := Check(in, nil); has(res, "ingress.no-class", "noclass", "") {
		t.Errorf("default class ignored: %+v", res.Findings)
	}
}

func TestAnIngressToAMissingServiceNamedLikeTheWorkload(t *testing.T) {
	in := Input{Namespace: "web", Workload: "api", Ingresses: []*unstructured.Unstructured{ingress("i", "nginx", "api", true)}, ClassesRead: false}
	if res := Check(in, nil); !has(res, "ingress.backend-missing", "i", "api") {
		t.Errorf("findings = %+v", res.Findings)
	}
}

func TestProblemsComeBeforeNotesAndTheListIsCut(t *testing.T) {
	notes := []Finding{{Code: "read.forbidden", Severity: Note, Kind: "Ingress"}}
	in := Input{Namespace: "web", Workload: "api", Routes: []*unstructured.Unstructured{route("r", nil, l{backend("api")}, "edge", "", true)}}
	res := Check(in, notes)
	if len(res.Findings) < 2 || res.Findings[0].Severity != Problem || res.Findings[len(res.Findings)-1].Severity != Note {
		t.Errorf("order = %+v", res.Findings)
	}
	var many []Finding
	for i := 0; i < MaxFindings+5; i++ {
		many = append(many, Finding{Code: "x", Severity: Note})
	}
	res = Check(Input{Namespace: "web", Workload: "api"}, many)
	if len(res.Findings) != MaxFindings || !res.Truncated {
		t.Errorf("cut = %d %v", len(res.Findings), res.Truncated)
	}
}
