package k8s

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strconv"
	"strings"

	corev1 "k8s.io/api/core/v1"
	discoveryv1 "k8s.io/api/discovery/v1"
	networkingv1 "k8s.io/api/networking/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"

	npeval "github.com/junginho0901/kubeast/services/pkg/netpol"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// Network Path: the static route of a request through cluster objects, as the signed-in user reads them. From an
// Ingress, a Gateway, an HTTPRoute or GRPCRoute, or a Service: entry → route → Service → EndpointSlice → Pods →
// NetworkPolicy. It reads objects only (no packet, no connection); what it cannot read is a hop that says not_visible.
// The NetworkPolicy hop is the check of netpol_check.go.

// Hop statuses.
const (
	PathOK         = "ok"
	PathBroken     = "broken"      // the object says the path stops here
	PathBlocked    = "blocked"     // NetworkPolicy denies the connection
	PathUnknown    = "unknown"     // the objects do not decide it
	PathNotVisible = "not_visible" // the user cannot read this object (RBAC or namespace grant)
)

// Leg results.
const (
	PathReachable = "reachable"
	PathBrokenAt  = "broken"
	PathUnsure    = "unknown"
)

// pathMaxLegs caps the legs of one answer; pathMaxPods the pods named on one hop.
const (
	pathMaxLegs = 50
	pathMaxPods = 20
)

// PathStart is the start of a trace as the caller names it: <kind>/<namespace>/<name>.
type PathStart struct {
	Kind      string // ingress, gateway, httproute, grpcroute, service
	Namespace string
	Name      string
}

var pathKinds = map[string]string{
	"ingress": "Ingress", "gateway": "Gateway", "httproute": "HTTPRoute", "grpcroute": "GRPCRoute", "service": "Service",
}

// ParsePathStart reads "<kind>/<namespace>/<name>".
func ParsePathStart(s string) (PathStart, error) {
	parts := strings.Split(strings.TrimSpace(s), "/")
	if len(parts) != 3 || parts[1] == "" || parts[2] == "" {
		return PathStart{}, apierrors.NewBadRequest(fmt.Sprintf("%q is not <kind>/<namespace>/<name>", s))
	}
	kind := strings.ToLower(parts[0])
	if _, ok := pathKinds[kind]; !ok {
		return PathStart{}, apierrors.NewBadRequest(fmt.Sprintf("kind %q: use ingress, gateway, httproute, grpcroute or service", parts[0]))
	}
	return PathStart{Kind: kind, Namespace: parts[1], Name: parts[2]}, nil
}

// PathHop is one step of a leg. Code says what is wrong (or notable) in a fixed word the screen translates; Params
// carry the values of that sentence.
type PathHop struct {
	Kind      string            `json:"kind"`
	Namespace string            `json:"namespace,omitempty"`
	Name      string            `json:"name,omitempty"`
	Status    string            `json:"status"`
	Code      string            `json:"code,omitempty"`
	Params    map[string]string `json:"params,omitempty"`
	// Pods are the pods an EndpointSlice hop leads to (at most pathMaxPods).
	Pods []string `json:"pods,omitempty"`
}

// PathLeg is one way from the start to a backend.
type PathLeg struct {
	// Match says which request takes this leg: a host and path, a route rule, a Service port.
	Match string    `json:"match"`
	Hops  []PathHop `json:"hops"`
	// Result: reachable, broken (a hop stops it) or unknown (a hop could not be decided or read).
	Result string `json:"result"`
	// FirstIssue is the index of the first hop that is not ok; -1 when none.
	FirstIssue int `json:"first_issue"`
}

// PathNote is a remark on the whole answer.
type PathNote struct {
	Code   string            `json:"code"`
	Params map[string]string `json:"params,omitempty"`
}

// NetworkPathResult is the answer of NetworkPath.
type NetworkPathResult struct {
	Start       string              `json:"start"`
	Legs        []PathLeg           `json:"legs"`
	Notes       []PathNote          `json:"notes"`
	Truncated   bool                `json:"truncated,omitempty"`
	From        string              `json:"from,omitempty"`
	Unevaluated []NetpolUnevaluated `json:"unevaluated,omitempty"`
}

// pathReader reads what a trace needs as the signed-in user.
type pathReader struct {
	cs      kubernetes.Interface
	dyn     dynamic.Interface
	gvr     func(resource string) schema.GroupVersionResource
	allowed func(namespace string) bool // the user's namespace grant
	np      *netpolReader
	from    *NetpolRef // the pods that send the traffic, for the NetworkPolicy hop
	nsLabel map[string]map[string]string
	// What one trace read, kept for the rest of that trace: a Gateway named by many routes, a Service port reached by
	// many legs (with the NetworkPolicy check of it). Never kept past the request.
	gwMemo  map[string]gwRead
	hopMemo map[string][]PathHop
}

type gwRead struct {
	obj *unstructured.Unstructured
	err error
}

// pathFull: the answer already holds more legs than it will show, so the trace stops reading.
func pathFull(res *NetworkPathResult) bool { return len(res.Legs) > pathMaxLegs }

// pathMaxRoutePages caps the pages of one route list (pathRoutePage routes each).
const (
	pathRoutePage     = 200
	pathMaxRoutePages = 10
)

// NetworkPath traces the start through the objects the user can read. allowed is the user's namespace grant (nil: all);
// from names the pods that send the traffic (the controller or the gateway's data plane) so the NetworkPolicy hop can
// decide; without it that hop lists the policies that isolate the backend pods.
func (s *Service) NetworkPath(ctx context.Context, start PathStart, port string, from *NetpolRef, allowed func(string) bool) (*NetworkPathResult, error) {
	cs, dyn := s.clientsetCtx(ctx), s.dynamicCtx(ctx)
	if cs == nil || dyn == nil {
		return nil, ErrNoUser
	}
	np, err := s.netpolReader(ctx)
	if err != nil {
		return nil, err
	}
	r := &pathReader{cs: cs, dyn: dyn, gvr: func(res string) schema.GroupVersionResource { return s.gatewayGVR(ctx, res) }, allowed: allowed, np: np, from: from, nsLabel: map[string]map[string]string{}}
	return r.trace(ctx, start, port)
}

func (r *pathReader) visible(ns string) bool { return ns == "" || r.allowed == nil || r.allowed(ns) }

