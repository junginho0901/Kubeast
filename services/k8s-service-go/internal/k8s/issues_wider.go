package k8s

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"

	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// The wider issue check (IssuesOptions.Wider, ISSUES_WIDER, features.issuesWider; off by default): what the check
// adds when it is on, each read when the check is asked and held only while it runs — no watch and no kept cache.
//
//   - why a pod is not scheduled, in the reason of its row (schedulingWhy, from the PodScheduled condition);
//   - MissingReference rows: a ConfigMap, Secret, ServiceAccount or claim a stuck pod names that does not exist, an
//     HPA whose target Deployment or StatefulSet does not exist, an Ingress whose backend Service does not exist;
//   - rows for the operators' own conditions (Certificate, Argo CD Application, Gateway, HTTPRoute, KEDA
//     ScaledObject) where their API is served;
//   - a topic on every row (issueTopic), for the screen and the AI to group by.

// IssuesWiderOn is the switch (ISSUES_WIDER).
func IssuesWiderOn() bool { return pkgconfig.EnvSwitch("ISSUES_WIDER") }

const (
	TopicScheduling = "scheduling"
	TopicMissingRef = "missing_ref"
	TopicCondition  = "condition"
	TopicStorage    = "storage"
	TopicNode       = "node"
	TopicScaling    = "autoscaling"
	TopicWorkload   = "workload"

	kindMissingReference = "MissingReference"

	// widerMaxNamespaces bounds the namespaces a reference check lists in; widerMaxPods the pods one row names.
	widerMaxNamespaces = 30
	widerMaxPods       = 3
	// widerMaxObjects bounds the objects of one operator kind that are read.
	widerMaxObjects = 2000
)

// errWiderEnough ends a page read of one operator kind that has reached widerMaxObjects: no more pages are asked.
var errWiderEnough = errors.New("enough objects read")

// issueTopic is the topic of a row that has none: what it is about, for grouping.
func issueTopic(is Issue) string {
	switch is.Kind {
	case "Node":
		return TopicNode
	case "PersistentVolumeClaim":
		return TopicStorage
	case "HorizontalPodAutoscaler":
		return TopicScaling
	case "Collector":
		return ""
	}
	return TopicWorkload
}

func assignTopics(issues []Issue) {
	for i := range issues {
		if issues[i].Topic == "" {
			issues[i].Topic = issueTopic(issues[i])
		}
	}
}

// --- scheduling ---

var (
	unschedulableCounts = regexp.MustCompile(`^0/(\d+) nodes are available: (.*)$`)
	leadingCount        = regexp.MustCompile(`^(\d+) `)
	insufficientOf      = regexp.MustCompile(`Insufficient (\S+?)[.,]?(?:\s|$)`)
	preemptionTail      = regexp.MustCompile(`\.? ?(preemption|No preemption).*$`)
)

// schedulingClasses are the scheduler's reasons by what a person does about them, in the order they are tested.
var schedulingClasses = []struct{ contains, class string }{
	{"Insufficient cpu", "not enough CPU"},
	{"Insufficient memory", "not enough memory"},
	{"Insufficient ephemeral-storage", "not enough ephemeral storage"},
	{"Too many pods", "node pod limit reached"},
	{"Insufficient pods", "node pod limit reached"},
	{"Insufficient nvidia.com/gpu", "not enough GPUs"},
	{"Insufficient", "not enough of a requested resource"},
	{"untolerated taint", "taints the pod does not tolerate"},
	{"node affinity/selector", "node selector or affinity does not match"},
	{"didn't match Pod's node affinity", "node selector or affinity does not match"},
	{"volume node affinity", "volume is bound to other nodes"},
	{"PersistentVolume's node affinity", "volume is bound to other nodes"},
	{"available persistent volumes to bind", "no available volume to bind"},
	{"enough free storage", "not enough free storage"},
	{"no available volume zone", "volume zone does not match"},
	{"max volume count", "node volume limit reached"},
	{"unbound immediate PersistentVolumeClaims", "claim not bound"},
	{"existing pods anti-affinity", "anti-affinity rules of pods already there"},
	{"pod anti-affinity", "pod anti-affinity rules"},
	{"pod affinity", "pod affinity rules"},
	{"topology spread", "topology spread constraints"},
	{"free ports", "host port in use"},
	{"unschedulable", "node cordoned"},
}

