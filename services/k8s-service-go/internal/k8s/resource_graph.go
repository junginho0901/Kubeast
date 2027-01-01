package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	autoscalingv2 "k8s.io/api/autoscaling/v2"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	discoveryv1 "k8s.io/api/discovery/v1"
	networkingv1 "k8s.io/api/networking/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	storagev1 "k8s.io/api/storage/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// Resource Graph edge types
const (
	RGEdgeOwns          = "owns"
	RGEdgeSelects       = "selects"
	RGEdgeMounts        = "mounts"
	RGEdgeRoutes        = "routes"
	RGEdgeBinds         = "binds"
	RGEdgeBoundTo       = "bound_to"
	RGEdgeProvisions    = "provisions"
	RGEdgeHPATargets    = "hpa_targets"
	RGEdgeNetworkPolicy = "network_policy"
	RGEdgeEndpointOf    = "endpoint_of"
	RGEdgeSAUsedBy      = "sa_used_by"
	RGEdgeTLS           = "tls"
)

// rgNode represents a node in the resource graph.
type rgNode struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	Status    string `json:"status"`
	// how the lists draw that status — ok, warn or error (a pod's podHealth, a workload's workloadHealth); empty for a
	// kind the lists give no colour
	Health        string            `json:"health,omitempty"`
	Ready         string            `json:"ready,omitempty"`
	Labels        map[string]string `json:"labels,omitempty"`
	NodeName      string            `json:"nodeName,omitempty"`
	OwnerKind     string            `json:"ownerKind,omitempty"`
	InstanceLabel string            `json:"instanceLabel,omitempty"`
	// a group of objects drawn as one (resource_graph_groups.go): its kind stays the members' kind
	Group     bool     `json:"group,omitempty"`
	Count     int      `json:"count,omitempty"`
	Members   []string `json:"members,omitempty"`
	OwnerName string   `json:"ownerName,omitempty"`
	Restarted int      `json:"restarted,omitempty"`
	// a pod on its node's network: whether a NetworkPolicy applies to it depends on the network plugin
	HostNetwork bool `json:"hostNetwork,omitempty"`
	// what the grouping by application or by a label puts the box under (resource_graph_apps.go); neither is "none"
	GroupKey     string      `json:"groupKey,omitempty"`
	GroupNotRead bool        `json:"groupNotRead,omitempty"`
	app          *gitops.App // the application of GroupKey, grouping by application
}

// rgEdge represents an edge in the resource graph. Count is how many edges a group's edge stands for.
type rgEdge struct {
	Source string `json:"source"`
	Target string `json:"target"`
	Type   string `json:"type"`
	Count  int    `json:"count,omitempty"`
}

func rgNodeID(kind, namespace, name string) string {
	if namespace == "" {
		return fmt.Sprintf("%s//%s", kind, name)
	}
	return fmt.Sprintf("%s/%s/%s", kind, namespace, name)
}

// rgPod is what the graph reads from a pod. Pods are listed podListChunk at a time and kept in this form, so a
// namespace of many pods never holds the full objects.
type rgPod struct {
	name, namespace string
	labels          map[string]string
	owners          []metav1.OwnerReference
	node            string
	status, ready   string // the Pods list's Status and READY (podListView)
	health          uint8
	restarts        int32
	serviceAccount  string
	hostNetwork     bool
	marks           *rgMarks
	// what the pod mounts or reads env from, in the order the graph adds its edges
	refs []rgPodRef
}

// optional: the pod starts without it (configMap/secret optional: true)
type rgPodRef struct {
	kind, name string
	optional   bool
	// the volume of a generic ephemeral claim, which is named <pod>-<volume>
	ephemeral string
}

// rgMarks are the annotations of a pod that can name its application; nil for a pod with none.
type rgMarks struct{ tracking, installation, helmName, helmNamespace string }

