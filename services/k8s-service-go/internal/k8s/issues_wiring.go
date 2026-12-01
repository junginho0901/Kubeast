package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"sort"
	"strings"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/pkg/response"
	"github.com/junginho0901/kubeast/services/pkg/wiring"
)

// Service wiring, in the issue check when it is asked (IssuesOptions.ServiceWiring, which the AI tools ask with
// ai.causeDiscovery): a Service whose selector matches the pods of two apps or more (MixedBackends), one of whose ports
// sends to a container port some of those pods do not declare (TargetPortNotExposed), or whose selector is not the one
// last applied with kubectl and matches other pods than that one did (SelectorNotAsApplied). The pods are those the check
// pages through anyway; the Services are listed once as the caller, a page at a time, each of a limited grant's
// namespaces in turn, keeping only the selector, the ports and the selector last applied. services/pkg/wiring says when
// two pods are of one app. A list that fails is a Collector row service_wiring saying why, and a namespace whose pods
// were not read is not judged.

// The reasons of the rows this check gives.
const (
	ReasonMixedBackends        = "MixedBackends"
	ReasonTargetPortNotExposed = "TargetPortNotExposed"
	ReasonSelectorNotAsApplied = "SelectorNotAsApplied"
)

// wiringPodsMax is how many of the pods one Service selects are kept to judge it.
const wiringPodsMax = 1000

// wiredService is what the check keeps of a Service and of the pods its selector, and the one last applied, match.
type wiredService struct {
	namespace, name   string
	selector, applied map[string]string
	ports             []wiring.ServicePort
	pods, appliedPods []wiring.Pod
	more              int
	// notReadyToo: it publishes not-ready addresses, so every pod it selects is an endpoint (IssuesShape reads it).
	notReadyToo bool
}

// wiringCheck holds the Services read, by namespace.
type wiringCheck struct {
	byNamespace map[string][]*wiredService
}

// servicesForWiring lists the Services of namespace ("" for every one the caller reads) as the caller.
func (s *Service) servicesForWiring(ctx context.Context, namespace string) ([]*wiredService, error) {
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return nil, errNotLoaded
	}
	list := func(ns string) ([]*wiredService, error) {
		var out []*wiredService
		err := eachPage(ctx, metav1.ListOptions{Limit: podListChunk}, func(lo metav1.ListOptions) (*corev1.ServiceList, error) {
			return cs.CoreV1().Services(ns).List(ctx, lo)
		}, func(l *corev1.ServiceList) {
			for i := range l.Items {
				if w := wiredServiceOf(&l.Items[i]); w != nil {
					out = append(out, w)
				}
			}
		})
		return out, err
	}
	if namespace != "" {
		return list(namespace)
	}
	if scope := scopeFromCtx(ctx); len(scope) > 0 {
		return fanOutNamespaces(scope, list)
	}
	return list("")
}

// wiredServiceOf keeps what the check reads of a Service with a selector; nil for one without, or an ExternalName.
func wiredServiceOf(svc *corev1.Service) *wiredService {
	if len(svc.Spec.Selector) == 0 || svc.Spec.Type == corev1.ServiceTypeExternalName {
		return nil
	}
	w := &wiredService{namespace: svc.Namespace, name: svc.Name, selector: svc.Spec.Selector, notReadyToo: svc.Spec.PublishNotReadyAddresses}
	for _, p := range svc.Spec.Ports {
		sp := wiring.ServicePort{Name: p.Name, Port: p.Port}
		switch {
		case p.TargetPort.StrVal != "":
			sp.TargetName = p.TargetPort.StrVal
		case p.TargetPort.IntVal != 0:
			sp.TargetNumber = p.TargetPort.IntVal
		default:
			sp.TargetNumber = p.Port
		}
		w.ports = append(w.ports, sp)
	}
	if applied := appliedSelector(svc.Annotations[lastAppliedAnnotation]); len(applied) > 0 && !sameSelector(applied, svc.Spec.Selector) {
		w.applied = applied
	}
	return w
}

// appliedSelector is the selector of what kubectl apply last applied, nil when it holds none or cannot be read.
func appliedSelector(lastApplied string) map[string]string {
	if lastApplied == "" {
		return nil
	}
	var applied struct {
		Spec struct {
			Selector map[string]string `json:"selector"`
		} `json:"spec"`
	}
	if json.Unmarshal([]byte(lastApplied), &applied) != nil {
		return nil
	}
	return applied.Spec.Selector
}

func sameSelector(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if got, ok := b[k]; !ok || got != v {
			return false
		}
	}
	return true
}

func newWiringCheck(services []*wiredService) *wiringCheck {
	w := &wiringCheck{byNamespace: map[string][]*wiredService{}}
	for _, svc := range services {
		w.byNamespace[svc.namespace] = append(w.byNamespace[svc.namespace], svc)
	}
	return w
}

