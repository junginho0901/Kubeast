package k8s

import (
	"slices"
	"strings"
	"sync"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/tools/cache"
	resourcehelper "k8s.io/component-helpers/resource"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/podrow"
)

// The pod informer (informer_cache.go) keeps a podRow per pod instead of the
// Pod: what a row of the Pods list shows and the counts read, with the strings
// many pods share (namespace, node, phase, status, owner kind) stored once. A
// Pod struct costs some 1.4 KB even with every field empty, so 100 000 pods
// held as stripped Pods passed the k8s-service memory limit; a row with its
// store and index entries is held under podRowMaxBytes by TestPodRowMemory.
type podRow struct {
	name, namespace, rv  string
	node, phase, status  string
	podIP                string
	ownerKind, ownerName string
	healthReason         string
	// for the RuntimeClass, PriorityClass and ClusterRoleBinding drawers' pod lists
	runtimeClass, priorityClass, serviceAccount string
	// what the pod's set shares with it; nil reads as none (common)
	shared *podShared
	// the labels as sorted "key\x1fvalue" pairs joined by "\x1e" — the same string for a set's pods, stored once — for
	// the AI's pod search, which matches label keys and values as it matches names
	labels string
	// the sums of the containers' limits, -1 when a container sets none (Monitoring Pods)
	cpuLimitMilli, memLimitBytes int64
	created, deleted             int64 // unix seconds; deleted 0 = not being deleted
	failedAt                     int64 // unix seconds a Failed pod failed; 0 = not Failed or not told
	ready, containers            uint16
	restarts                     int32
	health                       uint8 // podHealthOK, podHealthWarn, podHealthError
	// the graph's: spec.hostNetwork, and the restarts of the main containers alone
	hostNetwork    bool
	statusRestarts int32
}

// podShared is what a set's pods have alike, kept once per set so a row holds a pointer instead of five strings.
type podShared struct {
	// the GenerateName Calico names a pod set by and the workload the Hubble agent names (agentWorkload)
	generateName, workloadKind, workloadName string
	// what the pod names (podrow.ReferenceNames) joined by refSeparator, for the ConfigMap and Secret drawers' tables
	configMaps, secrets string
	// the owner's API group, and the annotations an application is read from (rgMarks joined by refSeparator), for the
	// Applications screen
	ownerGroup, marks string
	// the GPUs the pod asks for of each company (gpuCountsOf), for the GPU screens
	gpus gpuCounts
	// the owners and what is named, for the Resource Graph (graphPodFields)
	graph string
}

const refSeparator = "\x1f"

var noShared podShared

func (r *podRow) common() *podShared {
	if r.shared == nil {
		return &noShared
	}
	return r.shared
}

// refsHold reports whether refs, names joined by refSeparator, holds name.
func refsHold(refs, name string) bool {
	for refs != "" {
		head, rest, _ := strings.Cut(refs, refSeparator)
		if head == name {
			return true
		}
		refs = rest
	}
	return false
}

// GetObjectMeta lets the store key and index the row (meta.Accessor).
func (r *podRow) GetObjectMeta() metav1.Object {
	return &metav1.ObjectMeta{Name: r.name, Namespace: r.namespace, ResourceVersion: r.rv}
}

// podNodeIndex keys the rows by their node, "" for the pods not scheduled: a Cluster View box reads its node's rows
// through it, as Kubernetes' DaemonSet and node lifecycle controllers look up a node's pods (AddPodNodeNameIndexer).
const podNodeIndex = "node"

func podRowNode(obj interface{}) ([]string, error) {
	if r, ok := obj.(*podRow); ok {
		return []string{r.node}, nil
	}
	return nil, nil
}

// podRowIndexers are the pod store's indexes: the namespace index every informer of the factory has and podNodeIndex.
func podRowIndexers() cache.Indexers {
	return cache.Indexers{cache.NamespaceIndex: cache.MetaNamespaceIndexFunc, podNodeIndex: podRowNode}
}

// sameView reports whether two rows show the same thing; a new
// resourceVersion alone (a probe time, a condition's heartbeat) does not count.
func (r *podRow) sameView(o *podRow) bool {
	a, b := *r, *o
	a.rv, b.rv = "", ""
	return a == b
}

// interner returns one copy of each string it is given. It only grows, so it
// takes the strings few distinct values cover; it goes with its informer set,
// which stops after overviewIdleTimeout without a request.
type interner struct {
	mu     sync.Mutex
	m      map[string]string
	shared map[podShared]*podShared
}