const (
	rgInstallationAnnotation  = "argocd.argoproj.io/installation-id"
	rgHelmNameAnnotation      = "meta.helm.sh/release-name"
	rgHelmNamespaceAnnotation = "meta.helm.sh/release-namespace"
)

func podMarks(annotations map[string]string, trackingAnnotation string) *rgMarks {
	if trackingAnnotation == "" {
		trackingAnnotation = gitops.DefaultTrackingAnnotation
	}
	m := rgMarks{annotations[trackingAnnotation], annotations[rgInstallationAnnotation], annotations[rgHelmNameAnnotation], annotations[rgHelmNamespaceAnnotation]}
	if m == (rgMarks{}) {
		return nil
	}
	return &m
}

func (m *rgMarks) annotations(trackingAnnotation string) map[string]string {
	if m == nil {
		return nil
	}
	if trackingAnnotation == "" {
		trackingAnnotation = gitops.DefaultTrackingAnnotation
	}
	return map[string]string{
		trackingAnnotation: m.tracking, rgInstallationAnnotation: m.installation,
		rgHelmNameAnnotation: m.helmName, rgHelmNamespaceAnnotation: m.helmNamespace,
	}
}

// rgReplicaSet is the part of a ReplicaSet the graph reads. A cluster keeps ten old ones for each Deployment, and whole
// they were held until every other kind was read.
type rgReplicaSet struct {
	metav1.ObjectMeta // name, namespace, labels, owners and the annotations that can name its application
	Spec              rgReplicaSetSpec
	Status            rgReplicaSetStatus
}

type rgReplicaSetSpec struct{ Replicas *int32 }

type rgReplicaSetStatus struct{ Replicas, ReadyReplicas, AvailableReplicas int32 }

func toRGReplicaSet(rs *appsv1.ReplicaSet, trackingAnnotation string) rgReplicaSet {
	out := rgReplicaSet{
		ObjectMeta: metav1.ObjectMeta{Name: rs.Name, Namespace: rs.Namespace, Labels: rs.Labels,
			Annotations: podMarks(rs.Annotations, trackingAnnotation).annotations(trackingAnnotation)},
		Status: rgReplicaSetStatus{Replicas: rs.Status.Replicas, ReadyReplicas: rs.Status.ReadyReplicas, AvailableReplicas: rs.Status.AvailableReplicas},
	}
	// a copy: a pointer into the list would keep the whole of it
	if rs.Spec.Replicas != nil {
		replicas := *rs.Spec.Replicas
		out.Spec.Replicas = &replicas
	}
	for _, ref := range rs.OwnerReferences {
		out.OwnerReferences = append(out.OwnerReferences, metav1.OwnerReference{APIVersion: ref.APIVersion, Kind: ref.Kind, Name: ref.Name, Controller: ref.Controller})
	}
	return out
}

func isTrue(b *bool) bool { return b != nil && *b }

func toRGPod(p *corev1.Pod) rgPod {
	health, _ := podHealth(p)
	status, ready, total, _ := podListView(p)
	out := rgPod{
		name: p.Name, namespace: p.Namespace, labels: p.Labels, node: p.Spec.NodeName, hostNetwork: p.Spec.HostNetwork,
		status: status, ready: fmt.Sprintf("%d/%d", ready, total), health: health, serviceAccount: p.Spec.ServiceAccountName,
		marks: podMarks(p.Annotations, gitops.DefaultTrackingAnnotation),
	}
	for _, ref := range p.OwnerReferences {
		out.owners = append(out.owners, metav1.OwnerReference{APIVersion: ref.APIVersion, Kind: ref.Kind, Name: ref.Name, Controller: ref.Controller})
	}
	for _, cs := range p.Status.ContainerStatuses {
		out.restarts += cs.RestartCount
	}
	out.refs = podRefs(p)
	return out
}