func (r *pathReader) trace(ctx context.Context, start PathStart, port string) (*NetworkPathResult, error) {
	res := &NetworkPathResult{Start: start.Kind + "/" + start.Namespace + "/" + start.Name, Legs: []PathLeg{}, Notes: []PathNote{}}
	if r.from != nil {
		res.From = r.from.String()
	}
	if !r.visible(start.Namespace) {
		return nil, apierrors.NewForbidden(schema.GroupResource{Resource: start.Kind}, start.Name, fmt.Errorf("namespace %s is outside your grant", start.Namespace))
	}
	// a policy hop's evaluation and the end of the trace both ask which kinds a namespace's policies leave unread: one list each namespace
	listUnread, unread := r.np.unevaluated, map[string][]NetpolUnevaluated{}
	r.np.unevaluated = func(ctx context.Context, ns string) []NetpolUnevaluated {
		if u, ok := unread[ns]; ok {
			return u
		}
		u := listUnread(ctx, ns)
		unread[ns] = u
		return u
	}
	r.hopMemo, r.gwMemo, r.np.sources = nil, nil, nil // what a trace read is kept for that trace only: the sender may change between two
	var err error
	switch start.Kind {
	case "ingress":
		err = r.fromIngress(ctx, start, res)
	case "httproute", "grpcroute":
		err = r.fromRoute(ctx, start, nil, res)
	case "gateway":
		err = r.fromGateway(ctx, start, res)
	case "service":
		err = r.fromService(ctx, start, port, res)
	}
	if err != nil {
		return nil, err
	}
	if len(res.Legs) > pathMaxLegs {
		res.Legs, res.Truncated = res.Legs[:pathMaxLegs], true
	}
	seen := map[string]bool{}
	for _, leg := range res.Legs {
		for _, h := range leg.Hops {
			if h.Kind == "Service" && h.Namespace != "" && h.Status != PathNotVisible && !seen[h.Namespace] {
				seen[h.Namespace] = true
				res.Unevaluated = mergeUnevaluated(res.Unevaluated, r.np.unevaluated(ctx, h.Namespace))
			}
		}
	}
	return res, nil
}

func mergeUnevaluated(have, more []NetpolUnevaluated) []NetpolUnevaluated {
	for _, u := range more {
		dup := false
		for _, h := range have {
			if h.Group == u.Group && h.Kind == u.Kind {
				dup = true
			}
		}
		if !dup {
			have = append(have, u)
		}
	}
	return have
}

// seen turns a read error into a hop: forbidden is not_visible, not found is the break the caller names, anything else
// stays an error.
func readHop(err error, hop PathHop, missing string) (PathHop, error) {
	switch {
	case err == nil:
		return hop, nil
	case apierrors.IsForbidden(err):
		hop.Status, hop.Code = PathNotVisible, "forbidden"
		return hop, nil
	case apierrors.IsNotFound(err):
		hop.Status, hop.Code = PathBroken, missing
		return hop, nil
	}
	return hop, err
}

func finishLeg(match string, hops []PathHop) PathLeg {
	leg := PathLeg{Match: match, Hops: hops, Result: PathReachable, FirstIssue: -1}
	for i, h := range hops {
		if h.Status == PathOK {
			continue
		}
		if leg.FirstIssue < 0 {
			leg.FirstIssue = i
		}
		if h.Status == PathBroken || h.Status == PathBlocked {
			leg.Result, leg.FirstIssue = PathBrokenAt, i
			return leg
		}
		leg.Result = PathUnsure
	}
	return leg
}

// --- Ingress ---

func (r *pathReader) fromIngress(ctx context.Context, start PathStart, res *NetworkPathResult) error {
	ing, err := r.cs.NetworkingV1().Ingresses(start.Namespace).Get(ctx, start.Name, metav1.GetOptions{})
	if err != nil {
		return err
	}
	entry := PathHop{Kind: "Ingress", Namespace: ing.Namespace, Name: ing.Name, Status: PathOK}
	if class := ptrStr(ing.Spec.IngressClassName); class != "" {
		_, cerr := r.cs.NetworkingV1().IngressClasses().Get(ctx, class, metav1.GetOptions{})
		var rerr error
		entry, rerr = readHop(cerr, entry, "ingress_class_not_found")
		if rerr != nil {
			return rerr
		}
		entry.Params = map[string]string{"class": class}
	}
	if len(ing.Status.LoadBalancer.Ingress) == 0 {
		res.Notes = append(res.Notes, PathNote{Code: "ingress_no_address"})
	}
	add := func(match string, b *networkingv1.IngressBackend) error {
		if b.Service == nil {
			name := ""
			if b.Resource != nil {
				name = b.Resource.Kind + "/" + b.Resource.Name
			}
			h := PathHop{Kind: "Resource", Namespace: ing.Namespace, Name: name, Status: PathUnknown, Code: "backend_kind_unsupported"}
			res.Legs = append(res.Legs, finishLeg(match, []PathHop{entry, h}))
			return nil
		}
		if b.Service.Port.Name == "use-annotation" { // the AWS Load Balancer Controller reads an action annotation under this name; no Service exists
			h := PathHop{Kind: "Resource", Namespace: ing.Namespace, Name: b.Service.Name, Status: PathUnknown, Code: "backend_action"}
			res.Legs = append(res.Legs, finishLeg(match, []PathHop{entry, h}))
			return nil
		}
		hops, err := r.serviceHops(ctx, ing.Namespace, b.Service.Name, b.Service.Port.Name, b.Service.Port.Number, "")
		if err != nil {
			return err
		}
		res.Legs = append(res.Legs, finishLeg(match, append([]PathHop{entry}, hops...)))
		return nil
	}
	if ing.Spec.DefaultBackend != nil {
		if err := add("default backend", ing.Spec.DefaultBackend); err != nil {
			return err
		}
	}
	for _, rule := range ing.Spec.Rules {
		if rule.HTTP == nil {
			continue
		}
		host := rule.Host
		if host == "" {
			host = "*"
		}
		for _, p := range rule.HTTP.Paths {
			if pathFull(res) {
				return nil
			}
			pt := "ImplementationSpecific"
			if p.PathType != nil {
				pt = string(*p.PathType)
			}
			if err := add(host+" "+p.Path+" ("+pt+")", &p.Backend); err != nil {
				return err
			}
		}
	}
	return nil
}

