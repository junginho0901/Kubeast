package k8s

import (
	"context"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/routecheck"
)

var (
	routeCheckServices       = schema.GroupVersionResource{Version: "v1", Resource: "services"}
	routeCheckIngresses      = schema.GroupVersionResource{Group: "networking.k8s.io", Version: "v1", Resource: "ingresses"}
	routeCheckIngressClasses = schema.GroupVersionResource{Group: "networking.k8s.io", Version: "v1", Resource: "ingressclasses"}
	routeCheckWorkloads      = []schema.GroupVersionResource{
		{Group: "apps", Version: "v1", Resource: "deployments"},
		{Group: "apps", Version: "v1", Resource: "statefulsets"},
		{Group: "apps", Version: "v1", Resource: "daemonsets"},
	}
)

// RouteCheck is the guided checks' route step: the chain from a workload's Services to the HTTPRoutes, Ingresses,
// Gateways and classes that send traffic to it, read once as the person who pressed the step. It reads Services,
// HTTPRoutes, Ingresses and IngressClasses of the namespace as lists, the workload (at most one read per kind until it
// is found) and at most routecheck.MaxGateways Gateways of that namespace and routecheck.MaxClasses GatewayClasses by
// name. A kind the person may not read, or the cluster does not serve, is a note and the rest still answers.
func (s *Service) RouteCheck(ctx context.Context, namespace, workload string) (routecheck.Result, error) {
	reads := 0
	var notes []routecheck.Finding
	in := routecheck.Input{Namespace: namespace, Workload: workload, Gateways: map[string]*unstructured.Unstructured{}, GatewayClasses: map[string]*unstructured.Unstructured{}}

	// list reads one kind; ok is false when it was not read, and a refusal or a missing kind is a note, any other failure the answer's
	list := func(gvr schema.GroupVersionResource, label string) (*unstructured.UnstructuredList, bool, error) {
		reads++
		l, err := s.ListResources(ctx, gvr, namespace, metav1.ListOptions{})
		switch {
		case err == nil:
			return l, true, nil
		case apierrors.IsForbidden(err):
			notes = append(notes, routecheck.Finding{Code: "read.forbidden", Severity: routecheck.Note, Kind: label})
			return nil, false, nil
		case apierrors.IsNotFound(err):
			notes = append(notes, routecheck.Finding{Code: "read.not-served", Severity: routecheck.Note, Kind: label})
			return nil, false, nil
		}
		return nil, false, err
	}
	ptrs := func(l *unstructured.UnstructuredList) []*unstructured.Unstructured {
		out := make([]*unstructured.Unstructured, 0, len(l.Items))
		for i := range l.Items {
			out = append(out, &l.Items[i])
		}
		return out
	}

	svcs, ok, err := list(routeCheckServices, "Service")
	if err != nil {
		return routecheck.Result{}, err
	}
	if ok {
		in.Services = ptrs(svcs)
	} else {
		in.ServicesUnread = true
	}

	// the workload's Pod labels: the first of Deployment, StatefulSet, DaemonSet of that name
	for _, gvr := range routeCheckWorkloads {
		reads++
		obj, err := s.GetResource(ctx, gvr, namespace, workload)
		if apierrors.IsNotFound(err) {
			continue
		}
		if apierrors.IsForbidden(err) {
			notes = append(notes, routecheck.Finding{Code: "read.forbidden", Severity: routecheck.Note, Kind: gvr.Resource})
			break
		}
		if err != nil {
			return routecheck.Result{}, err
		}
		in.PodLabels, _, _ = unstructured.NestedStringMap(obj.Object, "spec", "template", "metadata", "labels")
		break
	}
	if in.PodLabels == nil {
		notes = append(notes, routecheck.Finding{Code: "workload.labels-unknown", Severity: routecheck.Note, Name: workload})
	}

	if _, served := s.resolveGVR(ctx, gatewayAPIGroup, "httproutes"); served {
		if l, ok, err := list(s.gatewayGVR(ctx, "httproutes"), "HTTPRoute"); err != nil {
			return routecheck.Result{}, err
		} else if ok {
			in.Routes = ptrs(l)
		}
	} else {
		notes = append(notes, routecheck.Finding{Code: "gateway-api.absent", Severity: routecheck.Note})
	}

	ings, ok, err := list(routeCheckIngresses, "Ingress")
	if err != nil {
		return routecheck.Result{}, err
	}
	if ok {
		in.Ingresses = ptrs(ings)
	}

	own := routecheck.OwnServices(workload, in.Services, in.PodLabels)
	routes := routecheck.RoutesFor(namespace, own, in.Routes)
	selected := routecheck.IngressesFor(own, in.Ingresses)

	// the IngressClasses are read only when an Ingress of the workload could be judged by them
	if len(selected) > 0 {
		reads++
		l, err := s.ListResources(ctx, routeCheckIngressClasses, "", metav1.ListOptions{})
		switch {
		case err == nil:
			in.IngressClasses, in.ClassesRead = ptrs(l), true
		case apierrors.IsForbidden(err):
			notes = append(notes, routecheck.Finding{Code: "read.forbidden", Severity: routecheck.Note, Kind: "IngressClass"})
		case apierrors.IsNotFound(err):
			notes = append(notes, routecheck.Finding{Code: "read.not-served", Severity: routecheck.Note, Kind: "IngressClass"})
		default:
			return routecheck.Result{}, err
		}
	}

	// the Gateways the routes hang on, of this namespace only: a Gateway of another namespace is outside what was asked
	names, _ := routecheck.ParentGateways(namespace, routes)
	gwGVR := s.gatewayGVR(ctx, "gateways")
	for i, name := range names {
		if i >= routecheck.MaxGateways {
			notes = append(notes, routecheck.Finding{Code: "gateway.more-not-read", Severity: routecheck.Note})
			names = names[:routecheck.MaxGateways]
			break
		}
		reads++
		obj, err := s.GetResource(ctx, gwGVR, namespace, name)
		switch {
		case err == nil:
			in.Gateways[name] = obj
		case apierrors.IsNotFound(err):
			in.Gateways[name] = nil
		case apierrors.IsForbidden(err):
			notes = append(notes, routecheck.Finding{Code: "read.forbidden", Severity: routecheck.Note, Kind: "Gateway"})
		default:
			return routecheck.Result{}, err
		}
	}
	classGVR := s.gatewayGVR(ctx, "gatewayclasses")
	for i, name := range routecheck.ClassNames(in.Gateways, names) {
		if i >= routecheck.MaxClasses {
			notes = append(notes, routecheck.Finding{Code: "gatewayclass.more-not-read", Severity: routecheck.Note})
			break
		}
		reads++
		obj, err := s.GetResource(ctx, classGVR, "", name)
		switch {
		case err == nil:
			in.GatewayClasses[name] = obj
		case apierrors.IsNotFound(err):
			in.GatewayClasses[name] = nil
		case apierrors.IsForbidden(err):
			notes = append(notes, routecheck.Finding{Code: "read.forbidden", Severity: routecheck.Note, Kind: "GatewayClass"})
		default:
			return routecheck.Result{}, err
		}
	}

	res := routecheck.Check(in, notes)
	res.Reads = reads
	return res, nil
}