// podRefs is what p mounts, reads env from or pulls with, in the order the graph adds its edges.
func podRefs(p *corev1.Pod) []rgPodRef {
	var refs []rgPodRef
	// one ref per object: a second one would count a group's edge twice
	add := func(kind, name string, optional *bool) {
		for i := range refs {
			if refs[i].kind == kind && refs[i].name == name {
				refs[i].optional = refs[i].optional && isTrue(optional)
				return
			}
		}
		refs = append(refs, rgPodRef{kind: kind, name: name, optional: isTrue(optional)})
	}
	required := false
	for _, vol := range p.Spec.Volumes {
		if vol.ConfigMap != nil {
			add("ConfigMap", vol.ConfigMap.Name, vol.ConfigMap.Optional)
		}
		if vol.Secret != nil {
			add("Secret", vol.Secret.SecretName, vol.Secret.Optional)
		}
		if vol.Projected != nil {
			for _, src := range vol.Projected.Sources {
				// every pod with a token has the cluster's CA bundle: not a reference of its own (hygiene and the timeline skip it too)
				if src.ConfigMap != nil && src.ConfigMap.Name != rootCAConfigMap {
					add("ConfigMap", src.ConfigMap.Name, src.ConfigMap.Optional)
				}
				if src.Secret != nil {
					add("Secret", src.Secret.Name, src.Secret.Optional)
				}
			}
		}
		if vol.PersistentVolumeClaim != nil {
			add("PersistentVolumeClaim", vol.PersistentVolumeClaim.ClaimName, &required)
		}
		if vol.Ephemeral != nil {
			add("PersistentVolumeClaim", p.Name+"-"+vol.Name, &required)
			refs[len(refs)-1].ephemeral = vol.Name
		}
	}
	for _, containers := range [][]corev1.Container{p.Spec.InitContainers, p.Spec.Containers} {
		for _, c := range containers {
			for _, ef := range c.EnvFrom {
				if ef.ConfigMapRef != nil {
					add("ConfigMap", ef.ConfigMapRef.Name, ef.ConfigMapRef.Optional)
				}
				if ef.SecretRef != nil {
					add("Secret", ef.SecretRef.Name, ef.SecretRef.Optional)
				}
			}
			for _, env := range c.Env {
				if env.ValueFrom == nil {
					continue
				}
				if ref := env.ValueFrom.ConfigMapKeyRef; ref != nil {
					add("ConfigMap", ref.Name, ref.Optional)
				}
				if ref := env.ValueFrom.SecretKeyRef; ref != nil {
					add("Secret", ref.Name, ref.Optional)
				}
			}
		}
	}
	// a pod starts without a pull secret that is gone
	optional := true
	for _, ref := range p.Spec.ImagePullSecrets {
		add("Secret", ref.Name, &optional)
	}
	return refs
}

// ResourceGraphOptions: GroupPods folds the healthy pods of an owner with more than podGroupMin pods into
// groups (resource_graph_groups.go); GroupBy is the page's grouping, which a group does not cross; Expand names
// groups drawn pod by pod.
type ResourceGraphOptions struct {
	GroupPods bool
	GroupBy   string
	Expand    []string
}

func (o ResourceGraphOptions) cacheKey() string {
	if !o.GroupPods {
		if groupsByMarks(o.GroupBy) {
			return "|by:" + o.GroupBy
		}
		return ""
	}
	expand := slices.Clone(o.Expand)
	slices.Sort(expand)
	return fmt.Sprintf("|groups:%s|%s", o.GroupBy, strings.Join(expand, ","))
}

// rgResources holds all fetched Kubernetes resources.
type rgResources struct {
	pods            []rgPod
	services        []corev1.Service
	configMaps      []corev1.ConfigMap
	secrets         []corev1.Secret
	pvcs            []corev1.PersistentVolumeClaim
	pvs             []corev1.PersistentVolume
	storageClasses  []storagev1.StorageClass
	ingresses       []networkingv1.Ingress
	roleBindings    []rbacv1.RoleBinding
	serviceAccounts []corev1.ServiceAccount
	replicaSets     []rgReplicaSet
	deployments     []appsv1.Deployment
	statefulSets    []appsv1.StatefulSet
	daemonSets      []appsv1.DaemonSet
	jobs            []batchv1.Job
	cronJobs        []batchv1.CronJob
	hpas            []autoscalingv2.HorizontalPodAutoscaler
	networkPolicies []networkingv1.NetworkPolicy
	endpointSlices  []discoveryv1.EndpointSlice
	forbidden       []string // kinds the identity may not list, left out
	gitops          gitops.Config
}