// schedulingWhy reads the scheduler's message ("0/5 nodes are available: 2 Insufficient cpu, ...") into what stops
// the pod and on how many nodes: "not enough CPU (3 of 5 nodes); taints the pod does not tolerate (2 of 5)". It
// returns "" for a message none of whose parts it reads, which the row then keeps as it was; a part it does not read
// beside parts it does stays in the text as the scheduler wrote it (its leading count taken off). A part with no count
// (a PreFilter reason, which holds for every node) counts all N nodes. A node counted under two reasons is counted
// under both, as the scheduler lists them. The parts are those of kube-scheduler v1.37 (README "Scheduler messages").
func schedulingWhy(message string) string {
	m := unschedulableCounts.FindStringSubmatch(strings.TrimSpace(message))
	if m == nil {
		return ""
	}
	total := m[1]
	allNodes, _ := strconv.Atoi(total)
	counts := map[string]int{}
	var order []string
	known := false
	for _, seg := range splitSchedulerReasons(preemptionTail.ReplaceAllString(m[2], "")) {
		n := allNodes
		if c := leadingCount.FindStringSubmatch(seg); c != nil {
			n, _ = strconv.Atoi(c[1])
		}
		class := ""
		for _, k := range schedulingClasses {
			if strings.Contains(seg, k.contains) {
				class = k.class
				known = true
				break
			}
		}
		if class == "not enough of a requested resource" {
			// each such resource is its own reason: the same nodes lacking a and lacking b are two counts, not one
			if m := insufficientOf.FindStringSubmatch(seg); m != nil {
				class = "not enough " + m[1]
			}
		}
		if class == "" {
			class = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(leadingCount.ReplaceAllString(seg, "")), "."))
			if class == "" {
				continue
			}
		}
		if _, seen := counts[class]; !seen {
			order = append(order, class)
		}
		counts[class] += n
		// reasons of one class (two missing resources) add up on the same nodes: never more than the nodes there are
		if counts[class] > allNodes {
			counts[class] = allNodes
		}
	}
	if !known {
		return ""
	}
	sort.SliceStable(order, func(i, j int) bool { return counts[order[i]] > counts[order[j]] })
	parts := make([]string, len(order))
	for i, class := range order {
		parts[i] = fmt.Sprintf("%s (%d of %s nodes)", class, counts[class], total)
	}
	return strings.Join(parts, "; ")
}

// splitSchedulerReasons splits on the commas between reasons, not those inside or between a taint's braces.
func splitSchedulerReasons(s string) []string {
	var out []string
	depth, start := 0, 0
	for i, r := range s {
		switch r {
		case '{':
			depth++
		case '}':
			depth--
		case ',':
			// a taint listed after another ("{a: b}, {c: d}") belongs to the same reason
			if depth == 0 && !strings.HasPrefix(strings.TrimSpace(s[i+1:]), "{") {
				out = append(out, strings.TrimSpace(s[start:i]))
				start = i + 1
			}
		}
	}
	return append(out, strings.TrimSpace(s[start:]))
}

// schedulingNotes keeps, as the pods pass, the message of each pod the scheduler could not place.
type schedulingNotes struct {
	mu    sync.Mutex
	byPod map[string]string
}

func (n *schedulingNotes) pod(p *corev1.Pod) {
	if n == nil || p.Status.Phase != corev1.PodPending {
		return
	}
	for _, c := range p.Status.Conditions {
		if c.Type == corev1.PodScheduled && c.Status == corev1.ConditionFalse && c.Reason == corev1.PodReasonUnschedulable {
			n.mu.Lock()
			if n.byPod == nil {
				n.byPod = map[string]string{}
			}
			n.byPod[issueID("Pod", p.Namespace, p.Name)] = c.Message
			n.mu.Unlock()
		}
	}
}

