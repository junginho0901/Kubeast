// app_members.go answers which application each object of one list screen is in (the application filter), by the rule
// of app_of.go and the table of app_table.go. The objects are read as the caller, as metadata wherever the rule needs
// no more, so that a Secret's values never pass.

package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"sync"

	autoscalingv2 "k8s.io/api/autoscaling/v2"
	corev1 "k8s.io/api/core/v1"
	discoveryv1 "k8s.io/api/discovery/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	utiljson "k8s.io/apimachinery/pkg/util/json"
	"k8s.io/client-go/kubernetes"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// MaxAppMemberNames is the most objects one request may name.
const MaxAppMemberNames = 50

const appMetadataAccept = "application/json;as=PartialObjectMetadata;v=v1;g=meta.k8s.io"

type appMemberKind struct {
	group, version, kind string // no version: the one the cluster serves
	cluster              bool   // the kind has no namespace
	whole                bool   // the rule reads more than metadata
}

// appMemberKinds are the lists the application filter is on, by resource; no other kind is read.
var appMemberKinds = map[string]appMemberKind{
	"pods":                            {version: "v1", kind: "Pod"},
	"deployments":                     {group: "apps", version: "v1", kind: "Deployment", whole: true},
	"statefulsets":                    {group: "apps", version: "v1", kind: "StatefulSet", whole: true},
	"daemonsets":                      {group: "apps", version: "v1", kind: "DaemonSet", whole: true},
	"replicasets":                     {group: "apps", version: "v1", kind: "ReplicaSet"},
	"jobs":                            {group: "batch", version: "v1", kind: "Job", whole: true},
	"cronjobs":                        {group: "batch", version: "v1", kind: "CronJob", whole: true},
	"horizontalpodautoscalers":        {group: "autoscaling", version: "v2", kind: "HorizontalPodAutoscaler", whole: true},
	"verticalpodautoscalers":          {group: "autoscaling.k8s.io", kind: "VerticalPodAutoscaler", whole: true},
	"poddisruptionbudgets":            {group: "policy", version: "v1", kind: "PodDisruptionBudget"},
	"services":                        {version: "v1", kind: "Service"},
	"endpoints":                       {version: "v1", kind: "Endpoints"},
	"endpointslices":                  {group: "discovery.k8s.io", version: "v1", kind: "EndpointSlice"},
	"ingresses":                       {group: "networking.k8s.io", version: "v1", kind: "Ingress"},
	"networkpolicies":                 {group: "networking.k8s.io", version: "v1", kind: "NetworkPolicy"},
	"ingressclasses":                  {group: "networking.k8s.io", version: "v1", kind: "IngressClass", cluster: true},
	"gateways":                        {group: "gateway.networking.k8s.io", kind: "Gateway"},
	"httproutes":                      {group: "gateway.networking.k8s.io", kind: "HTTPRoute"},
	"grpcroutes":                      {group: "gateway.networking.k8s.io", kind: "GRPCRoute"},
	"referencegrants":                 {group: "gateway.networking.k8s.io", kind: "ReferenceGrant"},
	"backendtlspolicies":              {group: "gateway.networking.k8s.io", kind: "BackendTLSPolicy"},
	"gatewayclasses":                  {group: "gateway.networking.k8s.io", kind: "GatewayClass", cluster: true},
	"persistentvolumeclaims":          {version: "v1", kind: "PersistentVolumeClaim"},
	"persistentvolumes":               {version: "v1", kind: "PersistentVolume", cluster: true, whole: true},
	"storageclasses":                  {group: "storage.k8s.io", version: "v1", kind: "StorageClass", cluster: true},
	"configmaps":                      {version: "v1", kind: "ConfigMap"},
	"secrets":                         {version: "v1", kind: "Secret"},
	"serviceaccounts":                 {version: "v1", kind: "ServiceAccount"},
	"roles":                           {group: "rbac.authorization.k8s.io", version: "v1", kind: "Role"},
	"rolebindings":                    {group: "rbac.authorization.k8s.io", version: "v1", kind: "RoleBinding"},
	"clusterroles":                    {group: "rbac.authorization.k8s.io", version: "v1", kind: "ClusterRole", cluster: true},
	"clusterrolebindings":             {group: "rbac.authorization.k8s.io", version: "v1", kind: "ClusterRoleBinding", cluster: true},
	"resourceclaims":                  {group: "resource.k8s.io", kind: "ResourceClaim"},
	"resourceclaimtemplates":          {group: "resource.k8s.io", kind: "ResourceClaimTemplate"},
	"resourcequotas":                  {version: "v1", kind: "ResourceQuota"},
	"limitranges":                     {version: "v1", kind: "LimitRange"},
	"leases":                          {group: "coordination.k8s.io", version: "v1", kind: "Lease"},
	"priorityclasses":                 {group: "scheduling.k8s.io", version: "v1", kind: "PriorityClass", cluster: true},
	"runtimeclasses":                  {group: "node.k8s.io", version: "v1", kind: "RuntimeClass", cluster: true},
	"mutatingwebhookconfigurations":   {group: "admissionregistration.k8s.io", version: "v1", kind: "MutatingWebhookConfiguration", cluster: true},
	"validatingwebhookconfigurations": {group: "admissionregistration.k8s.io", version: "v1", kind: "ValidatingWebhookConfiguration", cluster: true},
	"validatingadmissionpolicies":     {group: "admissionregistration.k8s.io", version: "v1", kind: "ValidatingAdmissionPolicy", cluster: true},
	"mutatingadmissionpolicies":       {group: "admissionregistration.k8s.io", kind: "MutatingAdmissionPolicy", cluster: true},
	"customresourcedefinitions":       {group: "apiextensions.k8s.io", version: "v1", kind: "CustomResourceDefinition", cluster: true},
}