func newInterner() *interner {
	return &interner{m: map[string]string{}, shared: map[podShared]*podShared{}}
}

// share returns one copy of each podShared it is given, its strings each stored once.
func (in *interner) share(v podShared) *podShared {
	if v == noShared {
		return nil
	}
	v = podShared{in.get(v.generateName), in.get(v.workloadKind), in.get(v.workloadName), in.get(v.configMaps), in.get(v.secrets), in.get(v.ownerGroup), in.get(v.marks), v.gpus, in.get(v.graph)}
	in.mu.Lock()
	defer in.mu.Unlock()
	if p, ok := in.shared[v]; ok {
		return p
	}
	p := &v
	in.shared[v] = p
	return p
}

func (in *interner) get(s string) string {
	if s == "" {
		return ""
	}
	in.mu.Lock()
	defer in.mu.Unlock()
	if v, ok := in.m[s]; ok {
		return v
	}
	s = strings.Clone(s)
	in.m[s] = s
	return s
}

func toPodRow(p *corev1.Pod, in *interner) *podRow {
	r := &podRow{
		name:      p.Name,
		namespace: in.get(p.Namespace),
		rv:        p.ResourceVersion,
		node:      in.get(p.Spec.NodeName),
		phase:     in.get(string(p.Status.Phase)),
		podIP:     p.Status.PodIP,
		created:   p.CreationTimestamp.Unix(),
	}
	if p.CreationTimestamp.IsZero() {
		r.created = 0
	}
	if p.DeletionTimestamp != nil {
		r.deleted = p.DeletionTimestamp.Unix()
	}
	status, ready, total, restarts := podListView(p)
	r.ready, r.containers, r.restarts = uint16(ready), uint16(total), restarts
	r.status = in.get(status)
	r.hostNetwork = p.Spec.HostNetwork
	for _, c := range p.Status.ContainerStatuses {
		r.statusRestarts += c.RestartCount
	}
	if p.Spec.RuntimeClassName != nil {
		r.runtimeClass = in.get(*p.Spec.RuntimeClassName)
	}
	r.priorityClass = in.get(p.Spec.PriorityClassName)
	r.serviceAccount = in.get(p.Spec.ServiceAccountName)
	r.cpuLimitMilli, r.memLimitBytes = podLimits(p)
	r.labels = in.get(podLabelPairs(p.Labels))
	cms, secrets := podrow.ReferenceNames(&p.Spec)
	shared := podShared{generateName: p.GenerateName, configMaps: strings.Join(cms, refSeparator), secrets: strings.Join(secrets, refSeparator), gpus: gpuCountsOf(p), graph: graphPodFields(p)}
	if w, ok := agentWorkload(p); ok {
		shared.workloadKind, shared.workloadName = w.Kind, w.Name
	}
	if m := podMarks(p.Annotations, podTrackingAnnotation); m != nil {
		shared.marks = strings.Join([]string{m.tracking, m.installation, m.helmName, m.helmNamespace}, refSeparator)
	}
	if ref := podOwnerRef(p); ref != nil {
		shared.ownerGroup = appOwner(ref.APIVersion, ref.Kind, "", "").Group
	}
	r.shared = in.share(shared)
	h, reason := podHealth(p)
	r.health, r.healthReason = h, in.get(reason)
	if p.Status.Phase == corev1.PodFailed {
		r.failedAt = podFailedAt(p)
	}
	if ref := podOwnerRef(p); ref != nil {
		r.ownerKind, r.ownerName = in.get(ref.Kind), ref.Name
	}
	return r
}

// podFailedAt is the latest of when a container of p ended and when a condition that a failure changes did; 0 when none
// is told. Other conditions, as a readiness gate's, may be written long after.
func podFailedAt(p *corev1.Pod) int64 {
	var at int64
	for _, list := range [][]corev1.ContainerStatus{p.Status.InitContainerStatuses, p.Status.ContainerStatuses} {
		for _, c := range list {
			if t := c.State.Terminated; t != nil && !t.FinishedAt.IsZero() {
				at = max(at, t.FinishedAt.Unix())
			}
		}
	}
	for _, c := range p.Status.Conditions {
		switch c.Type {
		case corev1.PodReady, corev1.ContainersReady, corev1.PodInitialized, corev1.PodScheduled, corev1.DisruptionTarget:
		default:
			continue
		}
		if !c.LastTransitionTime.IsZero() {
			at = max(at, c.LastTransitionTime.Unix())
		}
	}
	return at
}