func ptrStr(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// --- Service, EndpointSlice, Pods, NetworkPolicy ---

func (r *pathReader) fromService(ctx context.Context, start PathStart, port string, res *NetworkPathResult) error {
	svc, err := r.cs.CoreV1().Services(start.Namespace).Get(ctx, start.Name, metav1.GetOptions{})
	if err != nil {
		return err
	}
	if svc.Spec.Type == corev1.ServiceTypeExternalName { // no ports to walk: nothing in the cluster stands behind it
		hops, err := r.serviceHops(ctx, svc.Namespace, svc.Name, "", 0, "")
		if err != nil {
			return err
		}
		res.Legs = append(res.Legs, finishLeg("ExternalName", hops))
		return nil
	}
	for _, sp := range svc.Spec.Ports {
		if pathFull(res) {
			break
		}
		if port != "" && port != strconv.Itoa(int(sp.Port)) && port != sp.Name {
			continue
		}
		hops, err := r.serviceHops(ctx, svc.Namespace, svc.Name, sp.Name, sp.Port, sp.Protocol)
		if err != nil {
			return err
		}
		res.Legs = append(res.Legs, finishLeg(fmt.Sprintf("port %d/%s", sp.Port, protoOf(sp.Protocol)), hops))
	}
	if len(res.Legs) == 0 {
		return apierrors.NewBadRequest("the Service declares no such port")
	}
	return nil
}

func protoOf(p corev1.Protocol) string {
	if p == "" {
		return string(corev1.ProtocolTCP)
	}
	return string(p)
}

// serviceHops reads Service → EndpointSlices → pods → NetworkPolicy for one Service port (by name, or by number and
// protocol; with a number alone the TCP port wins, as a route or Ingress backend means TCP). A port reached by several
// legs of one trace is read once.
func (r *pathReader) serviceHops(ctx context.Context, ns, name, portName string, portNum int32, proto corev1.Protocol) ([]PathHop, error) {
	key := ns + "/" + name + "/" + portName + "/" + strconv.Itoa(int(portNum)) + "/" + string(proto)
	if hops, ok := r.hopMemo[key]; ok {
		return append([]PathHop(nil), hops...), nil
	}
	hops, err := r.readServiceHops(ctx, ns, name, portName, portNum, proto)
	if err == nil {
		if r.hopMemo == nil {
			r.hopMemo = map[string][]PathHop{}
		}
		r.hopMemo[key] = hops
	}
	return append([]PathHop(nil), hops...), err
}

func (r *pathReader) readServiceHops(ctx context.Context, ns, name, portName string, portNum int32, proto corev1.Protocol) ([]PathHop, error) {
	svcHop := PathHop{Kind: "Service", Namespace: ns, Name: name, Status: PathOK}
	if !r.visible(ns) {
		svcHop.Status, svcHop.Code = PathNotVisible, "outside_grant"
		return []PathHop{svcHop}, nil
	}
	svc, err := r.cs.CoreV1().Services(ns).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		h, rerr := readHop(err, svcHop, "service_not_found")
		return []PathHop{h}, rerr
	}
	if svc.Spec.Type == corev1.ServiceTypeExternalName {
		svcHop.Status, svcHop.Code, svcHop.Params = PathUnknown, "external_name", map[string]string{"external_name": svc.Spec.ExternalName}
		return []PathHop{svcHop}, nil
	}
	var sp *corev1.ServicePort
	for i := range svc.Spec.Ports {
		c := &svc.Spec.Ports[i]
		switch {
		case portName != "":
			if c.Name == portName {
				sp = c
			}
		case portNum != 0 && c.Port == portNum:
			if proto != "" && protoOf(c.Protocol) == protoOf(proto) {
				sp = c
			} else if proto == "" && (sp == nil || (protoOf(sp.Protocol) != string(corev1.ProtocolTCP) && protoOf(c.Protocol) == string(corev1.ProtocolTCP))) {
				sp = c
			}
		}
	}
	if sp == nil {
		svcHop.Status, svcHop.Code = PathBroken, "service_port_missing"
		svcHop.Params = map[string]string{"port": firstNonEmpty(portName, strconv.Itoa(int(portNum)))}
		return []PathHop{svcHop}, nil
	}
	svcHop.Params = map[string]string{"port": strconv.Itoa(int(sp.Port)), "target_port": sp.TargetPort.String()}
	if proto == "" && protoOf(sp.Protocol) != string(corev1.ProtocolTCP) {
		// a backend that names no protocol (Ingress, HTTPRoute, GRPCRoute) is carried over TCP
		svcHop.Status, svcHop.Code = PathBroken, "backend_port_not_tcp"
		svcHop.Params["protocol"] = protoOf(sp.Protocol)
		return []PathHop{svcHop}, nil
	}
	hops := []PathHop{svcHop}

	slices, err := r.cs.DiscoveryV1().EndpointSlices(ns).List(ctx, metav1.ListOptions{LabelSelector: discoveryv1.LabelServiceName + "=" + name})
	epHop := PathHop{Kind: "EndpointSlice", Namespace: ns, Name: name, Status: PathOK}
	if err != nil {
		h, rerr := readHop(err, epHop, "no_ready_endpoints")
		return append(hops, h), rerr
	}
	// an endpoint is one pod or address however many slices (one per address family) list it
	ready, notReady, unlisted, notListed, notReadyUnlisted := 0, 0, 0, 0, 0
	var pods, allPods []string // pods: the ones the hop names; allPods: every ready one, for the policy hop
	seenReady, seenNotReady := map[string]bool{}, map[string]bool{}
	for _, sl := range slices.Items {
		listed := sliceHasPort(sl, sp.Name, protoOf(sp.Protocol))
		for _, ep := range sl.Endpoints {
			isReady := ep.Conditions.Ready == nil || *ep.Conditions.Ready
			if !listed {
				switch {
				case isReady:
					notListed++
					if len(sl.Ports) == 0 {
						unlisted++
					}
				default:
					notReadyUnlisted++
				}
				continue
			}
			id := endpointID(ep)
			if !isReady {
				if id == "" || !seenNotReady[id] {
					notReady++
				}
				seenNotReady[id] = true
				continue
			}
			if id != "" && seenReady[id] {
				continue
			}
			seenReady[id] = true
			ready++
			if ep.TargetRef != nil && ep.TargetRef.Kind == "Pod" {
				allPods = append(allPods, ep.TargetRef.Name)
				if len(pods) < pathMaxPods {
					pods = append(pods, ep.TargetRef.Name)
				}
			}
		}
	}
	sort.Strings(pods)
	epHop.Params = map[string]string{"ready": strconv.Itoa(ready), "not_ready": strconv.Itoa(notReady)}
	epHop.Pods = pods
	if ready == 0 && notListed > 0 && sp.TargetPort.Type == intstr.String && len(svc.Spec.Selector) > 0 && svc.Spec.ClusterIP != corev1.ClusterIPNone {
		// the EndpointSlice controller leaves a named targetPort out of the slice of a pod that does not declare it, and
		// kube-proxy rejects connections to a port with no endpoint
		epHop.Status, epHop.Code = PathBroken, "target_port_not_on_pod"
		epHop.Params["target_port"], epHop.Params["protocol"] = sp.TargetPort.StrVal, protoOf(sp.Protocol)
		return append(hops, epHop), nil
	}
	if ready == 0 && notListed > 0 && (unlisted > 0 || svc.Spec.ClusterIP == corev1.ClusterIPNone) {
		// ready addresses of a slice with no ports, or of a headless Service's slice for another port: Kubernetes does not say
		// which port they serve, so the objects do not decide it. A Service with a cluster IP names its ports in its slices,
		// so a slice that lists others and not this one breaks it.
		epHop.Status, epHop.Code = PathUnknown, "endpoint_ports_unlisted"
		epHop.Params["unlisted"] = strconv.Itoa(notListed)
		return append(hops, epHop), nil
	}
	if ready == 0 {
		epHop.Params["not_ready"] = strconv.Itoa(notReady + notReadyUnlisted)
		epHop.Status, epHop.Code = PathBroken, "no_ready_endpoints"
		if len(svc.Spec.Selector) == 0 {
			epHop.Params["selector"] = "none"
		}
		return append(hops, epHop), nil
	}
	hops = append(hops, epHop)
	return append(hops, r.policyHop(ctx, ns, name, sp, allPods, svc.Spec.Selector)), nil
}