type AppMembersQuery struct {
	Resource  string
	Namespace string // "" for every one the caller may see
	// Namespaces are chosen beside Namespace, as on the Pods page
	Namespaces []string
	// Names asks for these objects only: <namespace>/<name>, or <name> of a kind without one
	Names   []string
	Refresh bool
}

type AppMember struct {
	Key          string `json:"key"`
	Name         string `json:"name"`
	Namespace    string `json:"namespace,omitempty"`
	Source       string `json:"source"`
	Installation string `json:"installation,omitempty"`
	Count        int    `json:"count"`
}

type AppMembers struct {
	Apps []AppMember `json:"apps"`
	// namespace → name → [the place in Apps, or -1 (no application) or -2 (not read); when it was made, in seconds].
	// Not given for Pods, which the server filters itself.
	Rows    *map[string]map[string][2]int64 `json:"rows,omitempty"`
	None    int                             `json:"none"`
	NotRead int                             `json:"not_read"`
	ReadAt  string                          `json:"read_at"`
}

type appMemberObject struct {
	appObject
	made int64
}

// memberPlace is a kind of this request, with the version the cluster serves.
type memberPlace struct {
	appMemberKind
	resource string
}

func (k memberPlace) path(namespace, name string) []string {
	path := []string{"api", k.version}
	if k.group != "" {
		path = []string{"apis", k.group, k.version}
	}
	if namespace != "" {
		path = append(path, "namespaces", namespace)
	}
	path = append(path, k.resource)
	if name != "" {
		path = append(path, name)
	}
	return path
}