// podOwnerRef is the pod's controller, else its first owner.
func podOwnerRef(p *corev1.Pod) *metav1.OwnerReference {
	if ref := metav1.GetControllerOfNoCopy(p); ref != nil {
		return ref
	}
	if len(p.OwnerReferences) > 0 {
		return &p.OwnerReferences[0]
	}
	return nil
}

func podLabelPairs(labels map[string]string) string {
	if len(labels) == 0 {
		return ""
	}
	pairs := make([]string, 0, len(labels))
	for k, v := range labels {
		pairs = append(pairs, k+"\x1f"+v)
	}
	slices.Sort(pairs)
	return strings.Join(pairs, "\x1e")
}

// podLimits is the pod's cpu and memory limit as the kubelet sizes its cgroup (component-helpers PodLimits: the
// pod-level limit when spec.resources sets one, else the containers' with sidecars added and init containers at
// their peak; the RuntimeClass overhead the kubelet adds is left out, as the containers' usage it is shown against
// leaves it out), or -1 when the kubelet sets none (ResourceConfigForPod, release-1.37: no pod-level
// limit and any container, init containers included, without one or with 0) — the pod may use what the node has:
// the Monitoring page's limit columns (/metrics/pods?with_limits=1).
func podLimits(p *corev1.Pod) (cpuMilli, memBytes int64) {
	if len(p.Spec.Containers) == 0 {
		return -1, -1
	}
	lim := resourcehelper.PodLimits(p, resourcehelper.PodResourcesOptions{ExcludeOverhead: true})
	bounded := func(name corev1.ResourceName) bool {
		if p.Spec.Resources != nil {
			if q, ok := p.Spec.Resources.Limits[name]; ok && !q.IsZero() {
				return true
			}
		}
		for _, c := range slices.Concat(p.Spec.InitContainers, p.Spec.Containers) {
			if q, ok := c.Resources.Limits[name]; !ok || q.IsZero() {
				return false
			}
		}
		return true
	}
	cpuMilli, memBytes = -1, -1
	if q, ok := lim[corev1.ResourceCPU]; ok && bounded(corev1.ResourceCPU) {
		cpuMilli = q.MilliValue()
	}
	if q, ok := lim[corev1.ResourceMemory]; ok && bounded(corev1.ResourceMemory) {
		memBytes = q.Value()
	}
	return cpuMilli, memBytes
}

// podStatusTerminating is the Status of a pod being deleted that has not finished.
const podStatusTerminating = podrow.StatusTerminating

// podListView is a pod's Status, READY and RESTARTS as kubectl prints them (podrow.ListView, which the live list updates
// read too); the Pods list, the pod detail, the drawers' pod tables, the GPU pods and the Resource Graph's pod boxes all
// show these.
func podListView(p *corev1.Pod) (status string, ready, total int, restarts int32) {
	return podrow.ListView(p)
}

// Cluster View's card colour (frontend pages/cluster-view/podHealth.tsx
// getPodHealth), kept on the row so the node map can colour every pod without
// the pods: TestPodHealthFixture writes the cases the page's own function is
// checked against.
const (
	podHealthOK uint8 = iota
	podHealthWarn
	podHealthError
)

var (
	podErrorReasons = []string{
		"CrashLoopBackOff", "ImagePullBackOff", "ErrImagePull", "CreateContainerConfigError", "CreateContainerError",
		"RunContainerError", "ContainerCannotRun", "InvalidImageName", "ImageInspectError", "RegistryUnavailable",
		"ErrImageNeverPull", "OOMKilled", "Error",
	}
	podWarnReasons = []string{"ContainerCreating", "PodInitializing", "Pending", "NotReady"}
)

func pickReason(reasons, priority []string) string {
	for _, p := range priority {
		if slices.Contains(reasons, p) {
			return p
		}
	}
	if len(reasons) > 0 {
		return reasons[0]
	}
	return ""
}

func isCompletedReason(r string) bool { return r == "Completed" || r == "Succeeded" }