// GetResourceGraph returns a comprehensive resource graph for given namespaces.
// If namespaces is empty, it fetches across all namespaces, or a limited grant's.
// For a caller that reads the answer's parts; one that only sends it takes GetResourceGraphJSON.
func (s *Service) GetResourceGraph(ctx context.Context, namespaces []string, opts ResourceGraphOptions) (map[string]interface{}, error) {
	namespaces = graphNamespaces(ctx, namespaces)
	cacheKey := s.clusterCacheKey(ctx, resourceGraphEntry(namespaces, opts))
	var cached map[string]interface{}
	if s.cache.Get(ctx, cacheKey, &cached) {
		return cached, nil
	}

	// kept until the answer is built and cached
	var place graphPlace
	defer place.done()
	nodeMap, edges, forbidden, err := s.resourceGraphParts(ctx, namespaces, opts, &place)
	if err != nil {
		return nil, err
	}
	result := buildResourceGraphResponse(nodeMap, edges)
	if opts.GroupBy == "app" {
		result["group_names"] = graphGroupNames(nodeMap)
	}
	if len(forbidden) > 0 {
		result["forbidden_kinds"] = forbidden
	}
	s.cache.Set(ctx, cacheKey, result, resourceGraphTTL)
	return result, nil
}

// GetResourceGraphJSON is GetResourceGraph's answer as JSON, encoded once: the bytes kept in the cache are the ones
// answered, and a kept answer is not decoded. A large graph's decoded answer and second encoding were held by every
// reader of it, outside any place.
func (s *Service) GetResourceGraphJSON(ctx context.Context, namespaces []string, opts ResourceGraphOptions) ([]byte, error) {
	namespaces = graphNamespaces(ctx, namespaces)
	cacheKey := s.clusterCacheKey(ctx, resourceGraphEntry(namespaces, opts))
	if body, ok := s.cache.GetEncoded(ctx, cacheKey); ok {
		return body, nil
	}

	// kept until the answer is encoded and cached
	var place graphPlace
	defer place.done()
	nodeMap, edges, forbidden, err := s.resourceGraphParts(ctx, namespaces, opts, &place)
	if err != nil {
		return nil, err
	}
	answer := buildResourceGraphAnswer(nodeMap, edges)
	if opts.GroupBy == "app" {
		answer.GroupNames = graphGroupNames(nodeMap)
	}
	answer.ForbiddenKinds = forbidden
	body, err := json.Marshal(answer)
	place.doneBuilding()
	if err != nil {
		return nil, fmt.Errorf("encode the resource graph: %w", err)
	}
	s.cache.SetEncoded(ctx, cacheKey, body, resourceGraphTTL)
	return body, nil
}

const resourceGraphTTL = 30 * time.Second

// graphNamespaces is the namespaces a graph reads: those asked, else a limited grant's.
func graphNamespaces(ctx context.Context, namespaces []string) []string {
	if len(namespaces) == 0 {
		return scopeFromCtx(ctx)
	}
	return namespaces
}

// resourceGraphEntry names a graph's answer in the cache, before clusterCacheKey says who asked.
func resourceGraphEntry(namespaces []string, opts ResourceGraphOptions) string {
	return fmt.Sprintf("resource-graph|%s%s", strings.Join(namespaces, ","), opts.cacheKey())
}