// memberObject is the object of raw as the rule reads it.
func (s *Service) memberObject(k memberPlace, raw []byte) (appMemberObject, error) {
	var head struct {
		Metadata metav1.ObjectMeta `json:"metadata"`
	}
	if err := utiljson.Unmarshal(raw, &head); err != nil {
		return appMemberObject{}, err
	}
	m := &head.Metadata
	r := &appRead{labels: appPodLabelKeys(s.gitops), track: s.gitops.TrackingAnnotation, left: map[string]map[string]bool{}}
	o := r.object(k.group, k.kind, m)
	var err error
	switch k.kind {
	case "Secret":
		keepHistoryLabels(&o, m)
	case "Deployment":
		err = decodeWorkload(raw, r.deployment)
	case "StatefulSet":
		err = decodeWorkload(raw, r.statefulSet)
	case "DaemonSet":
		err = decodeWorkload(raw, r.daemonSet)
	case "Job":
		err = decodeWorkload(raw, r.job)
	case "CronJob":
		err = decodeWorkload(raw, r.cronJob)
	case "HorizontalPodAutoscaler":
		var h autoscalingv2.HorizontalPodAutoscaler
		if err = utiljson.Unmarshal(raw, &h); err == nil {
			o.target = hpaAppObject(&h).target
		}
	case "VerticalPodAutoscaler":
		var v struct {
			Spec struct {
				TargetRef *autoscalingv2.CrossVersionObjectReference `json:"targetRef"`
			} `json:"spec"`
		}
		if err = utiljson.Unmarshal(raw, &v); err == nil && v.Spec.TargetRef != nil {
			ref := v.Spec.TargetRef
			target := appOwner(ref.APIVersion, ref.Kind, m.Namespace, ref.Name)
			o.target = &target
		}
	case "PersistentVolume":
		var pv corev1.PersistentVolume
		if err = utiljson.Unmarshal(raw, &pv); err == nil {
			o.target = pvAppObject(&pv).target
		}
	case "EndpointSlice":
		if svc := m.Labels[discoveryv1.LabelServiceName]; svc != "" {
			o.owners = []gitops.Owner{{Kind: "Service", Namespace: m.Namespace, Name: svc}}
		}
	case "Endpoints":
		o.owners = []gitops.Owner{{Kind: "Service", Namespace: m.Namespace, Name: m.Name}}
	}
	if err != nil {
		return appMemberObject{}, err
	}
	if len(r.objects) == 1 {
		o = *r.objects[0]
	}
	out := appMemberObject{appObject: o}
	if !m.CreationTimestamp.IsZero() {
		out.made = m.CreationTimestamp.Unix()
	}
	return out, nil
}

func decodeWorkload[T any](raw []byte, keep func(*T)) error {
	v := new(T)
	if err := utiljson.Unmarshal(raw, v); err != nil {
		return err
	}
	keep(v)
	return nil
}

// listMembers lists k in targets and reports the namespaces it was refused in ("" for the whole list).
func (s *Service) listMembers(ctx context.Context, cs kubernetes.Interface, k memberPlace, targets []string) ([]appMemberObject, map[string]bool, error) {
	var mu sync.Mutex
	var out []appMemberObject
	accept := metadataListAccept
	if k.whole {
		accept = "application/json"
	}
	kind := appKind{k.group, k.kind, func(ctx context.Context, namespace string, opts metav1.ListOptions) (metav1.ListMeta, int, error) {
		if err := pathSegments(namespace); namespace != "" && err != nil {
			return metav1.ListMeta{}, 0, err
		}
		req := cs.CoreV1().RESTClient().Get().AbsPath(k.path(namespace, "")...).SetHeader("Accept", accept).
			Param("limit", strconv.FormatInt(opts.Limit, 10))
		if opts.Continue != "" {
			req = req.Param("continue", opts.Continue)
		}
		raw, err := tableBody(ctx, req)
		if err != nil {
			return metav1.ListMeta{}, 0, err
		}
		var list struct {
			Metadata metav1.ListMeta   `json:"metadata"`
			Items    []json.RawMessage `json:"items"`
		}
		if err := utiljson.Unmarshal(raw, &list); err != nil {
			return metav1.ListMeta{}, 0, fmt.Errorf("list %s: unreadable: %w", k.resource, err)
		}
		for _, item := range list.Items {
			o, err := s.memberObject(k, item)
			if err != nil {
				return metav1.ListMeta{}, 0, err
			}
			mu.Lock()
			out = append(out, o)
			mu.Unlock()
		}
		return list.Metadata, len(list.Items), nil
	}}
	r := &appRead{left: map[string]map[string]bool{}}
	if err := readAppKinds(ctx, r, []appKind{kind}, targets, func(string) error { return ErrTooManyObjects }); err != nil {
		return nil, nil, err
	}
	return out, r.left[k.kind], nil
}

// getMember reads one object; found is false where it is not there.
func (s *Service) getMember(ctx context.Context, cs kubernetes.Interface, k memberPlace, namespace, name string) (o appMemberObject, found bool, err error) {
	words := []string{name}
	if namespace != "" {
		words = append(words, namespace)
	}
	if err := pathSegments(words...); err != nil {
		return o, false, err
	}
	accept := appMetadataAccept
	if k.whole {
		accept = "application/json"
	}
	raw, err := tableBody(ctx, cs.CoreV1().RESTClient().Get().AbsPath(k.path(namespace, name)...).SetHeader("Accept", accept))
	if apierrors.IsNotFound(err) {
		return o, false, nil
	}
	if err != nil {
		return o, false, err
	}
	o, err = s.memberObject(k, raw)
	return o, err == nil && o.Name == name, err
}

