package k8s

import (
	"context"
	"fmt"
	"slices"
	"sort"

	corev1 "k8s.io/api/core/v1"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// A Service with no ready endpoint, in the issue check when it is asked (IssuesOptions.ServiceEndpoints, which the AI
// tool asks with ai.quietChanges): its selector matches no pod, or no ready one, so requests to it find nowhere to go —
// what a workload scaled to 0 leaves, with no pod and so no pod issue. The pods are those the check pages through anyway;
// the Services come from the overview informers, which keep each one's selector with ai.quietChanges, for a caller the
// cluster lets list them. Without that shared cache the check is not run and a Collector row says why: it never lists
// the Services itself. A pod is a ready endpoint as the EndpointSlice controller counts it: not being deleted and Ready,
// or any matching pod for a Service that publishes not-ready addresses.

// quietChangesKeepSelectors: with ai.quietChanges the overview informers keep each Service's selector, type and
// publishNotReadyAddresses (stripForOverview), a few labels a Service.
func quietChangesKeepSelectors() bool { return pkgconfig.EnvSwitch("AI_QUIET_CHANGES") }

// stripService is the Service the overview informers keep.
func stripService(o *corev1.Service) *corev1.Service {
	out := &corev1.Service{ObjectMeta: keyMeta(o.ObjectMeta)}
	if quietChangesKeepSelectors() {
		out.Spec = corev1.ServiceSpec{Selector: o.Spec.Selector, Type: o.Spec.Type, PublishNotReadyAddresses: o.Spec.PublishNotReadyAddresses}
	}
	return out
}

// selectedService is a Service with a selector and what the pods read say of it.
type selectedService struct {
	namespace, name string
	selector        map[string]string
	notReadyToo     bool
	pods, ready     int
}

// endpointCheck holds the Services of the namespaces read, by namespace, and counts the pods each selects.
type endpointCheck struct {
	byNamespace map[string][]*selectedService
}

func newEndpointCheck(services []*corev1.Service) *endpointCheck {
	e := &endpointCheck{byNamespace: map[string][]*selectedService{}}
	for _, svc := range services {
		if len(svc.Spec.Selector) == 0 || svc.Spec.Type == corev1.ServiceTypeExternalName {
			continue // its endpoints are someone else's, or it sends elsewhere
		}
		e.byNamespace[svc.Namespace] = append(e.byNamespace[svc.Namespace], &selectedService{
			namespace: svc.Namespace, name: svc.Name, selector: svc.Spec.Selector, notReadyToo: svc.Spec.PublishNotReadyAddresses,
		})
	}
	return e
}

// pod counts p for each Service of its namespace whose selector it matches. A pod that ended is no endpoint.
func (e *endpointCheck) pod(p *corev1.Pod) {
	if e == nil || p.Status.Phase == corev1.PodSucceeded || p.Status.Phase == corev1.PodFailed {
		return
	}
	for _, svc := range e.byNamespace[p.Namespace] {
		if !selects(svc.selector, p.Labels) {
			continue
		}
		svc.pods++
		if svc.notReadyToo || readyEndpoint(p) {
			svc.ready++
		}
	}
}

func selects(selector, labels map[string]string) bool {
	for k, v := range selector {
		if got, ok := labels[k]; !ok || got != v {
			return false
		}
	}
	return true
}

// readyEndpoint: not being deleted and Ready, as the EndpointSlice controller marks an endpoint ready.
func readyEndpoint(p *corev1.Pod) bool {
	if p.DeletionTimestamp != nil {
		return false
	}
	for _, c := range p.Status.Conditions {
		if c.Type == corev1.PodReady {
			return c.Status == corev1.ConditionTrue
		}
	}
	return false
}

// issues are the Services with no ready endpoint, in namespace and name order; those of a namespace whose pods could not
// be read are not judged.
func (e *endpointCheck) issues(unread []string) []Issue {
	if e == nil {
		return nil
	}
	var out []Issue
	for ns, services := range e.byNamespace {
		if slices.Contains(unread, ns) {
			continue
		}
		for _, svc := range services {
			if svc.ready > 0 {
				continue
			}
			message := "its selector matches no pod, so requests to it find no endpoint"
			if svc.pods > 0 {
				message = fmt.Sprintf("%d pods match its selector and none is ready, so requests to it find no ready endpoint", svc.pods)
			}
			out = append(out, Issue{ID: issueID("Service", ns, svc.name), Kind: "Service", Namespace: ns, Name: svc.name,
				Severity: severityWarning, Reason: "NoReadyEndpoints", Message: message})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Namespace != out[j].Namespace {
			return out[i].Namespace < out[j].Namespace
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// endpointsNotChecked is the issue check's row for an endpoint check that was not run, and why: no read is made for it.
func endpointsNotChecked(why string) Issue {
	return Issue{ID: "Collector/service_endpoints", Kind: "Collector", Name: "service_endpoints", Severity: severityInfo, Reason: "NotChecked",
		Message: "Services with no ready endpoint were not checked: the check reads the Services from Kubeast's shared cache only, and " + why}
}

// servicesForEndpoints are the Services of namespace ("" for every one the caller reads) from the overview informers,
// when they keep selectors, have synced and the cluster lets the caller list Services wherever the check reads (asked
// through mayList, remembered podAccessTTL). It starts no informer and lists nothing: otherwise it says why the check is
// not run.
func (s *Service) servicesForEndpoints(ctx context.Context, namespace string) ([]*corev1.Service, string) {
	if !quietChangesKeepSelectors() {
		return nil, "the shared cache keeps no Service selectors (ai.quietChanges is off for k8s-service)"
	}
	b := s.bundleForCtx(ctx)
	if b == nil {
		return nil, "the cluster is not loaded"
	}
	ci := b.syncedInformers()
	if ci == nil {
		return nil, "the shared cache is not running for this cluster now (it runs while a screen such as the Pods list or the dashboard is open)"
	}
	scope := scopeFromCtx(ctx)
	namespaces := []string{namespace}
	if namespace == "" && len(scope) > 0 {
		namespaces = scope
	}
	for _, ns := range namespaces {
		ok, err := s.mayList(ctx, b, "services", ns)
		if err != nil {
			return nil, "whether the cluster lets you list Services could not be asked: " + response.Public(err)
		}
		if !ok {
			return nil, "the cluster does not let you list Services there"
		}
	}
	accesstrail.Cached(ctx, "services (watched as "+overviewCacheUser+")")
	var out []*corev1.Service
	for _, obj := range ci.services.List() {
		svc, ok := obj.(*corev1.Service)
		if !ok || (namespace != "" && svc.Namespace != namespace) || (namespace == "" && len(scope) > 0 && !slices.Contains(scope, svc.Namespace)) {
			continue
		}
		out = append(out, svc)
	}
	return out, ""
}