// pod keeps p for each Service of its namespace whose selector, or selector last applied, matches it. A pod that ended
// is not one of them.
func (w *wiringCheck) pod(p *corev1.Pod) {
	if w == nil || p.Status.Phase == corev1.PodSucceeded || p.Status.Phase == corev1.PodFailed {
		return
	}
	var kept *wiring.Pod
	of := func() wiring.Pod {
		if kept == nil {
			wp := wiringPodOf(p)
			kept = &wp
		}
		return *kept
	}
	for _, svc := range w.byNamespace[p.Namespace] {
		if wiring.Selects(svc.selector, p.Labels) {
			if len(svc.pods) < wiringPodsMax {
				svc.pods = append(svc.pods, of())
			} else {
				svc.more++
			}
		}
		if svc.applied != nil && wiring.Selects(svc.applied, p.Labels) && len(svc.appliedPods) < wiringPodsMax {
			svc.appliedPods = append(svc.appliedPods, of())
		}
	}
}

// wiringPodOf is what services/pkg/wiring reads of a pod: its app labels, the workload that made it, whether it is a ready
// endpoint, the ports its containers (and sidecar init containers) declare and its first container's program.
func wiringPodOf(p *corev1.Pod) wiring.Pod {
	out := wiring.Pod{Name: p.Name, Instance: p.Labels[wiring.LabelInstance], AppName: p.Labels[wiring.LabelName], Ready: readyEndpoint(p)}
	if id := workloadIssueID(p); id != "" {
		if parts := strings.SplitN(id, "/", 3); len(parts) == 3 {
			out.Workload = parts[0] + "/" + parts[2]
		}
	}
	ports := func(c corev1.Container) {
		for _, cp := range c.Ports {
			out.Ports = append(out.Ports, wiring.ContainerPort{Name: cp.Name, Port: cp.ContainerPort})
		}
	}
	for _, c := range p.Spec.Containers {
		ports(c)
	}
	for _, c := range p.Spec.InitContainers {
		if c.RestartPolicy != nil && *c.RestartPolicy == corev1.ContainerRestartPolicyAlways {
			ports(c)
		}
	}
	if len(p.Spec.Containers) > 0 {
		c := p.Spec.Containers[0]
		out.Program = wiring.ProgramOf(c.Image, c.Command, c.Args)
	}
	return out
}

// issues are the rows of the Services read, in namespace, name and reason order.
func (w *wiringCheck) issues(unread []string) []Issue {
	if w == nil {
		return nil
	}
	var out []Issue
	for ns, services := range w.byNamespace {
		if slices.Contains(unread, ns) {
			continue
		}
		for _, svc := range services {
			out = append(out, svc.issues()...)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Namespace != out[j].Namespace {
			return out[i].Namespace < out[j].Namespace
		}
		if out[i].Name != out[j].Name {
			return out[i].Name < out[j].Name
		}
		return out[i].ID < out[j].ID
	})
	return out
}

func (svc *wiredService) issues() []Issue {
	row := func(reason, suffix, message string) Issue {
		id := issueID("Service", svc.namespace, svc.name) + "/" + reason + suffix
		return Issue{ID: id, Kind: "Service", Namespace: svc.namespace, Name: svc.name, Severity: severityWarning, Reason: reason, Message: message}
	}
	more := ""
	if svc.more > 0 {
		more = fmt.Sprintf(" (judged on the first %d pods read; %d more match)", len(svc.pods), svc.more)
	}
	var out []Issue
	res := wiring.Check(svc.pods, svc.ports)
	if res.Mixed() {
		out = append(out, row(ReasonMixedBackends, "", wiring.MixedMessage(svc.selector, res.Apps)+more))
	}
	for _, g := range res.PortGaps {
		out = append(out, row(ReasonTargetPortNotExposed, fmt.Sprintf("/%d", g.Port.Port), wiring.GapMessage(g, len(svc.pods))+more))
	}
	if svc.applied != nil && !samePods(svc.pods, svc.appliedPods) {
		out = append(out, row(ReasonSelectorNotAsApplied, "", wiring.ChangedMessage(svc.selector, svc.applied, res.Apps, wiring.Apps(svc.appliedPods))))
	}
	return out
}

func samePods(a, b []wiring.Pod) bool {
	if len(a) != len(b) {
		return false
	}
	names := make(map[string]bool, len(a))
	for _, p := range a {
		names[p.Name] = true
	}
	for _, p := range b {
		if !names[p.Name] {
			return false
		}
	}
	return true
}

// wiringNotChecked is the issue check's row for a wiring check whose Services could not be listed, and why.
func wiringNotChecked(err error) Issue {
	return Issue{ID: "Collector/service_wiring", Kind: "Collector", Name: "service_wiring", Severity: severityInfo, Reason: "NotChecked",
		Message: "The Services' wiring (pods of several apps, target ports, selectors not as applied) was not checked: the Services could not be listed: " + response.Public(err)}
}