// resourceGraphParts reads what the graph is made of and draws its boxes and lines, in the graph's turn when it has a
// place. What was read does not leave it, so it is not held while the answer is made and encoded.
func (s *Service) resourceGraphParts(ctx context.Context, namespaces []string, opts ResourceGraphOptions, place *graphPlace) (map[string]rgNode, []rgEdge, []string, error) {
	res, err := s.readResourceGraph(ctx, namespaces, place)
	if err != nil {
		return nil, nil, nil, err
	}
	if err := place.build(ctx); err != nil {
		return nil, nil, nil, err
	}
	nodeMap, edges := buildResourceGraph(res, namespaces, opts)
	return nodeMap, edges, res.forbidden, nil
}

// buildResourceGraph draws the nodes and edges of what was fetched, the pods grouped when opts asks.
func buildResourceGraph(res *rgResources, namespaces []string, opts ResourceGraphOptions) (map[string]rgNode, []rgEdge) {
	// Filter by namespaces if multiple specified
	nsFilter := make(map[string]bool)
	if len(namespaces) > 1 {
		for _, n := range namespaces {
			nsFilter[n] = true
		}
	}
	inScope := func(namespace string) bool {
		if len(nsFilter) == 0 {
			return true
		}
		return nsFilter[namespace]
	}

	nodeMap := make(map[string]rgNode)
	edges := make([]rgEdge, 0, 512)

	addNode := func(n rgNode) {
		if _, exists := nodeMap[n.ID]; !exists {
			nodeMap[n.ID] = n
		}
	}

	// ========== BUILD NODES & EDGES ==========

	edges = buildWorkloadGraph(res, nodeMap, addNode, edges, inScope)

	edges = buildNetworkConfigGraph(res, nodeMap, addNode, edges, inScope)

	edges = buildStorageRBACGraph(res, nodeMap, addNode, edges, inScope)

	markUnlistedRefs(nodeMap, res.forbidden, namespaces)

	if groupsByMarks(opts.GroupBy) {
		fillGroups(nodeMap, res, namespaces, opts.GroupBy, inScope)
	}

	if opts.GroupPods {
		edges = groupPods(nodeMap, edges, res.pods, opts)
	}
	return nodeMap, edges
}

// markUnlistedRefs leaves a referenced node the graph could not check without a status: a Missing ConfigMap,
// Secret or ServiceAccount is one its namespace's list did not have, unless the identity may not list that kind
// there (forbidden: the kind, or "Kind (ns, …)") or the graph did not read that namespace (namespaces, all when empty).
func markUnlistedRefs(nodeMap map[string]rgNode, forbidden []string, namespaces []string) {
	read, refused := graphReads(forbidden, namespaces)
	for id, n := range nodeMap {
		if n.Status == "Missing" && (!read(n.Namespace) || refused(n.Kind, n.Namespace)) {
			n.Status, n.Health = "", ""
			nodeMap[id] = n
		}
	}
}

// graphReads reports whether the graph read a namespace, and whether the identity may not list a kind there
// (forbidden: the kind, or "Kind (ns, …)").
func graphReads(forbidden, namespaces []string) (read func(ns string) bool, refused func(kind, ns string) bool) {
	read = func(ns string) bool { return len(namespaces) == 0 || slices.Contains(namespaces, ns) }
	refused = func(kind, ns string) bool {
		for _, f := range forbidden {
			if f == kind {
				return true
			}
			if rest, ok := strings.CutPrefix(f, kind+" ("); ok && slices.Contains(strings.Split(strings.TrimSuffix(rest, ")"), ", "), ns) {
				return true
			}
		}
		return false
	}
	return read, refused
}

// selectorMatchesStr checks if all key-value pairs in selector exist in labels.
func selectorMatchesStr(selector map[string]string, labels map[string]string) bool {
	if len(selector) == 0 {
		return false
	}
	if len(labels) == 0 {
		return false
	}
	for k, v := range selector {
		if labels[k] != v {
			return false
		}
	}
	return true
}