// getMembers reads the objects of refs side by side: each in its place, nil where it is not there.
func (s *Service) getMembers(ctx context.Context, cs kubernetes.Interface, k memberPlace, refs []memberRef) ([]*appMemberObject, []error) {
	objects, errs := make([]*appMemberObject, len(refs)), make([]error, len(refs))
	sideBySide(len(refs), func(i int) {
		o, found, err := s.getMember(ctx, cs, k, refs[i].namespace, refs[i].name)
		if errs[i] = err; found {
			objects[i] = &o
		}
	})
	return objects, errs
}

// memberRead is what one request read: the objects asked for, what they point to, and which namespaces of those kinds
// were read.
type memberRead struct {
	objects  []appMemberObject
	pointees []appObject
	pods     map[memberRef]memberPod // the pods ResourceClaims belong to
	read     map[string]func(namespace string) bool
}

type memberPod struct {
	key  appPodKey
	made int64
}

type memberRef struct{ namespace, name string }

func parseAppNames(k appMemberKind, names []string) ([]memberRef, error) {
	if len(names) > MaxAppMemberNames {
		return nil, badInput("names takes at most %d objects", MaxAppMemberNames)
	}
	out := make([]memberRef, 0, len(names))
	for _, item := range names {
		ns, name, ok := strings.Cut(item, "/")
		if k.cluster {
			ns, name = "", item
		}
		if ok == k.cluster || name == "" || !k.cluster && ns == "" || strings.Contains(name, "/") {
			return nil, badInput("names must be <namespace>/<name> for a namespaced kind and <name> for another")
		}
		out = append(out, memberRef{ns, name})
	}
	return out, nil
}

// GetAppMembers is which application each object of the list is in.
func (s *Service) GetAppMembers(ctx context.Context, q AppMembersQuery) (*AppMembers, error) {
	// as the applications' screens (turnClass)
	ctx = behind(ctx, turnBehind)
	kind, ok := appMemberKinds[q.Resource]
	if !ok {
		return nil, badInput("resource is not one the application filter is on")
	}
	chosen := slices.Clone(q.Namespaces)
	if q.Namespace != "" {
		chosen = append(chosen, q.Namespace)
	}
	chosen = sortedNames(chosen)
	if len(chosen) > MaxPodNamespaces {
		return nil, badInput("namespaces takes at most %d namespaces", MaxPodNamespaces)
	}
	names, err := parseAppNames(kind, q.Names)
	if err != nil {
		return nil, err
	}
	// every namespace named must be the caller's, whether or not anything is in it
	asked := slices.Clone(chosen)
	for _, n := range names {
		if n.namespace != "" {
			asked = append(asked, n.namespace)
		}
	}
	if _, err := callerNamespacesIn(ctx, sortedNames(asked)); err != nil {
		return nil, err
	}
	if kind.cluster {
		chosen = nil
	}
	namespace := oneNamespace(chosen)
	if kind.kind == "Pod" {
		if len(names) > 0 {
			return nil, badInput("names is not taken for pods")
		}
		return s.podAppMembers(ctx, chosen, q.Refresh)
	}
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return nil, errNotLoaded
	}
	place := memberPlace{kind, q.Resource}
	served := true
	if place.version == "" {
		match, err := s.resolveResourceMatch(ctx, q.Resource+"."+kind.group)
		switch {
		case errors.Is(err, errResourceTypeNotServed):
			// a group whose discovery failed may serve it: that is a failure, not a kind with no objects
			found, derr := s.discover(ctx)
			if derr != nil {
				return nil, derr
			}
			if slices.Contains(found.failed, kind.group) {
				return nil, apierrors.NewServiceUnavailable("the API group " + kind.group + " could not be read from the cluster")
			}
			served = false
		case err != nil:
			return nil, err
		default:
			place.version = match.gvr.Version
		}
	}
	targets := chosen
	if len(chosen) == 0 {
		targets = []string{""}
		if scope := scopeFromCtx(ctx); !kind.cluster && len(scope) > 0 {
			targets = scope
		}
	}
	got := &memberRead{pods: map[memberRef]memberPod{}, read: map[string]func(string) bool{}}
	switch {
	case !served:
	case len(q.Names) > 0:
		objects, errs := s.getMembers(ctx, cs, place, names)
		for _, err := range errs {
			if err != nil {
				return nil, err
			}
		}
		for _, o := range objects {
			if o != nil {
				got.objects = append(got.objects, *o)
			}
		}
	default:
		objects, refused, err := s.listMembers(ctx, cs, place, targets)
		if err != nil {
			return nil, err
		}
		if len(refused) == len(targets) {
			return nil, apierrors.NewForbidden(schema.GroupResource{Group: kind.group, Resource: q.Resource}, "",
				errors.New("your identity in this cluster may not list these"))
		}
		got.objects = objects
	}
	if err := s.readPointees(ctx, cs, place, chosen, targets, len(q.Names) > 0, got); err != nil {
		return nil, err
	}
	return s.answerMembers(ctx, got, namespace, len(q.Names) > 0, q.Refresh)
}