// apply puts the why in front of the reason of each pod row it knows and marks the topic.
func (n *schedulingNotes) apply(issues []Issue) {
	if n == nil {
		return
	}
	for i := range issues {
		msg, ok := n.byPod[issues[i].ID]
		if !ok {
			continue
		}
		issues[i].Topic = TopicScheduling
		if why := schedulingWhy(msg); why != "" {
			issues[i].Reason = "Unschedulable: " + why
		} else if issues[i].Reason == "" {
			issues[i].Reason = "Unschedulable"
		}
		if issues[i].Message == "" {
			issues[i].Message = msg
		}
	}
}

// --- missing references ---

// refKinds are the kinds a pod can name, with the resource each is listed as.
var refResources = map[string]string{
	"ConfigMap":             "configmaps",
	"Secret":                "secrets",
	"ServiceAccount":        "serviceaccounts",
	"PersistentVolumeClaim": "persistentvolumeclaims",
}

// wantedRefs holds what the stuck pods name: namespace → kind → name → the pods naming it.
type wantedRefs struct {
	mu sync.Mutex
	by map[string]map[string]map[string][]string
}

func newWantedRefs() *wantedRefs { return &wantedRefs{by: map[string]map[string]map[string][]string{}} }

var stuckWaitingReasons = map[string]bool{"CreateContainerConfigError": true, "ContainerCreating": true, "ImagePullBackOff": true, "ErrImagePull": true}

// stuckPod: a pod that has not started — Pending, or waiting on one of the reasons that name something missing.
func stuckPod(p *corev1.Pod) bool {
	if p.Status.Phase == corev1.PodPending {
		return true
	}
	if p.Status.Phase != corev1.PodRunning {
		return false
	}
	for _, c := range append(append([]corev1.ContainerStatus{}, p.Status.InitContainerStatuses...), p.Status.ContainerStatuses...) {
		if c.State.Waiting != nil && stuckWaitingReasons[c.State.Waiting.Reason] {
			return true
		}
	}
	return false
}

// pullFailed: a container of the pod waits on a failed image pull.
func pullFailed(p *corev1.Pod) bool {
	for _, c := range append(append([]corev1.ContainerStatus{}, p.Status.InitContainerStatuses...), p.Status.ContainerStatuses...) {
		if w := c.State.Waiting; w != nil && (w.Reason == "ImagePullBackOff" || w.Reason == "ErrImagePull") {
			return true
		}
	}
	return false
}

