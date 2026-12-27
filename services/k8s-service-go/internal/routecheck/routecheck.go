// Package routecheck is the route check of the guided checks (0.9.0, errors row): for one workload it picks the Services
// that reach it, the HTTPRoutes and Ingresses that send traffic to those Services, and the Gateways and classes they
// hang on, and says in fixed codes what is wrong with that chain. It only looks at objects it is given; the reads are the
// service's (k8s.RouteCheck). The codes are the screen's words, so a name is all a finding carries besides its code.
package routecheck

import (
	"sort"
	"strings"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

const (
	// A problem is something that breaks traffic as written; a note is a thing to look at or a read that was not made.
	Problem = "problem"
	Note    = "note"

	gatewayGroup = "gateway.networking.k8s.io"
	// How many of each of Gateways and GatewayClasses one check reads, and how many findings it returns.
	MaxGateways = 3
	MaxClasses  = 3
	MaxFindings = 40
)

type Finding struct {
	Code     string `json:"code"`
	Severity string `json:"severity"`
	Kind     string `json:"kind,omitempty"`
	Name     string `json:"name,omitempty"`
	Detail   string `json:"detail,omitempty"`
}

type Result struct {
	Workload   string    `json:"workload"`
	Services   []string  `json:"services"`
	HTTPRoutes []string  `json:"httproutes"`
	Ingresses  []string  `json:"ingresses"`
	Findings   []Finding `json:"findings"`
	Reads      int       `json:"reads"`
	// Truncated is true when more findings were found than MaxFindings
	Truncated bool `json:"truncated,omitempty"`
}

// Input is what was read. A Gateways or GatewayClasses entry that is nil was read and does not exist; a name with no entry
// was not read.
type Input struct {
	Namespace      string
	Workload       string
	Services       []*unstructured.Unstructured
	PodLabels      map[string]string // nil: the workload was not found
	Routes         []*unstructured.Unstructured
	Ingresses      []*unstructured.Unstructured
	IngressClasses []*unstructured.Unstructured
	ClassesRead    bool
	// ServicesUnread is true when the Services could not be listed: a backend is then not judged missing
	ServicesUnread bool
	Gateways       map[string]*unstructured.Unstructured
	GatewayClasses map[string]*unstructured.Unstructured
}

func mapOf(m map[string]interface{}, key string) map[string]interface{} {
	v, _ := m[key].(map[string]interface{})
	return v
}

func listOf(m map[string]interface{}, key string) []map[string]interface{} {
	raw, _ := m[key].([]interface{})
	out := make([]map[string]interface{}, 0, len(raw))
	for _, v := range raw {
		if e, ok := v.(map[string]interface{}); ok {
			out = append(out, e)
		}
	}
	return out
}

func strOf(m map[string]interface{}, key string) string {
	s, _ := m[key].(string)
	return s
}

func intOf(m map[string]interface{}, key string) int64 {
	switch v := m[key].(type) {
	case int64:
		return v
	case int32:
		return int64(v)
	case int:
		return int64(v)
	case float64:
		return int64(v)
	}
	return 0
}

func short(s string) string {
	if r := []rune(s); len(r) > 60 {
		return string(r[:60])
	}
	return s
}

// OwnServices are the Services that reach the workload: the one named as it is, and each whose selector is not empty and
// is held by the labels of the workload's Pods.
func OwnServices(workload string, services []*unstructured.Unstructured, podLabels map[string]string) map[string]bool {
	own := map[string]bool{workload: true}
	for _, svc := range services {
		sel, _, _ := unstructured.NestedStringMap(svc.Object, "spec", "selector")
		if len(sel) == 0 || podLabels == nil {
			continue
		}
		all := true
		for k, v := range sel {
			if pv, ok := podLabels[k]; !ok || pv != v {
				all = false
				break
			}
		}
		if all {
			own[svc.GetName()] = true
		}
	}
	return own
}

func isService(ref map[string]interface{}) bool {
	kind, group := strOf(ref, "kind"), strOf(ref, "group")
	return (kind == "" || kind == "Service") && group == ""
}

// backendNames are the Services in this namespace a route sends traffic to; a backend in another namespace is not one.
func routeBackends(ns string, route *unstructured.Unstructured) []string {
	spec := mapOf(route.Object, "spec")
	seen := map[string]bool{}
	var out []string
	for _, rule := range listOf(spec, "rules") {
		for _, ref := range listOf(rule, "backendRefs") {
			if !isService(ref) || strOf(ref, "name") == "" {
				continue
			}
			if other := strOf(ref, "namespace"); other != "" && other != ns {
				continue
			}
			if name := strOf(ref, "name"); !seen[name] {
				seen[name] = true
				out = append(out, name)
			}
		}
	}
	return out
}

// RoutesFor are the routes that send traffic to one of the Services.
func RoutesFor(ns string, own map[string]bool, routes []*unstructured.Unstructured) []*unstructured.Unstructured {
	var out []*unstructured.Unstructured
	for _, r := range routes {
		for _, b := range routeBackends(ns, r) {
			if own[b] {
				out = append(out, r)
				break
			}
		}
	}
	return out
}

func ingressBackends(ing *unstructured.Unstructured) []string {
	spec := mapOf(ing.Object, "spec")
	seen := map[string]bool{}
	var out []string
	add := func(backend map[string]interface{}) {
		if name := strOf(mapOf(backend, "service"), "name"); name != "" && !seen[name] {
			seen[name] = true
			out = append(out, name)
		}
	}
	add(mapOf(spec, "defaultBackend"))
	for _, rule := range listOf(spec, "rules") {
		for _, p := range listOf(mapOf(rule, "http"), "paths") {
			add(mapOf(p, "backend"))
		}
	}
	return out
}

// IngressesFor are the Ingresses that send traffic to one of the Services.
func IngressesFor(own map[string]bool, ingresses []*unstructured.Unstructured) []*unstructured.Unstructured {
	var out []*unstructured.Unstructured
	for _, ing := range ingresses {
		for _, b := range ingressBackends(ing) {
			if own[b] {
				out = append(out, ing)
				break
			}
		}
	}
	return out
}

func parentGateway(ns string, ref map[string]interface{}) (name, otherNamespace string, ok bool) {
	if k := strOf(ref, "kind"); k != "" && k != "Gateway" {
		return "", "", false
	}
	if g := strOf(ref, "group"); g != "" && g != gatewayGroup {
		return "", "", false
	}
	name = strOf(ref, "name")
	if name == "" {
		return "", "", false
	}
	if other := strOf(ref, "namespace"); other != "" && other != ns {
		return name, other, true
	}
	return name, "", true
}

// ParentGateways are the Gateways of this namespace the routes name as parents, in the order met, and the ones named in
// another namespace (which the check does not read: it stays in the namespace the person asked about).
func ParentGateways(ns string, routes []*unstructured.Unstructured) (same []string, other []string) {
	seen, seenOther := map[string]bool{}, map[string]bool{}
	for _, r := range routes {
		for _, ref := range listOf(mapOf(r.Object, "spec"), "parentRefs") {
			name, otherNS, ok := parentGateway(ns, ref)
			switch {
			case !ok:
			case otherNS != "":
				if key := otherNS + "/" + name; !seenOther[key] {
					seenOther[key] = true
					other = append(other, key)
				}
			case !seen[name]:
				seen[name] = true
				same = append(same, name)
			}
		}
	}
	return same, other
}

// ClassNames are the GatewayClasses the Gateways name, in the order of the names given.
func ClassNames(gateways map[string]*unstructured.Unstructured, order []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, n := range order {
		gw := gateways[n]
		if gw == nil {
			continue
		}
		if c := strOf(mapOf(gw.Object, "spec"), "gatewayClassName"); c != "" && !seen[c] {
			seen[c] = true
			out = append(out, c)
		}
	}
	return out
}

func conditions(obj map[string]interface{}) []map[string]interface{} {
	return listOf(mapOf(obj, "status"), "conditions")
}

// condition is the status and reason of one condition type: "" when the object does not report it.
func condition(conds []map[string]interface{}, kind string) (status, reason string) {
	for _, c := range conds {
		if strOf(c, "type") == kind {
			return strOf(c, "status"), strOf(c, "reason")
		}
	}
	return "", ""
}

type collector struct {
	out  []Finding
	seen map[string]bool
}

func (c *collector) add(f Finding) {
	key := f.Code + "|" + f.Kind + "|" + f.Name + "|" + f.Detail
	if c.seen[key] {
		return
	}
	c.seen[key] = true
	c.out = append(c.out, f)
}

func problem(code, kind, name, detail string) Finding {
	return Finding{Code: code, Severity: Problem, Kind: kind, Name: name, Detail: short(detail)}
}

func note(code, kind, name, detail string) Finding {
	return Finding{Code: code, Severity: Note, Kind: kind, Name: name, Detail: short(detail)}
}

// Check is the chain of one workload. The caller made the reads and names the notes about the ones it could not make.
func Check(in Input, notes []Finding) Result {
	own := OwnServices(in.Workload, in.Services, in.PodLabels)
	exists := map[string]bool{}
	for _, s := range in.Services {
		exists[s.GetName()] = true
	}
	res := Result{Workload: in.Workload, Services: []string{}, HTTPRoutes: []string{}, Ingresses: []string{}}
	for _, s := range in.Services {
		if own[s.GetName()] {
			res.Services = append(res.Services, s.GetName())
		}
	}
	sort.Strings(res.Services)
	c := &collector{seen: map[string]bool{}}

	routes := RoutesFor(in.Namespace, own, in.Routes)
	for _, r := range routes {
		res.HTTPRoutes = append(res.HTTPRoutes, r.GetName())
		checkRoute(c, in, r, exists)
	}
	ingresses := IngressesFor(own, in.Ingresses)
	for _, ing := range ingresses {
		res.Ingresses = append(res.Ingresses, ing.GetName())
		checkIngress(c, in, ing, exists)
	}
	findings := append([]Finding{}, c.out...)
	findings = append(findings, notes...)
	sort.SliceStable(findings, func(i, j int) bool { return findings[i].Severity == Problem && findings[j].Severity != Problem })
	if len(findings) > MaxFindings {
		findings, res.Truncated = findings[:MaxFindings], true
	}
	res.Findings = findings
	return res
}

func checkRoute(c *collector, in Input, r *unstructured.Unstructured, exists map[string]bool) {
	name := r.GetName()
	spec := mapOf(r.Object, "spec")
	hosts, _, _ := unstructured.NestedStringSlice(spec, "hostnames")
	if len(hosts) == 0 {
		// valid in Gateway API (it matches the hostnames of the listeners it attaches to), but the shape of the 09-20 404
		c.add(note("httproute.no-hostnames", "HTTPRoute", name, ""))
	}
	for _, b := range routeBackends(in.Namespace, r) {
		if !in.ServicesUnread && !exists[b] {
			c.add(problem("httproute.backend-missing", "HTTPRoute", name, b))
		}
	}
	parents := listOf(mapOf(r.Object, "status"), "parents")
	if len(parents) == 0 {
		c.add(note("httproute.no-status", "HTTPRoute", name, ""))
	}
	for _, p := range parents {
		conds := listOf(p, "conditions")
		if st, reason := condition(conds, "Accepted"); st != "True" {
			c.add(problem("httproute.not-accepted", "HTTPRoute", name, reasonOrParent(reason, p)))
		}
		if st, reason := condition(conds, "ResolvedRefs"); st == "False" {
			c.add(problem("httproute.refs-unresolved", "HTTPRoute", name, reasonOrParent(reason, p)))
		}
		if st, reason := condition(conds, "PartiallyInvalid"); st == "True" {
			c.add(problem("httproute.partially-invalid", "HTTPRoute", name, reasonOrParent(reason, p)))
		}
	}
	for _, ref := range listOf(spec, "parentRefs") {
		gname, otherNS, ok := parentGateway(in.Namespace, ref)
		if !ok {
			continue
		}
		if otherNS != "" {
			c.add(note("gateway.other-namespace", "Gateway", gname, otherNS))
			continue
		}
		gw, read := in.Gateways[gname]
		switch {
		case !read:
			c.add(note("gateway.not-read", "Gateway", gname, ""))
		case gw == nil:
			c.add(problem("gateway.missing", "Gateway", gname, ""))
		default:
			checkGateway(c, in, gw, ref, hosts)
		}
	}
}

func reasonOrParent(reason string, parent map[string]interface{}) string {
	if reason != "" {
		return reason
	}
	return strOf(mapOf(parent, "parentRef"), "name")
}

// hostMatch is whether two hostnames, either of which may be a "*." wildcard or empty (any), can name the same host.
func hostMatch(a, b string) bool {
	if a == "" || b == "" || a == b {
		return true
	}
	if strings.HasPrefix(a, "*.") && strings.HasSuffix(strings.TrimPrefix(b, "*"), a[1:]) {
		return true
	}
	return strings.HasPrefix(b, "*.") && strings.HasSuffix(strings.TrimPrefix(a, "*"), b[1:])
}

// canAttach is whether a route with these parent reference and hostnames could attach to the listener: the port the
// reference names, a protocol that carries HTTP, the kinds the listener allows, and an overlap of hostnames. The
// namespaces rule is not judged (the route is in the Gateway's namespace here, which every rule but a selector allows).
func canAttach(l map[string]interface{}, ref map[string]interface{}, hosts []string) bool {
	if p := intOf(ref, "port"); p != 0 && intOf(l, "port") != p {
		return false
	}
	if proto := strOf(l, "protocol"); proto != "" && proto != "HTTP" && proto != "HTTPS" {
		return false
	}
	if kinds := listOf(mapOf(l, "allowedRoutes"), "kinds"); len(kinds) > 0 {
		ok := false
		for _, k := range kinds {
			if strOf(k, "kind") == "HTTPRoute" {
				ok = true
			}
		}
		if !ok {
			return false
		}
	}
	if len(hosts) == 0 {
		return true
	}
	for _, h := range hosts {
		if hostMatch(strOf(l, "hostname"), h) {
			return true
		}
	}
	return false
}

func checkGateway(c *collector, in Input, gw *unstructured.Unstructured, ref map[string]interface{}, hosts []string) {
	section := strOf(ref, "sectionName")
	name := gw.GetName()
	conds := conditions(gw.Object)
	if st, reason := condition(conds, "Accepted"); st != "True" {
		c.add(problem("gateway.not-accepted", "Gateway", name, reason))
	}
	if st, reason := condition(conds, "Programmed"); st != "True" {
		c.add(problem("gateway.not-programmed", "Gateway", name, reason))
	}
	spec := mapOf(gw.Object, "spec")
	specListeners := listOf(spec, "listeners")
	if section != "" {
		found := false
		for _, l := range specListeners {
			if strOf(l, "name") == section {
				found = true
			}
		}
		if !found {
			c.add(problem("gateway.listener-missing", "Gateway", name, section))
		}
	}
	// only the listeners this route can attach to are judged: a shared Gateway's other listeners are not its problem
	attachable := map[string]bool{}
	for _, l := range specListeners {
		if section != "" && strOf(l, "name") != section {
			continue
		}
		if canAttach(l, ref, hosts) {
			attachable[strOf(l, "name")] = true
		}
	}
	for _, l := range listOf(mapOf(gw.Object, "status"), "listeners") {
		lname := strOf(l, "name")
		if !attachable[lname] {
			continue
		}
		lc := listOf(l, "conditions")
		for _, kind := range []string{"Accepted", "Programmed", "ResolvedRefs"} {
			if st, _ := condition(lc, kind); st == "False" {
				c.add(problem("gateway.listener-not-ready", "Gateway", name, lname))
				break
			}
		}
		if intOf(l, "attachedRoutes") == 0 {
			c.add(problem("gateway.listener-no-routes", "Gateway", name, lname))
		}
	}
	class := strOf(spec, "gatewayClassName")
	if gc, read := in.GatewayClasses[class]; class != "" && read {
		if gc == nil {
			c.add(problem("gatewayclass.missing", "GatewayClass", class, ""))
		} else if st, reason := condition(conditions(gc.Object), "Accepted"); st != "True" {
			c.add(problem("gatewayclass.not-accepted", "GatewayClass", class, reason))
		}
	}
}

const defaultClassAnnotation = "ingressclass.kubernetes.io/is-default-class"

func checkIngress(c *collector, in Input, ing *unstructured.Unstructured, exists map[string]bool) {
	name := ing.GetName()
	for _, b := range ingressBackends(ing) {
		if !in.ServicesUnread && !exists[b] {
			c.add(problem("ingress.backend-missing", "Ingress", name, b))
		}
	}
	if in.ClassesRead {
		class, _, _ := unstructured.NestedString(ing.Object, "spec", "ingressClassName")
		legacy := ing.GetAnnotations()["kubernetes.io/ingress.class"]
		have := map[string]bool{}
		hasDefault := false
		for _, ic := range in.IngressClasses {
			have[ic.GetName()] = true
			if strings.EqualFold(ic.GetAnnotations()[defaultClassAnnotation], "true") {
				hasDefault = true
			}
		}
		switch {
		case class != "" && !have[class]:
			c.add(problem("ingress.class-missing", "Ingress", name, class))
		case class == "" && legacy == "" && !hasDefault:
			c.add(problem("ingress.no-class", "Ingress", name, ""))
		}
	}
	if lb, _, _ := unstructured.NestedSlice(ing.Object, "status", "loadBalancer", "ingress"); len(lb) == 0 {
		c.add(note("ingress.no-address", "Ingress", name, ""))
	}
}