// podHealth is getPodHealth over the pod as formatPodDetail sends it: being
// deleted is a warning; an error reason (or phase Failed) is an error, where a
// reason the warning list names is never taken for one; Pending and Unknown
// warn; a Succeeded pod is fine; init containers not done, containers not
// ready or a waiting reason warn. A sidecar counts as a container, as in READY.
func podHealth(p *corev1.Pod) (uint8, string) {
	phase := listPhase(p)
	if p.DeletionTimestamp != nil {
		return podHealthWarn, "Terminating"
	}
	statusReason := ""
	if r := formattedReason(p); !isCompletedReason(r) {
		statusReason = r
	}
	byName := func(statuses []corev1.ContainerStatus, name string) *corev1.ContainerStatus {
		for i := range statuses {
			if statuses[i].Name == name {
				return &statuses[i]
			}
		}
		return nil
	}
	reasonsOf := func(containers []corev1.Container, statuses []corev1.ContainerStatus) (waiting, terminated []string) {
		for _, c := range containers {
			cs := byName(statuses, c.Name)
			if cs == nil {
				continue
			}
			if w := cs.State.Waiting; w != nil && strings.TrimSpace(w.Reason) != "" {
				waiting = append(waiting, w.Reason)
			}
			if t := cs.State.Terminated; t != nil && strings.TrimSpace(t.Reason) != "" && !isCompletedReason(t.Reason) {
				terminated = append(terminated, t.Reason)
			}
		}
		return waiting, terminated
	}
	waiting, terminated := reasonsOf(p.Spec.Containers, p.Status.ContainerStatuses)
	initContainers := p.Spec.InitContainers
	if phase == string(corev1.PodSucceeded) {
		// the kubelet leaves sidecars out of the phase and stops them when the containers end, on SIGTERM's exit code
		initContainers = slices.DeleteFunc(slices.Clone(initContainers), func(c corev1.Container) bool { return podrow.Sidecar(&c) })
	}
	initWaiting, initTerminated := reasonsOf(initContainers, p.Status.InitContainerStatuses)

	var candidates []string
	for _, list := range [][]string{{statusReason}, initWaiting, initTerminated, waiting, terminated} {
		for _, r := range list {
			if r != "" && !slices.Contains(podWarnReasons, r) {
				candidates = append(candidates, r)
			}
		}
	}
	if r := pickReason(candidates, podErrorReasons); r != "" || phase == string(corev1.PodFailed) {
		if r == "" {
			r = "Failed"
		}
		return podHealthError, r
	}

	ready, total := 0, len(p.Spec.Containers)
	for _, c := range p.Spec.Containers {
		if cs := byName(p.Status.ContainerStatuses, c.Name); cs != nil && cs.Ready {
			ready++
		}
	}
	initNotReady := false
	for i := range p.Spec.InitContainers {
		c := &p.Spec.InitContainers[i]
		cs := byName(p.Status.InitContainerStatuses, c.Name)
		sidecar := podrow.Sidecar(c)
		if sidecar {
			total++
			if cs != nil && cs.Ready {
				ready++
			}
		}
		// a sidecar is meant to keep running: once started it holds nothing back, as in kubectl's printPod
		if cs == nil || (sidecar && cs.Started != nil && *cs.Started) {
			continue
		}
		s := cs.State
		if s.Waiting != nil || s.Running != nil || (s.Terminated != nil && s.Terminated.ExitCode != 0) {
			initNotReady = true
		}
	}
	switch {
	case phase == string(corev1.PodPending) || phase == string(corev1.PodUnknown):
		return podHealthWarn, phase
	case phase == string(corev1.PodSucceeded):
		return podHealthOK, "Succeeded"
	case initNotReady:
		if r := pickReason(initWaiting, podWarnReasons); r != "" {
			return podHealthWarn, r
		}
		return podHealthWarn, "PodInitializing"
	case total > 0 && ready < total:
		if r := pickReason(waiting, podWarnReasons); r != "" {
			return podHealthWarn, r
		}
		return podHealthWarn, "NotReady"
	}
	if r := pickReason(waiting, podWarnReasons); r != "" {
		return podHealthWarn, r
	}
	return podHealthOK, phase
}

// listPhase is the page's `pod.phase || pod.status || 'Unknown'` over
// formatPodDetail's fields.
func listPhase(p *corev1.Pod) string {
	if p.Status.Phase != "" {
		return string(p.Status.Phase)
	}
	status, _, _, _ := podListView(p)
	return status
}

// formattedReason is formatPodDetail's status_reason: the pod's reason, else
// the first container status waiting before any terminated one.
func formattedReason(p *corev1.Pod) string {
	if p.Status.Reason != "" {
		return p.Status.Reason
	}
	for _, cs := range p.Status.ContainerStatuses {
		if w := cs.State.Waiting; w != nil && w.Reason != "" {
			return w.Reason
		}
		if t := cs.State.Terminated; t != nil && t.Reason != "" {
			break
		}
	}
	return ""
}