func (w *wantedRefs) add(p *corev1.Pod, kind, name string) {
	if name == "" {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	kinds := w.by[p.Namespace]
	if kinds == nil {
		kinds = map[string]map[string][]string{}
		w.by[p.Namespace] = kinds
	}
	names := kinds[kind]
	if names == nil {
		names = map[string][]string{}
		kinds[kind] = names
	}
	if pods := names[name]; len(pods) == 0 || pods[len(pods)-1] != p.Name {
		names[name] = append(pods, p.Name)
	}
}

// pod records what a stuck pod's spec names and does not mark optional.
func (w *wantedRefs) pod(p *corev1.Pod) {
	if w == nil || !stuckPod(p) {
		return
	}
	optional := func(b *bool) bool { return b != nil && *b }
	for _, v := range p.Spec.Volumes {
		switch {
		case v.ConfigMap != nil && !optional(v.ConfigMap.Optional):
			w.add(p, "ConfigMap", v.ConfigMap.Name)
		case v.Secret != nil && !optional(v.Secret.Optional):
			w.add(p, "Secret", v.Secret.SecretName)
		case v.PersistentVolumeClaim != nil:
			w.add(p, "PersistentVolumeClaim", v.PersistentVolumeClaim.ClaimName)
		case v.Projected != nil:
			for _, src := range v.Projected.Sources {
				if src.ConfigMap != nil && !optional(src.ConfigMap.Optional) {
					w.add(p, "ConfigMap", src.ConfigMap.Name)
				}
				if src.Secret != nil && !optional(src.Secret.Optional) {
					w.add(p, "Secret", src.Secret.Name)
				}
			}
		}
	}
	for _, c := range append(append([]corev1.Container{}, p.Spec.InitContainers...), p.Spec.Containers...) {
		for _, e := range c.EnvFrom {
			if e.ConfigMapRef != nil && !optional(e.ConfigMapRef.Optional) {
				w.add(p, "ConfigMap", e.ConfigMapRef.Name)
			}
			if e.SecretRef != nil && !optional(e.SecretRef.Optional) {
				w.add(p, "Secret", e.SecretRef.Name)
			}
		}
		for _, e := range c.Env {
			if e.ValueFrom == nil {
				continue
			}
			if r := e.ValueFrom.ConfigMapKeyRef; r != nil && !optional(r.Optional) {
				w.add(p, "ConfigMap", r.Name)
			}
			if r := e.ValueFrom.SecretKeyRef; r != nil && !optional(r.Optional) {
				w.add(p, "Secret", r.Name)
			}
		}
	}
	// The kubelet goes on pulling without a pull secret it cannot read (it logs "the image pull may not succeed",
	// kubelet_pods.go getPullSecretsForPod), so a missing one is a cause only for a pod whose pull has failed.
	if pullFailed(p) {
		for _, s := range p.Spec.ImagePullSecrets {
			w.add(p, "Secret", s.Name)
		}
	}
	if sa := p.Spec.ServiceAccountName; sa != "" && sa != "default" {
		w.add(p, "ServiceAccount", sa)
	}
}

func namedPods(pods []string) string {
	if len(pods) <= widerMaxPods {
		return strings.Join(pods, ", ")
	}
	return strings.Join(pods[:widerMaxPods], ", ") + fmt.Sprintf(" and %d more", len(pods)-widerMaxPods)
}

// missing is the rows of the references the cluster does not hold. exists gives the names of a resource in a
// namespace; a namespace and kind it cannot give are named in notRead and judged by nothing. At most
// widerMaxNamespaces namespaces are looked in, the first ones in name order.
func (w *wantedRefs) missing(exists func(namespace, resource string) (map[string]bool, error)) (issues []Issue, notRead []string) {
	namespaces := make([]string, 0, len(w.by))
	for ns := range w.by {
		namespaces = append(namespaces, ns)
	}
	sort.Strings(namespaces)
	if len(namespaces) > widerMaxNamespaces {
		notRead = append(notRead, fmt.Sprintf("%d namespaces with stuck pods past the first %d", len(namespaces)-widerMaxNamespaces, widerMaxNamespaces))
		namespaces = namespaces[:widerMaxNamespaces]
	}
	for _, ns := range namespaces {
		kinds := make([]string, 0, len(w.by[ns]))
		for k := range w.by[ns] {
			kinds = append(kinds, k)
		}
		sort.Strings(kinds)
		for _, kind := range kinds {
			have, err := exists(ns, refResources[kind])
			if err != nil {
				notRead = append(notRead, fmt.Sprintf("%s in %s: %s", refResources[kind], ns, response.Public(err)))
				continue
			}
			names := make([]string, 0, len(w.by[ns][kind]))
			for n := range w.by[ns][kind] {
				names = append(names, n)
			}
			sort.Strings(names)
			for _, name := range names {
				if have[name] {
					continue
				}
				issues = append(issues, Issue{ID: issueID(kindMissingReference, ns, kind+"/"+name), Kind: kindMissingReference, Namespace: ns, Name: kind + "/" + name,
					Severity: severityCritical, Reason: "Missing" + kind, Topic: TopicMissingRef,
					Message: kind + " " + strconv.Quote(name) + " does not exist; needed by pod " + namedPods(w.by[ns][kind][name])})
			}
		}
	}
	return issues, notRead
}

// existingNames lists a core resource's names in a namespace as metadata only, as the caller.
func (s *Service) existingNames(ctx context.Context, namespace, resource string) (map[string]bool, error) {
	have := map[string]bool{}
	err := s.eachMetadataIn(ctx, []string{"api", "v1"}, namespace, resource, func(m *metav1.ObjectMeta) { have[m.Name] = true })
	if err != nil {
		return nil, err
	}
	return have, nil
}

// hpaTargetIssues: an HPA whose target Deployment or StatefulSet is not among the workloads read. A kind of another
// controller, and a workload list that was not read whole, judge nothing.
func hpaTargetIssues(hpas, deployments, statefulsets []map[string]interface{}, deploymentsWhole, statefulsetsWhole bool) []Issue {
	have := map[string]map[string]bool{"Deployment": {}, "StatefulSet": {}}
	for _, d := range deployments {
		have["Deployment"][mapStr(d, "namespace")+"/"+mapStr(d, "name")] = true
	}
	for _, d := range statefulsets {
		have["StatefulSet"][mapStr(d, "namespace")+"/"+mapStr(d, "name")] = true
	}
	whole := map[string]bool{"Deployment": deploymentsWhole, "StatefulSet": statefulsetsWhole}
	var out []Issue
	for _, h := range hpas {
		kind, target := mapStr(h, "target_ref_kind"), mapStr(h, "target_ref_name")
		ns, name := mapStr(h, "namespace"), mapStr(h, "name")
		if !whole[kind] || target == "" || have[kind][ns+"/"+target] {
			continue
		}
		out = append(out, Issue{ID: issueID(kindMissingReference, ns, "HorizontalPodAutoscaler/"+name), Kind: kindMissingReference, Namespace: ns, Name: "HorizontalPodAutoscaler/" + name,
			Severity: severityWarning, Reason: "MissingScaleTarget", Topic: TopicMissingRef,
			Message: "HorizontalPodAutoscaler " + strconv.Quote(name) + " scales " + kind + " " + strconv.Quote(target) + ", which does not exist"})
	}
	return out
}

// ingressRows are the Ingresses as rows with the Services they send to: namespace, name, backends.
func ingressRows(ctx context.Context, s *Service, namespace string) ([]map[string]interface{}, error) {
	read := func(ns string) ([]map[string]interface{}, error) {
		list, err := s.clientsetCtx(ctx).NetworkingV1().Ingresses(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return nil, err
		}
		rows := make([]map[string]interface{}, 0, len(list.Items))
		for _, ing := range list.Items {
			rows = append(rows, map[string]interface{}{"namespace": ing.Namespace, "name": ing.Name, "backends": ingressBackendNames(ing)})
		}
		return rows, nil
	}
	if namespace != "" {
		return read(namespace)
	}
	return s.listAcrossNamespaces(ctx, read)
}

// ingressBackendIssues: an Ingress that sends to a Service its namespace does not hold. services is namespace → names.
func ingressBackendIssues(ingresses []map[string]interface{}, services map[string]map[string]bool) []Issue {
	var out []Issue
	for _, ing := range ingresses {
		ns, name := mapStr(ing, "namespace"), mapStr(ing, "name")
		have, read := services[ns]
		if !read {
			continue
		}
		backends, _ := ing["backends"].([]string)
		var missing []string
		for _, b := range backends {
			if !have[b] {
				missing = append(missing, b)
			}
		}
		if len(missing) == 0 {
			continue
		}
		out = append(out, Issue{ID: issueID(kindMissingReference, ns, "Ingress/"+name), Kind: kindMissingReference, Namespace: ns, Name: "Ingress/" + name,
			Severity: severityWarning, Reason: "MissingBackendService", Topic: TopicMissingRef,
			Message: "Ingress " + strconv.Quote(name) + " sends to Service " + strings.Join(missing, ", ") + ", which does not exist"})
	}
	return out
}

// --- operator conditions ---

// operatorKind is an operator's kind whose status says it is not working, and the rule that reads it.
type operatorKind struct {
	gvr  schema.GroupVersionResource
	kind string
	bad  func(u *unstructured.Unstructured, now time.Time) (reason, message string)
}

// falseCondition is the first of the named condition types that is False, as its reason and message.
func falseCondition(conds []interface{}, types ...string) (string, string, bool) {
	for _, want := range types {
		for _, c := range conds {
			m, _ := c.(map[string]interface{})
			if mapStr(m, "type") == want && mapStr(m, "status") == "False" {
				reason := mapStr(m, "reason")
				if reason == "" {
					reason = want + "False"
				}
				return reason, mapStr(m, "message"), true
			}
		}
	}
	return "", "", false
}

func conditionsOf(u *unstructured.Unstructured) []interface{} {
	c, _, _ := unstructured.NestedSlice(u.Object, "status", "conditions")
	return c
}

// certIssuingGrace is how long a Certificate may read Issuing=True and Ready=False before it is a row.
const certIssuingGrace = 15 * time.Minute

var operatorKinds = []operatorKind{
	{schema.GroupVersionResource{Group: "cert-manager.io", Version: "v1", Resource: "certificates"}, "Certificate",
		func(u *unstructured.Unstructured, now time.Time) (string, string) {
			// a first issue or a renewal in progress reads Ready=False beside Issuing=True: not a fault yet, until
			// cert-manager has been issuing for certIssuingGrace (it keeps Issuing=True while a request cannot finish)
			for _, c := range conditionsOf(u) {
				if cm, _ := c.(map[string]interface{}); mapStr(cm, "type") == "Issuing" && mapStr(cm, "status") == "True" {
					if since, err := time.Parse(time.RFC3339, mapStr(cm, "lastTransitionTime")); err == nil && now.Sub(since) > certIssuingGrace {
						r, m, ok := falseCondition(conditionsOf(u), "Ready")
						if ok {
							return "IssuingStuck", "issuing for " + now.Sub(since).Truncate(time.Minute).String() + " and not ready (" + r + "): " + m
						}
					}
					return "", ""
				}
			}
			r, m, ok := falseCondition(conditionsOf(u), "Ready")
			if !ok {
				return "", ""
			}
			return r, m
		}},
	{schema.GroupVersionResource{Group: "argoproj.io", Version: "v1alpha1", Resource: "applications"}, "Application",
		func(u *unstructured.Unstructured, now time.Time) (string, string) {
			health, _, _ := unstructured.NestedString(u.Object, "status", "health", "status")
			if health != "Degraded" && health != "Missing" {
				return "", ""
			}
			msg, _, _ := unstructured.NestedString(u.Object, "status", "health", "message")
			return "Health" + health, msg
		}},
	{schema.GroupVersionResource{Group: "gateway.networking.k8s.io", Version: "v1", Resource: "gateways"}, "Gateway",
		func(u *unstructured.Unstructured, now time.Time) (string, string) {
			r, m, ok := falseCondition(conditionsOf(u), "Accepted", "Programmed")
			if !ok {
				return "", ""
			}
			return r, m
		}},
	{schema.GroupVersionResource{Group: "gateway.networking.k8s.io", Version: "v1", Resource: "httproutes"}, "HTTPRoute",
		func(u *unstructured.Unstructured, now time.Time) (string, string) {
			parents, _, _ := unstructured.NestedSlice(u.Object, "status", "parents")
			for _, p := range parents {
				pm, _ := p.(map[string]interface{})
				conds, _ := pm["conditions"].([]interface{})
				if r, m, ok := falseCondition(conds, "Accepted", "ResolvedRefs"); ok {
					return r, m
				}
			}
			// only where nothing is False: the route stands and some of its rules are invalid
			for _, p := range parents {
				pm, _ := p.(map[string]interface{})
				conds, _ := pm["conditions"].([]interface{})
				for _, c := range conds {
					if m, _ := c.(map[string]interface{}); mapStr(m, "type") == "PartiallyInvalid" && mapStr(m, "status") == "True" {
						return "PartiallyInvalid", mapStr(m, "message")
					}
				}
			}
			return "", ""
		}},
	{schema.GroupVersionResource{Group: "keda.sh", Version: "v1alpha1", Resource: "scaledobjects"}, "ScaledObject",
		func(u *unstructured.Unstructured, now time.Time) (string, string) {
			r, m, ok := falseCondition(conditionsOf(u), "Ready")
			if !ok {
				return "", ""
			}
			return r, m
		}},
}

// operatorIssue is the row of one object of an operator kind, "" reason meaning it is fine.
func operatorIssue(k operatorKind, u *unstructured.Unstructured, now time.Time) (Issue, bool) {
	reason, message := k.bad(u, now)
	if reason == "" {
		return Issue{}, false
	}
	if len(message) > 300 {
		cut := 300
		for cut > 0 && !utf8.RuneStart(message[cut]) {
			cut--
		}
		message = message[:cut] + "..."
	}
	apiVersion := k.gvr.GroupVersion().String()
	return Issue{ID: issueID(eventObjectKind(k.kind, apiVersion), u.GetNamespace(), u.GetName()), Kind: k.kind, APIVersion: apiVersion, Namespace: u.GetNamespace(), Name: u.GetName(),
		Severity: severityWarning, Reason: reason, Message: message, Topic: TopicCondition}, true
}

// operatorPages reads the pages of one operator kind and stops asking for more once widerMaxObjects objects have been
// read (the rest are neither read nor fetched).
func operatorPages(ctx context.Context, k operatorKind, now time.Time, list func(metav1.ListOptions) (*unstructured.UnstructuredList, error)) ([]Issue, bool, error) {
	var out []Issue
	cut := false
	seen := 0
	err := eachPage(ctx, metav1.ListOptions{Limit: workloadChunk}, func(o metav1.ListOptions) (*unstructured.UnstructuredList, error) {
		if seen >= widerMaxObjects {
			cut = true
			return nil, errWiderEnough
		}
		page, err := list(o)
		return page, laterPageFailed(err, o.Continue)
	}, func(l *unstructured.UnstructuredList) {
		for i := range l.Items {
			if seen++; seen > widerMaxObjects {
				cut = true
				return
			}
			if is, bad := operatorIssue(k, &l.Items[i], now); bad {
				out = append(out, is)
			}
		}
	})
	if apierrors.IsNotFound(err) {
		return nil, false, nil
	}
	if errors.Is(err, errWiderEnough) {
		err = nil
	}
	return out, cut, err
}

// operatorIssues reads one operator kind as the caller, a page at a time, in the namespace named or each of a
// limited grant's; a kind whose API is not served gives nothing and no error.
func (s *Service) operatorIssues(ctx context.Context, k operatorKind, namespace string, now time.Time) ([]Issue, string, error) {
	dyn := s.dynamicCtx(ctx)
	if dyn == nil {
		return nil, "", nil
	}
	var mu sync.Mutex
	var cutIn []string
	read := func(ns string) ([]Issue, error) {
		found, cut, err := operatorPages(ctx, k, now, func(o metav1.ListOptions) (*unstructured.UnstructuredList, error) {
			return dyn.Resource(k.gvr).Namespace(ns).List(ctx, o)
		})
		if cut {
			mu.Lock()
			cutIn = append(cutIn, ns)
			mu.Unlock()
		}
		return found, err
	}
	// a read that stopped at the cap is said, as a list the cluster refused is: the objects past it were not judged
	capNote := func() string { return operatorCapNote(cutIn) }
	join := func(a, b string) string {
		if a == "" || b == "" {
			return a + b
		}
		return a + "; " + b
	}
	if namespace != "" {
		found, err := read(namespace)
		return found, capNote(), err
	}
	if scope := scopeFromCtx(ctx); len(scope) > 0 {
		found, notRead, err := operatorScoped(scope, read)
		return found, join(notRead, capNote()), err
	}
	found, err := read("")
	return found, capNote(), err
}

// operatorCapNote is what a read says of the namespaces ("" for the whole cluster) in which it stopped at widerMaxObjects.
func operatorCapNote(cutIn []string) string {
	if len(cutIn) == 0 {
		return ""
	}
	where := "the cluster"
	switch names := append([]string(nil), cutIn...); {
	case len(names) == 1 && names[0] != "":
		where = names[0]
	case len(names) > 1 || names[0] != "":
		sort.Strings(names)
		where = "each of " + strings.Join(names[:min(len(names), refusedNamesListed)], ", ")
		if more := len(names) - refusedNamesListed; more > 0 {
			where += fmt.Sprintf(" and %d more", more)
		}
	}
	return fmt.Sprintf("read only the first %d objects in %s: the rest were not judged", widerMaxObjects, where)
}

// operatorScoped reads a limited grant's namespaces in turn. A namespace whose list the cluster refused is not read
// and is named in notRead (a Collector row says so), never left as "none"; a kind whose API is not served gives nothing.
func operatorScoped(scope []string, read func(ns string) ([]Issue, error)) (found []Issue, notRead string, err error) {
	ctx, notes := noteRefusedNamespaces(context.Background())
	found, err = fanOutNamespaces(scope, read, noteRefusedTo(ctx))
	if names, why := notes.refused(); len(names) > 0 {
		notRead = notReadIn(names, response.Public(why))
	}
	return found, notRead, err
}

// ingressServices reads the Service names of each namespace the Ingresses are in, once per namespace and for at most
// widerMaxNamespaces of them; a namespace it could not read is listed once in refused with the reason (never asked again
// for the next Ingress of that namespace) and has no entry in services, so none of its Ingresses is judged.
func ingressServices(ingresses []map[string]interface{}, read func(ns string) (map[string]bool, error)) (services map[string]map[string]bool, refused []string, why string, skipped int) {
	services = map[string]map[string]bool{}
	tried, over := map[string]bool{}, map[string]bool{}
	for _, ing := range ingresses {
		ns := mapStr(ing, "namespace")
		if backends, _ := ing["backends"].([]string); len(backends) == 0 {
			continue // an Ingress with no backend Service has nothing to look for
		}
		if tried[ns] {
			continue
		}
		if len(tried) >= widerMaxNamespaces {
			if !over[ns] {
				over[ns] = true
				skipped++
			}
			continue
		}
		tried[ns] = true
		if names, err := read(ns); err == nil {
			services[ns] = names
		} else {
			refused, why = append(refused, ns), response.Public(err)
		}
	}
	return services, refused, why, skipped
}

// widerInput is what CollectIssues hands the wider check: what it gathered while it read.
type widerInput struct {
	wanted            *wantedRefs
	hpas              []map[string]interface{}
	deployments       []map[string]interface{}
	statefulsets      []map[string]interface{}
	deploymentsWhole  bool
	statefulsetsWhole bool
	// unreadPods are the namespaces whose pods a limited grant was refused: nothing is judged from them
	unreadPods []string
}

// widerIssues is the rows the wider check adds, and a Collector row for each read it could not make.
func (s *Service) widerIssues(ctx context.Context, opts IssuesOptions, in widerInput, unread func(what, why string, namespaces []string)) []Issue {
	var out []Issue
	if in.wanted != nil {
		for _, ns := range in.unreadPods {
			delete(in.wanted.by, ns)
		}
		found, notRead := in.wanted.missing(func(ns, resource string) (map[string]bool, error) {
			return s.existingNames(ctx, ns, resource)
		})
		out = append(out, found...)
		if len(notRead) > 0 {
			unread("references", strings.Join(notRead, "; "), nil)
		}
	}
	out = append(out, hpaTargetIssues(in.hpas, in.deployments, in.statefulsets, in.deploymentsWhole, in.statefulsetsWhole)...)
	ingressCtx, ingressRefused := noteRefusedNamespaces(ctx)
	if ingresses, err := ingressRows(ingressCtx, s, opts.Namespace); err != nil {
		unread("ingresses", response.Public(err), nil)
	} else {
		if names, why := ingressRefused.refused(); len(names) > 0 {
			unread("ingresses", notReadIn(names, response.Public(why)), names)
		}
		services, refused, refusedWhy, skipped := ingressServices(ingresses, func(ns string) (map[string]bool, error) {
			return s.existingNames(ctx, ns, "services")
		})
		if len(refused) > 0 {
			unread("services", notReadIn(refused, refusedWhy), refused)
		}
		if skipped > 0 {
			unread("ingress-backends", fmt.Sprintf("%d namespaces with Ingresses past the first %d: their backends were not checked", skipped, widerMaxNamespaces), nil)
		}
		out = append(out, ingressBackendIssues(ingresses, services)...)
	}
	for _, k := range operatorKinds {
		found, notRead, err := s.operatorIssues(ctx, k, opts.Namespace, opts.Now)
		if notRead != "" && err == nil {
			unread(k.gvr.Resource+"."+k.gvr.Group, notRead, nil)
		}
		if err != nil {
			unread(k.gvr.Resource+"."+k.gvr.Group, response.Public(err), nil)
			continue
		}
		out = append(out, found...)
	}
	return out
}