// readPointees reads, within the caller's namespaces, what the objects point to that is not a workload: Services,
// claims, and the Pods ResourceClaims belong to.
func (s *Service) readPointees(ctx context.Context, cs kubernetes.Interface, place memberPlace, chosen, targets []string,
	named bool, got *memberRead) error {
	var kind, resource string
	switch place.resource {
	case "endpoints", "endpointslices":
		kind, resource = "Service", "services"
	case "persistentvolumes":
		kind, resource = "PersistentVolumeClaim", "persistentvolumeclaims"
		targets = []string{""}
		if scope := scopeFromCtx(ctx); len(scope) > 0 {
			targets = scope
		}
	case "resourceclaims":
		return s.readClaimPods(ctx, chosen, got)
	default:
		return nil
	}
	pointee := memberPlace{appMemberKinds[resource], resource}
	want := map[memberRef]bool{}
	for _, o := range got.objects {
		refs := o.owners
		if o.target != nil {
			refs = []gitops.Owner{*o.target}
		}
		for _, p := range refs {
			if p.Group == "" && p.Kind == kind && inCallerScope(ctx, p.Namespace) {
				want[memberRef{p.Namespace, p.Name}] = true
			}
		}
	}
	if len(want) == 0 {
		got.read[kind] = func(ns string) bool { return inCallerScope(ctx, ns) }
		return nil
	}
	if named {
		refused := map[string]bool{}
		refs := slices.Collect(maps.Keys(want))
		objects, errs := s.getMembers(ctx, cs, pointee, refs)
		for i, err := range errs {
			switch {
			case apierrors.IsForbidden(err):
				refused[refs[i].namespace] = true
			case err != nil:
				return err
			case objects[i] != nil:
				got.pointees = append(got.pointees, objects[i].appObject)
			}
		}
		got.read[kind] = func(ns string) bool { return inCallerScope(ctx, ns) && !refused[ns] }
		return nil
	}
	objects, refused, err := s.listMembers(ctx, cs, pointee, targets)
	if err != nil {
		return err
	}
	for _, o := range objects {
		got.pointees = append(got.pointees, o.appObject)
	}
	got.read[kind] = func(ns string) bool { return inCallerScope(ctx, ns) && !refused[""] && !refused[ns] }
	return nil
}

func (s *Service) readClaimPods(ctx context.Context, chosen []string, got *memberRead) error {
	want := map[memberRef]bool{}
	for _, o := range got.objects {
		for _, p := range o.owners {
			if p.Group == "" && p.Kind == "Pod" {
				want[memberRef{p.Namespace, p.Name}] = true
			}
		}
	}
	got.read["Pod"] = func(string) bool { return true }
	if len(want) == 0 {
		return nil
	}
	set, err := s.callerPodRowsIn(ctx, chosen, "", false)
	if apierrors.IsForbidden(err) {
		got.read["Pod"] = func(string) bool { return false }
		return nil
	}
	if err != nil {
		return err
	}
	defer set.done()
	labels := appPodLabelKeys(s.gitops)
	for _, p := range set.rows {
		if want[memberRef{p.namespace, p.name}] {
			got.pods[memberRef{p.namespace, p.name}] = memberPod{appPodKeyOf(p, labels), p.created}
		}
	}
	all, namespaces := set.all, set.namespaces
	got.read["Pod"] = func(ns string) bool { return all || slices.Contains(namespaces, ns) }
	return nil
}