// endpointID names the backend an endpoint stands for: its pod, else its first address.
func endpointID(ep discoveryv1.Endpoint) string {
	if ep.TargetRef != nil && ep.TargetRef.Kind == "Pod" {
		return "pod/" + ep.TargetRef.Namespace + "/" + ep.TargetRef.Name
	}
	if len(ep.Addresses) > 0 {
		return "ip/" + ep.Addresses[0]
	}
	return ""
}

func ptrProto(p *corev1.Protocol) corev1.Protocol {
	if p == nil {
		return ""
	}
	return *p
}

// sliceHasPort: the slice lists the Service port. A slice with no ports lists none, so it does not count as having it.
func sliceHasPort(sl discoveryv1.EndpointSlice, portName, proto string) bool {
	for _, p := range sl.Ports {
		if protoOf(ptrProto(p.Protocol)) != proto { // the slice's protocol may differ from the Service's: one port name can be used for TCP and for UDP
			continue
		}
		if p.Name != nil && *p.Name == portName {
			return true
		}
		if p.Name == nil && portName == "" {
			return true
		}
	}
	return false
}

func firstNonEmpty(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

// policyHop: with from, whether NetworkPolicy lets the sender reach the Service port; without it, whether the backend
// pods are isolated at all (not isolated: every sender is allowed).
func (r *pathReader) policyHop(ctx context.Context, ns, svc string, sp *corev1.ServicePort, pods []string, selector map[string]string) PathHop {
	hasSelector := len(selector) > 0
	hop := PathHop{Kind: "NetworkPolicy", Namespace: ns, Status: PathUnknown}
	if r.from != nil && hasSelector {
		port := strconv.Itoa(int(sp.Port))
		if sp.Name != "" {
			port = sp.Name
		}
		if r.from.Namespace != "" && !r.visible(r.from.Namespace) {
			hop.Code = "outside_grant"
			hop.Status = PathNotVisible
			return hop
		}
		chk, err := r.np.check(ctx, *r.from, NetpolRef{Kind: "service", Namespace: ns, Name: svc}, port, sp.Protocol)
		if err != nil {
			hop.Code, hop.Params = "check_failed", map[string]string{"error": response.Public(err)}
			if apierrors.IsForbidden(err) {
				hop.Status, hop.Code, hop.Params = PathNotVisible, "forbidden", nil
			}
			return hop
		}
		hop.Params = map[string]string{"from": r.from.String()}
		var allowedBy []string
		for _, c := range chk.Checks {
			if c.Ingress == nil { // a port the check could not place has a verdict with no ingress side
				continue
			}
			for _, a := range c.Ingress.AllowedBy {
				allowedBy = append(allowedBy, a.Policy)
			}
		}
		switch chk.Result {
		case npeval.Allowed:
			if chk.TargetTruncated {
				hop.Code, hop.Params = "netpol_pods_unchecked", nil
				return hop
			}
			if len(chk.Unevaluated) > 0 {
				return otherPolicies(hop, chk.Unevaluated)
			}
			hop.Status = PathOK
			if len(allowedBy) > 0 {
				hop.Params["allowed_by"] = strings.Join(uniqueSorted(allowedBy), ", ")
			}
		case npeval.Denied:
			hop.Status, hop.Code = PathBlocked, "netpol_denied"
			if chk.TargetTruncated {
				hop.Code = "netpol_denied_some"
			}
		case "mixed":
			hop.Status, hop.Code = mixedVerdict(chk.Checks)
		default:
			hop.Code = "netpol_unknown"
		}
		// plugin policies add what is allowed: beside them a NetworkPolicy's refusal is not the last word
		// a baseline policy is looked at only where no NetworkPolicy selects the pod
		widening := slices.DeleteFunc(slices.Clone(chk.Unevaluated), func(u NetpolUnevaluated) bool { return u.Kind == "BaselineAdminNetworkPolicy" })
		if hop.Status == PathBlocked && len(widening) > 0 {
			kinds, _ := otherKinds(widening)
			hop.Status, hop.Code, hop.Params["kinds"] = PathUnknown, "netpol_denied_other_policies", kinds
		}
		return hop
	}
	if len(pods) == 0 {
		hop.Code = "netpol_no_pods"
		return hop
	}
	iso, err := r.isolation(ctx, ns, pods, selector)
	if err != nil {
		hop.Code, hop.Params = "check_failed", map[string]string{"error": response.Public(err)}
		if apierrors.IsForbidden(err) {
			hop.Status, hop.Code, hop.Params = PathNotVisible, "forbidden", nil
		}
		return hop
	}
	names := strings.Join(uniqueSorted(iso.policies), ", ")
	switch {
	case iso.isolated == 0 && iso.checked < len(pods):
		hop.Code, hop.Params = "netpol_pods_unchecked", nil
	case iso.isolated == 0 && iso.checked == len(pods):
		if other := r.np.unevaluated(ctx, ns); len(other) > 0 {
			return otherPolicies(hop, other)
		}
		hop.Status, hop.Code = PathOK, "netpol_not_isolated"
	case iso.isolated == len(pods):
		hop.Code, hop.Params = "netpol_isolated_name_sender", map[string]string{"policies": names}
	default:
		// some are isolated and some not, or some were not looked at
		hop.Code, hop.Params = "netpol_isolated_some", map[string]string{"policies": firstNonEmpty(names, "-"),
			"isolated": strconv.Itoa(iso.isolated), "checked": strconv.Itoa(iso.checked), "total": strconv.Itoa(len(pods))}
	}
	return hop
}

// otherPolicies: policy kinds of plugins are there, or could not be read, and are not evaluated: "allowed" cannot be said.
func otherPolicies(hop PathHop, other []NetpolUnevaluated) PathHop {
	kinds, there := otherKinds(other)
	hop.Status, hop.Code = PathUnknown, "netpol_other_policies"
	if !there {
		hop.Code = "netpol_other_policies_unread"
	}
	hop.Params = map[string]string{"kinds": kinds}
	return hop
}

// otherKinds names the kinds with objects (there), or else the ones that could not be read (Count -1).
func otherKinds(other []NetpolUnevaluated) (kinds string, there bool) {
	var found, unread []string
	for _, u := range other {
		if u.Count < 0 {
			unread = append(unread, u.Kind)
		} else {
			found = append(found, u.Kind)
		}
	}
	if len(found) == 0 {
		return strings.Join(uniqueSorted(unread), ", "), false
	}
	return strings.Join(uniqueSorted(found), ", "), true
}

type podIsolation struct {
	checked, isolated int
	policies          []string
}

// isolation: which of pods a NetworkPolicy isolates for ingress. No policy of the namespace limits ingress: no pod is
// read. Else the Service's pods are listed once (a Service without a selector: pathMaxPods of them are read by name),
// and pods with the same labels are judged once.
func (r *pathReader) isolation(ctx context.Context, ns string, pods []string, selector map[string]string) (podIsolation, error) {
	policies, err := r.np.policies(ctx, ns)
	if err != nil {
		return podIsolation{}, err
	}
	limitsIngress := false
	for _, p := range policies {
		if len(p.Spec.PolicyTypes) == 0 || slices.Contains(p.Spec.PolicyTypes, networkingv1.PolicyTypeIngress) {
			limitsIngress = true
		}
	}
	if !limitsIngress {
		return podIsolation{checked: len(pods)}, nil
	}
	var found []map[string]string
	if len(selector) > 0 {
		list, err := r.cs.CoreV1().Pods(ns).List(ctx, metav1.ListOptions{LabelSelector: labels.SelectorFromSet(selector).String()})
		if err != nil {
			return podIsolation{}, err
		}
		ready := map[string]bool{}
		for _, name := range pods {
			ready[name] = true
		}
		for i := range list.Items {
			if ready[list.Items[i].Name] {
				found = append(found, list.Items[i].Labels)
			}
		}
	} else {
		for _, name := range pods[:min(len(pods), pathMaxPods)] {
			p, err := r.cs.CoreV1().Pods(ns).Get(ctx, name, metav1.GetOptions{})
			if err != nil {
				return podIsolation{}, err
			}
			found = append(found, p.Labels)
		}
	}
	out := podIsolation{checked: len(found)}
	seen := map[string]bool{} // labels → isolated
	for _, l := range found {
		key := labels.Set(l).String()
		isolated, judged := seen[key]
		if !judged {
			eff := npeval.Summarize(policies, ns, l)
			isolated = eff.Ingress.Isolated
			seen[key] = isolated
			for _, p := range eff.Ingress.Policies {
				out.policies = append(out.policies, p.Name)
			}
		}
		if isolated {
			out.isolated++
		}
	}
	return out, nil
}

// mixedVerdict: checks that differ are blocked only where one is denied; allowed beside unknown stays undecided.
func mixedVerdict(checks []NetpolCheck) (status, code string) {
	for _, c := range checks {
		if c.Result == npeval.Denied {
			return PathBlocked, "netpol_denied_some"
		}
	}
	return PathUnknown, "netpol_unknown"
}

func uniqueSorted(in []string) []string {
	m := map[string]bool{}
	for _, s := range in {
		m[s] = true
	}
	out := make([]string, 0, len(m))
	for s := range m {
		out = append(out, s)
	}
	sort.Strings(out)
	return out
}

// --- Gateway API ---

func (r *pathReader) getGW(ctx context.Context, resource, ns, name string) (*unstructured.Unstructured, error) {
	key := resource + "/" + ns + "/" + name
	if m, ok := r.gwMemo[key]; ok {
		return m.obj, m.err
	}
	obj, err := r.dyn.Resource(r.gvr(resource)).Namespace(ns).Get(ctx, name, metav1.GetOptions{})
	if r.gwMemo == nil {
		r.gwMemo = map[string]gwRead{}
	}
	r.gwMemo[key] = gwRead{obj, err}
	return obj, err
}

// listRoutes reads the routes of every namespace a page at a time, at most pathMaxRoutePages pages, and keeps of each page
// only the routes keep names; capped says more remain. A read past its first page takes its place among bigReadSlots.
func (r *pathReader) listRoutes(ctx context.Context, kind string, keep func(*unstructured.Unstructured) bool) (items []unstructured.Unstructured, capped bool, err error) {
	opts := metav1.ListOptions{Limit: pathRoutePage}
	var read pagedRead
	defer read.done()
	for page := 0; ; page++ {
		list, err := r.dyn.Resource(r.gvr(strings.ToLower(kind)+"s")).Namespace("").List(ctx, opts)
		if err != nil {
			return nil, false, laterPageFailed(err, opts.Continue)
		}
		for i := range list.Items {
			if keep(&list.Items[i]) {
				items = append(items, list.Items[i])
			}
		}
		next := list.GetContinue()
		if next == "" {
			return items, false, nil
		}
		if page+1 >= pathMaxRoutePages {
			return items, true, nil
		}
		opts.Continue = next
		if err := read.nextPage(ctx); err != nil {
			return nil, false, err
		}
	}
}

func (r *pathReader) fromRoute(ctx context.Context, start PathStart, only *routeParent, res *NetworkPathResult) error {
	resource := start.Kind + "s"
	route, err := r.getGW(ctx, resource, start.Namespace, start.Name)
	if err != nil {
		if apierrors.IsNotFound(err) {
			return apierrors.NewNotFound(schema.GroupResource{Group: gatewayAPIGroup, Resource: resource}, start.Name)
		}
		return err
	}
	return r.routeLegs(ctx, route, pathKinds[start.Kind], only, res)
}

type routeParent struct{ namespace, name string }

func (r *pathReader) fromGateway(ctx context.Context, start PathStart, res *NetworkPathResult) error {
	if _, err := r.getGW(ctx, "gateways", start.Namespace, start.Name); err != nil {
		if apierrors.IsNotFound(err) {
			return apierrors.NewNotFound(schema.GroupResource{Group: gatewayAPIGroup, Resource: "gateways"}, start.Name)
		}
		return err
	}
	only := &routeParent{namespace: start.Namespace, name: start.Name}
	for _, kind := range []string{"HTTPRoute", "GRPCRoute"} {
		items, capped, err := r.listRoutes(ctx, kind, func(rt *unstructured.Unstructured) bool {
			return r.visible(rt.GetNamespace()) && refersToGateway(rt, only)
		})
		if err != nil {
			note := ""
			switch {
			case apierrors.IsForbidden(err):
				note = "routes_unreadable"
			case errors.Is(err, errLaterPage):
				note = "routes_list_unfinished"
			}
			if note != "" {
				res.Notes = append(res.Notes, PathNote{Code: note, Params: map[string]string{"kind": kind}})
				continue
			}
			if apierrors.IsNotFound(err) {
				continue
			}
			return err
		}
		if capped {
			res.Notes = append(res.Notes, PathNote{Code: "routes_list_capped", Params: map[string]string{"kind": kind}})
		}
		sort.Slice(items, func(i, j int) bool {
			return items[i].GetNamespace()+"/"+items[i].GetName() < items[j].GetNamespace()+"/"+items[j].GetName()
		})
		for i := range items {
			rt := &items[i]
			if !r.visible(rt.GetNamespace()) || !refersToGateway(rt, only) {
				continue
			}
			if err := r.routeLegs(ctx, rt, kind, only, res); err != nil {
				return err
			}
			if pathFull(res) {
				return nil
			}
		}
	}
	if len(res.Legs) == 0 {
		res.Notes = append(res.Notes, PathNote{Code: "no_routes_attached"})
	}
	return nil
}

func refersToGateway(rt *unstructured.Unstructured, gw *routeParent) bool {
	refs, _, _ := unstructured.NestedSlice(rt.Object, "spec", "parentRefs")
	for _, p := range refs {
		if m, ok := p.(map[string]interface{}); ok && parentIsGateway(m) && parentNS(m, rt.GetNamespace()) == gw.namespace && strOf(m, "name") == gw.name {
			return true
		}
	}
	return false
}

func parentIsGateway(m map[string]interface{}) bool {
	return (strOf(m, "kind") == "" || strOf(m, "kind") == "Gateway") && (strOf(m, "group") == "" || strOf(m, "group") == gatewayAPIGroup)
}

func parentNS(m map[string]interface{}, routeNS string) string {
	if ns := strOf(m, "namespace"); ns != "" {
		return ns
	}
	return routeNS
}

func strOf(m map[string]interface{}, k string) string { s, _ := m[k].(string); return s }

func intOf(m map[string]interface{}, k string) (int64, bool) {
	switch v := m[k].(type) {
	case int64:
		return v, true
	case float64:
		return int64(v), true
	case int:
		return int64(v), true
	}
	return 0, false
}

func mapsOf(v interface{}) []map[string]interface{} {
	l, _ := v.([]interface{})
	out := make([]map[string]interface{}, 0, len(l))
	for _, e := range l {
		if m, ok := e.(map[string]interface{}); ok {
			out = append(out, m)
		}
	}
	return out
}

// routeLegs adds one leg per parent and backend of a route; only narrows the parents to one Gateway.
func (r *pathReader) routeLegs(ctx context.Context, route *unstructured.Unstructured, kind string, only *routeParent, res *NetworkPathResult) error {
	routeHop := PathHop{Kind: kind, Namespace: route.GetNamespace(), Name: route.GetName(), Status: PathOK}
	hostnames, _, _ := unstructured.NestedStringSlice(route.Object, "spec", "hostnames")
	spec, _ := route.Object["spec"].(map[string]interface{})
	parents := mapsOf(spec["parentRefs"])
	if len(parents) == 0 {
		routeHop.Status, routeHop.Code = PathBroken, "route_no_parents"
		res.Legs = append(res.Legs, finishLeg(kind+" "+route.GetName(), []PathHop{routeHop}))
		return nil
	}
	for _, p := range parents {
		if only != nil && !(parentIsGateway(p) && parentNS(p, route.GetNamespace()) == only.namespace && strOf(p, "name") == only.name) {
			continue
		}
		gwHop, err := r.parentHop(ctx, res, route, kind, hostnames, p)
		if err != nil {
			return err
		}
		if gwHop.Kind == "Gateway" && gwHop.Status != PathNotVisible {
			if refs := routeRefsUnresolved(route, gwHop.Namespace, gwHop.Name, strOf(p, "sectionName")); refs != nil {
				addNoteOnce(res, PathNote{Code: "route_refs_unresolved", Params: map[string]string{"route": route.GetName(), "reason": refs["reason"]}})
			}
		}
		for ri, rule := range mapsOf(spec["rules"]) {
			for _, b := range mapsOf(rule["backendRefs"]) {
				if pathFull(res) {
					return nil
				}
				match := fmt.Sprintf("%s rule %d", strings.Join(hostnamesOrAny(hostnames), ","), ri+1)
				if w, ok := intOf(b, "weight"); ok && w == 0 {
					res.Notes = append(res.Notes, PathNote{Code: "weight_zero", Params: map[string]string{"route": route.GetName(), "backend": strOf(b, "name")}})
					continue
				}
				hops, err := r.backendHops(ctx, route, kind, b)
				if err != nil {
					return err
				}
				res.Legs = append(res.Legs, finishLeg(match, append([]PathHop{gwHop, routeHop}, hops...)))
			}
		}
	}
	return nil
}

func hostnamesOrAny(h []string) []string {
	if len(h) == 0 {
		return []string{"*"}
	}
	return h
}

func (r *pathReader) backendHops(ctx context.Context, route *unstructured.Unstructured, routeKind string, b map[string]interface{}) ([]PathHop, error) {
	name, ns := strOf(b, "name"), route.GetNamespace()
	if v := strOf(b, "namespace"); v != "" {
		ns = v
	}
	kind := strOf(b, "kind")
	if kind == "" {
		kind = "Service"
	}
	if kind != "Service" || (strOf(b, "group") != "" && strOf(b, "group") != "core") {
		return []PathHop{{Kind: kind, Namespace: ns, Name: name, Status: PathUnknown, Code: "backend_kind_unsupported"}}, nil
	}
	port, ok := intOf(b, "port")
	if !ok {
		return []PathHop{{Kind: "Service", Namespace: ns, Name: name, Status: PathBroken, Code: "backend_port_missing"}}, nil
	}
	var grant []PathHop
	if ns != route.GetNamespace() {
		grant = []PathHop{r.grantHop(ctx, route, routeKind, ns, name)}
		if grant[0].Status == PathBroken {
			return grant, nil
		}
	}
	hops, err := r.serviceHops(ctx, ns, name, "", int32(port), "")
	if err != nil {
		return nil, err
	}
	return append(grant, hops...), nil
}

// grantHop: a route reaches a Service of another namespace only where a ReferenceGrant there lets that kind in.
func (r *pathReader) grantHop(ctx context.Context, route *unstructured.Unstructured, routeKind, ns, svc string) PathHop {
	hop := PathHop{Kind: "ReferenceGrant", Namespace: ns, Status: PathBroken, Code: "reference_not_permitted", Params: map[string]string{"route_namespace": route.GetNamespace()}}
	if !r.visible(ns) {
		hop.Status, hop.Code = PathNotVisible, "outside_grant"
		return hop
	}
	list, err := r.dyn.Resource(r.gvr("referencegrants")).Namespace(ns).List(ctx, metav1.ListOptions{})
	if err != nil {
		if apierrors.IsForbidden(err) {
			hop.Status, hop.Code = PathNotVisible, "forbidden"
			return hop
		}
		if apierrors.IsNotFound(err) {
			return hop
		}
		hop.Status, hop.Code, hop.Params = PathUnknown, "check_failed", map[string]string{"error": response.Public(err)}
		return hop
	}
	for _, g := range list.Items {
		spec, _ := g.Object["spec"].(map[string]interface{})
		fromOK, toOK := false, false
		for _, f := range mapsOf(spec["from"]) {
			if strOf(f, "kind") == routeKind && strOf(f, "namespace") == route.GetNamespace() && (strOf(f, "group") == gatewayAPIGroup) {
				fromOK = true
			}
		}
		for _, t := range mapsOf(spec["to"]) {
			if strOf(t, "kind") == "Service" && (strOf(t, "group") == "" || strOf(t, "group") == "core") && (strOf(t, "name") == "" || strOf(t, "name") == svc) {
				toOK = true
			}
		}
		if fromOK && toOK {
			hop.Name, hop.Status, hop.Code = g.GetName(), PathOK, ""
			return hop
		}
	}
	return hop
}

// parentHop decides whether a Gateway takes the route: it exists, is programmed, has a listener of the route's protocol
// and port that allows the route's namespace and kind and overlaps its hostnames, and reports the route accepted.
func (r *pathReader) parentHop(ctx context.Context, res *NetworkPathResult, route *unstructured.Unstructured, kind string, hostnames []string, p map[string]interface{}) (PathHop, error) {
	name, ns := strOf(p, "name"), parentNS(p, route.GetNamespace())
	hop := PathHop{Kind: "Gateway", Namespace: ns, Name: name, Status: PathOK}
	if !parentIsGateway(p) {
		hop.Kind = firstNonEmpty(strOf(p, "kind"), "Parent")
		hop.Status, hop.Code = PathUnknown, "parent_kind_unsupported"
		return hop, nil
	}
	if !r.visible(ns) {
		hop.Status, hop.Code = PathNotVisible, "outside_grant"
		return hop, nil
	}
	gw, err := r.getGW(ctx, "gateways", ns, name)
	if err != nil {
		return readHop(err, hop, "gateway_not_found")
	}
	gconds := mapsOf(nestedList(gw.Object, "status", "conditions"))
	for _, c := range []string{"Accepted", "Programmed"} {
		if condFalse(gconds, c) {
			hop.Status, hop.Code = PathBroken, "gateway_not_"+strings.ToLower(c)
			hop.Params = condParams(gconds, c)
			return hop, nil
		}
	}
	section := strOf(p, "sectionName")
	wantPort, hasPort := intOf(p, "port")
	var candidates []map[string]interface{}
	for _, l := range mapsOf(nestedList(gw.Object, "spec", "listeners")) {
		if section != "" && strOf(l, "name") != section {
			continue
		}
		if lp, ok := intOf(l, "port"); hasPort && (!ok || lp != wantPort) {
			continue
		}
		candidates = append(candidates, l)
	}
	if len(candidates) == 0 {
		hop.Status, hop.Code = PathBroken, "listener_not_found"
		hop.Params = map[string]string{"section": section}
		return hop, nil
	}
	reason := "listener_protocol_mismatch"
	undecided := false
	chosen := ""
	var bad *listenerIssue // the first listener that takes the route by its spec but is not served
	var skipped []PathNote
	var missing *listenerIssue
	for _, l := range candidates {
		after := chosen != "" // a listener already takes the route: the rest are only looked at for the note of those skipped
		proto := strings.ToUpper(strOf(l, "protocol"))
		if proto != "HTTP" && proto != "HTTPS" {
			continue
		}
		if !after {
			reason = "route_not_allowed"
		}
		ok, labelsKnown, rerr := r.listenerAllows(ctx, l, kind, route.GetNamespace(), ns)
		if rerr != nil {
			return hop, rerr
		}
		if !labelsKnown {
			undecided = undecided || !after // the route namespace's labels cannot be read, so the selector cannot be applied
			continue
		}
		if !ok {
			continue
		}
		if lh := strOf(l, "hostname"); lh != "" && len(hostnames) > 0 && !anyHostOverlap(lh, hostnames) {
			if !after {
				reason = "hostname_no_match"
				hop.Params = map[string]string{"listener_hostname": lh}
			}
			continue
		}
		if code, params := listenerStatus(gw, strOf(l, "name")); code != "" {
			if !after {
				if bad == nil {
					bad = &listenerIssue{code, params}
				}
				if code == "listener_status_missing" && missing == nil {
					missing = &listenerIssue{code, params}
				}
				reason = "listener_not_served"
			}
			note := PathNote{Code: "listener_skipped", Params: map[string]string{"gateway": ns + "/" + name, "listener": strOf(l, "name"), "reason": params["reason"]}}
			if params["reason"] == "" { // the controller said nothing about it: the screen words that
				note.Code, note.Params = "listener_skipped_unreported", map[string]string{"gateway": ns + "/" + name, "listener": strOf(l, "name")}
			}
			skipped = append(skipped, note)
			continue
		}
		if !after {
			reason = ""
			chosen = strOf(l, "name")
			hop.Params = map[string]string{"listener": chosen}
		}
	}
	if chosen == "" && bad != nil && !undecided {
		hop.Status, hop.Code, hop.Params = PathBroken, bad.code, bad.params
		if missing != nil { // a listener the controller has not reported on may still serve the route
			hop.Status, hop.Code, hop.Params = PathUnknown, missing.code, missing.params
		}
		return hop, nil
	}
	if reason != "" && undecided {
		hop.Status, hop.Code = PathUnknown, "listener_namespace_unreadable"
		hop.Params = map[string]string{"namespace": route.GetNamespace()}
		return hop, nil
	}
	if reason != "" {
		hop.Status, hop.Code = PathBroken, reason
		if hop.Params == nil {
			hop.Params = map[string]string{}
		}
		return hop, nil
	}
	if code, params := routeParentStatus(route, ns, name, section); code != "" {
		hop.Status, hop.Code, hop.Params = PathBroken, code, params
		if code == "route_status_missing" {
			hop.Status = PathUnknown
		}
		return hop, nil
	}
	for _, n := range skipped { // another listener takes the route and the Gateway accepted it: say which were skipped
		addListenerNote(res, n)
	}
	return hop, nil
}

type listenerIssue struct {
	code   string
	params map[string]string
}

// listenerStatus reads the Gateway's status.listeners entry of the listener that takes the route (Gateway API v1:
// Accepted, Programmed and ResolvedRefs False, or Conflicted True, mean the listener is not served). No entry or no
// conditions in it means the controller has not reported on that listener (unknown).
func listenerStatus(gw *unstructured.Unstructured, name string) (string, map[string]string) {
	for _, ls := range mapsOf(nestedList(gw.Object, "status", "listeners")) {
		if strOf(ls, "name") != name {
			continue
		}
		conds := mapsOf(ls["conditions"])
		if len(conds) == 0 {
			break
		}
		for _, t := range []string{"Accepted", "Programmed", "ResolvedRefs"} {
			if condFalse(conds, t) {
				p := condParams(conds, t)
				p["listener"] = name
				return "listener_not_" + strings.ToLower(t), p
			}
		}
		for _, c := range conds {
			if strOf(c, "type") == "Conflicted" && strings.EqualFold(strOf(c, "status"), "True") {
				p := condParams(conds, "Conflicted")
				p["listener"] = name
				return "listener_conflicted", p
			}
		}
		return "", nil
	}
	return "listener_status_missing", map[string]string{"listener": name}
}

func nestedList(obj map[string]interface{}, path ...string) interface{} {
	v, _, _ := unstructured.NestedFieldNoCopy(obj, path...)
	return v
}

func condFalse(conds []map[string]interface{}, t string) bool {
	for _, c := range conds {
		if strOf(c, "type") == t && strings.EqualFold(strOf(c, "status"), "False") {
			return true
		}
	}
	return false
}

func condParams(conds []map[string]interface{}, t string) map[string]string {
	for _, c := range conds {
		if strOf(c, "type") == t {
			return map[string]string{"reason": strOf(c, "reason"), "message": strOf(c, "message")}
		}
	}
	return nil
}

func addListenerNote(res *NetworkPathResult, n PathNote) {
	for _, h := range res.Notes {
		if h.Code == n.Code && h.Params["gateway"] == n.Params["gateway"] && h.Params["listener"] == n.Params["listener"] {
			return
		}
	}
	res.Notes = append(res.Notes, n)
}

func addNoteOnce(res *NetworkPathResult, n PathNote) {
	for _, h := range res.Notes {
		if h.Code == n.Code && h.Params["route"] == n.Params["route"] {
			return
		}
	}
	res.Notes = append(res.Notes, n)
}

// routeRefsUnresolved gives the reason when the controller reports ResolvedRefs false for this parent. It does not end
// the path: Gateway API sends only the traffic of the invalid backend to a 500, so each backend leg is decided on its own.
func routeRefsUnresolved(route *unstructured.Unstructured, gwNS, gwName, section string) map[string]string {
	for _, ps := range mapsOf(nestedList(route.Object, "status", "parents")) {
		pr, _ := ps["parentRef"].(map[string]interface{})
		if strOf(pr, "name") != gwName || parentNS(pr, route.GetNamespace()) != gwNS || (section != "" && strOf(pr, "sectionName") != "" && strOf(pr, "sectionName") != section) {
			continue
		}
		conds := mapsOf(ps["conditions"])
		if condFalse(conds, "ResolvedRefs") {
			return condParams(conds, "ResolvedRefs")
		}
	}
	return nil
}

// routeParentStatus reads the route's status.parents entry of this Gateway: Accepted false breaks the path; no entry at
// all means the controller has not reported (unknown). ResolvedRefs false is routeRefsUnresolved's.
func routeParentStatus(route *unstructured.Unstructured, gwNS, gwName, section string) (string, map[string]string) {
	found := false
	for _, ps := range mapsOf(nestedList(route.Object, "status", "parents")) {
		pr, _ := ps["parentRef"].(map[string]interface{})
		if strOf(pr, "name") != gwName || parentNS(pr, route.GetNamespace()) != gwNS || (section != "" && strOf(pr, "sectionName") != "" && strOf(pr, "sectionName") != section) {
			continue
		}
		found = true
		conds := mapsOf(ps["conditions"])
		if condFalse(conds, "Accepted") {
			return "route_not_accepted", condParams(conds, "Accepted")
		}
	}
	if !found {
		return "route_status_missing", nil
	}
	return "", nil
}

// listenerAllows applies allowedRoutes: kinds (default by the route's kind) and namespaces (Same by default). known is
// false when a Selector cannot be applied because the route namespace's labels are not readable by the caller.
func (r *pathReader) listenerAllows(ctx context.Context, l map[string]interface{}, routeKind, routeNS, gwNS string) (allowed, known bool, err error) {
	ar, _ := l["allowedRoutes"].(map[string]interface{})
	if kinds := mapsOf(ar["kinds"]); len(kinds) > 0 {
		okKind := false
		for _, k := range kinds {
			if strOf(k, "kind") == routeKind {
				okKind = true
			}
		}
		if !okKind {
			return false, true, nil
		}
	}
	nsr, _ := ar["namespaces"].(map[string]interface{})
	switch strOf(nsr, "from") {
	case "All":
		return true, true, nil
	case "Selector":
		sel, _ := nsr["selector"].(map[string]interface{})
		var ls metav1.LabelSelector
		if err := runtime.DefaultUnstructuredConverter.FromUnstructured(sel, &ls); err != nil {
			return false, true, nil
		}
		parsed, err := metav1.LabelSelectorAsSelector(&ls)
		if err != nil {
			return false, true, nil
		}
		lab, labelsKnown := r.np.namespaceLabels(ctx, routeNS, r.nsLabel)
		if !labelsKnown {
			return false, false, nil
		}
		return parsed.Matches(labels.Set(lab)), true, nil
	default:
		return routeNS == gwNS, true, nil
	}
}

// anyHostOverlap: some route hostname and the listener hostname can name the same host ("*.a.com" covers "x.a.com").
func anyHostOverlap(listener string, routeHosts []string) bool {
	for _, h := range routeHosts {
		if hostsOverlap(listener, h) {
			return true
		}
	}
	return false
}

func hostsOverlap(a, b string) bool {
	wa, wb := strings.HasPrefix(a, "*."), strings.HasPrefix(b, "*.")
	switch {
	case wa && wb:
		return strings.HasSuffix(a[1:], b[1:]) || strings.HasSuffix(b[1:], a[1:])
	case wa:
		return strings.HasSuffix(b, a[1:])
	case wb:
		return strings.HasSuffix(a, b[1:])
	}
	return a == b
}
