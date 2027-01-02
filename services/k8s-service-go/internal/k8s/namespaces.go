package k8s

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	resourcehelper "k8s.io/component-helpers/resource"

	limitrangerow "github.com/junginho0901/kubeast/services/k8s-service-go/internal/limitrange"
	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
)

// GetNamespaces returns all namespaces.
func (s *Service) GetNamespaces(ctx context.Context) ([]map[string]interface{}, error) {
	// A namespace-scoped grant: the list is the grant itself (the cluster would
	// refuse "list namespaces" for a group bound per namespace). Each entry is
	// what the user's own read of it gives when the cluster allows it, so status
	// and labels show.
	if scope := scopeFromCtx(ctx); len(scope) > 0 {
		result, ok := s.cachedScopedNamespaces(ctx, scope)
		if !ok {
			cs := s.clientsetCtx(ctx)
			if cs == nil {
				return nil, errNotLoaded
			}
			result = make([]map[string]interface{}, len(scope))
			sideBySide(len(scope), func(i int) {
				var read *corev1.Namespace
				if ns, err := cs.CoreV1().Namespaces().Get(ctx, scope[i], metav1.GetOptions{}); err == nil {
					read = ns
				}
				result[i] = grantNamespaceRow(scope[i], read)
			})
		}
		// rows of a request that left are the grant's guesses, not what the cluster said
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		return result, nil
	}
	if rows, ok := s.cachedNamespaces(ctx); ok {
		return rows, nil
	}
	nsList, err := s.clientsetCtx(ctx).CoreV1().Namespaces().List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, fmt.Errorf("list namespaces: %w", err)
	}

	result := make([]map[string]interface{}, 0, len(nsList.Items))
	for _, ns := range nsList.Items {
		result = append(result, map[string]interface{}{
			"name":       ns.Name,
			"status":     string(ns.Status.Phase),
			"created_at": toISO(&ns.CreationTimestamp),
			"labels":     ns.Labels,
		})
	}
	return result, nil
}

// GetNamespaceNames is GetNamespaces for a picker, which shows names only. A namespace-scoped grant's names are the
// grant itself, which GetNamespaces gives whatever the cluster answers, so the cluster is not asked about them; anyone
// else gets GetNamespaces' answer, as which names there are is the cluster's to say.
func (s *Service) GetNamespaceNames(ctx context.Context) ([]map[string]interface{}, error) {
	scope := scopeFromCtx(ctx)
	if len(scope) == 0 {
		return s.GetNamespaces(ctx)
	}
	if s.clientsetCtx(ctx) == nil {
		return nil, errNotLoaded
	}
	rows := make([]map[string]interface{}, len(scope))
	for i, name := range scope {
		rows[i] = map[string]interface{}{"name": name}
	}
	return rows, nil
}

// namespaceUnreadable is the status of a grant's namespace the cluster gave nothing for. A refused read hides whether
// it exists, so a refused, missing and failed read say the same.
const namespaceUnreadable = "Unreadable"

// grantNamespaceRow is a grant's namespace as the user's read of it gave it, or with what the grant says and the
// status namespaceUnreadable when the cluster gave nothing (nil).
func grantNamespaceRow(name string, ns *corev1.Namespace) map[string]interface{} {
	if ns == nil {
		return map[string]interface{}{"name": name, "status": namespaceUnreadable, "created_at": "", "labels": map[string]string{}}
	}
	return map[string]interface{}{"name": name, "status": string(ns.Status.Phase), "created_at": toISO(&ns.CreationTimestamp), "labels": ns.Labels}
}

// cachedScopedNamespaces is a grant's namespaces from the informers, each one the user's own read of it would give:
// the namespace as the informers hold it where the cluster lets the user read it (mayGetNamespace, the read's own
// question, remembered as the other checks), else the grant's row, as a refused, missing or failed read leaves it.
// ok=false, when the informers have not synced, leaves them to reads as the user.
func (s *Service) cachedScopedNamespaces(ctx context.Context, scope []string) ([]map[string]interface{}, bool) {
	b := s.bundleForCtx(ctx)
	if b == nil || b.authz == nil {
		return nil, false
	}
	ci := b.syncedInformers() // not started or waited for here, as for cachedNamespaces
	if ci == nil {
		return nil, false
	}
	accesstrail.Cached(ctx, "namespaces (watched as "+overviewCacheUser+")")
	ci.touch()
	rows := make([]map[string]interface{}, len(scope))
	sideBySide(len(scope), func(i int) {
		var held *corev1.Namespace
		if ok, err := s.mayGetNamespace(ctx, b, scope[i]); err == nil && ok {
			if o, exists, _ := ci.namespaces.GetByKey(scope[i]); exists {
				held, _ = o.(*corev1.Namespace)
			}
		}
		rows[i] = grantNamespaceRow(scope[i], held)
	})
	return rows, true
}

// cachedNamespaces is the informers' namespaces by name, as a list returns them, for a caller the cluster lets list namespaces; ok=false leaves it to a list as the caller.
func (s *Service) cachedNamespaces(ctx context.Context) ([]map[string]interface{}, bool) {
	b := s.bundleForCtx(ctx)
	if b == nil {
		return nil, false
	}
	ci := b.syncedInformers() // not started or waited for here, which would make the list slower than the caller's own
	if ci == nil {
		return nil, false
	}
	if ok, err := s.mayListShown(ctx, b, "", "namespaces", ""); err != nil || !ok {
		return nil, false
	}
	accesstrail.Cached(ctx, "namespaces (watched as "+overviewCacheUser+")")
	ci.touch()
	objs := ci.namespaces.List()
	namespaces := make([]*corev1.Namespace, 0, len(objs))
	for _, o := range objs {
		if ns, ok := o.(*corev1.Namespace); ok {
			namespaces = append(namespaces, ns)
		}
	}
	slices.SortFunc(namespaces, func(a, b *corev1.Namespace) int { return strings.Compare(a.Name, b.Name) })
	rows := make([]map[string]interface{}, 0, len(namespaces))
	for _, ns := range namespaces {
		rows = append(rows, map[string]interface{}{"name": ns.Name, "status": string(ns.Status.Phase), "created_at": toISO(&ns.CreationTimestamp), "labels": ns.Labels})
	}
	return rows, true
}

// namespacePodSummary is what the Namespace drawer shows of its pods without listing them: how many, how many per
// phase, and the cpu and memory requests and limits of the pods still running or waiting (Summed of them), summed
// as the namespace's ResourceQuota counts them in its used.
type namespacePodSummary struct {
	Total          int            `json:"total"`
	Summed         int            `json:"summed_pods"`
	Phases         map[string]int `json:"phases"`
	CPURequestsM   int64          `json:"cpu_requests_millicores"`
	CPULimitsM     int64          `json:"cpu_limits_millicores"`
	MemoryRequests int64          `json:"memory_requests_bytes"`
	MemoryLimits   int64          `json:"memory_limits_bytes"`
}

func (n *namespacePodSummary) add(p *corev1.Pod) {
	if n.Phases == nil {
		n.Phases = map[string]int{}
	}
	n.Total++
	phase := string(p.Status.Phase)
	if phase == "" {
		phase = "Unknown"
	}
	n.Phases[phase]++
	// A finished pod holds nothing: as the quota's used and kubectl describe node count, only pods not Succeeded or
	// Failed are summed, each with Kubernetes' own effective requests and limits (init and sidecar containers, pod
	// overhead and pod-level resources included).
	if p.Status.Phase == corev1.PodSucceeded || p.Status.Phase == corev1.PodFailed {
		return
	}
	n.Summed++
	req := resourcehelper.PodRequests(p, resourcehelper.PodResourcesOptions{})
	lim := resourcehelper.PodLimits(p, resourcehelper.PodResourcesOptions{})
	n.CPURequestsM += req.Cpu().MilliValue()
	n.CPULimitsM += lim.Cpu().MilliValue()
	n.MemoryRequests += req.Memory().Value()
	n.MemoryLimits += lim.Memory().Value()
}

// DescribeNamespace returns detailed info about a namespace.
func (s *Service) DescribeNamespace(ctx context.Context, name string) (map[string]interface{}, error) {
	// Fetch all data in parallel using WaitGroup
	var ns *corev1.Namespace
	var events *corev1.EventList
	var quotas *corev1.ResourceQuotaList
	var limits *corev1.LimitRangeList
	var nsErr, eventsErr, quotasErr, limitsErr error
	var svcCount, depCount, cmCount, secretCount *int
	var pods namespacePodSummary
	var podsErr error

	// The counts come from one item and the API server's remaining count, the pods a page at a time: a namespace of
	// 50 000 pods listed whole took k8s-service past 512 Mi from one drawer.
	cs := s.clientsetCtx(ctx)
	var wg sync.WaitGroup
	wg.Add(9)
	go func() {
		defer wg.Done()
		ns, nsErr = cs.CoreV1().Namespaces().Get(ctx, name, metav1.GetOptions{})
	}()
	go func() {
		defer wg.Done()
		podsErr = eachPod(ctx, cs.CoreV1(), name, metav1.ListOptions{}, pods.add)
	}()
	go func() {
		defer wg.Done()
		svcCount = counted(countList(func(o metav1.ListOptions) (int, metav1.ListMeta, error) {
			l, err := cs.CoreV1().Services(name).List(ctx, o)
			if err != nil {
				return 0, metav1.ListMeta{}, err
			}
			return len(l.Items), l.ListMeta, nil
		}))
	}()
	go func() {
		defer wg.Done()
		depCount = counted(countList(func(o metav1.ListOptions) (int, metav1.ListMeta, error) {
			l, err := cs.AppsV1().Deployments(name).List(ctx, o)
			if err != nil {
				return 0, metav1.ListMeta{}, err
			}
			return len(l.Items), l.ListMeta, nil
		}))
	}()
	go func() {
		defer wg.Done()
		cmCount = counted(countList(func(o metav1.ListOptions) (int, metav1.ListMeta, error) {
			l, err := cs.CoreV1().ConfigMaps(name).List(ctx, o)
			if err != nil {
				return 0, metav1.ListMeta{}, err
			}
			return len(l.Items), l.ListMeta, nil
		}))
	}()
	go func() {
		defer wg.Done()
		secretCount = counted(countList(func(o metav1.ListOptions) (int, metav1.ListMeta, error) {
			l, err := cs.CoreV1().Secrets(name).List(ctx, o)
			if err != nil {
				return 0, metav1.ListMeta{}, err
			}
			return len(l.Items), l.ListMeta, nil
		}))
	}()
	go func() {
		defer wg.Done()
		quotas, quotasErr = s.clientsetCtx(ctx).CoreV1().ResourceQuotas(name).List(ctx, metav1.ListOptions{})
	}()
	go func() {
		defer wg.Done()
		limits, limitsErr = s.clientsetCtx(ctx).CoreV1().LimitRanges(name).List(ctx, metav1.ListOptions{})
	}()
	go func() {
		defer wg.Done()
		events, eventsErr = s.objectEvents(ctx, name, "Namespace", name)
	}()
	wg.Wait()

	if nsErr != nil {
		return nil, fmt.Errorf("get namespace %s: %w", name, nsErr)
	}

	quotaList := make([]map[string]interface{}, 0)
	if quotasErr == nil && quotas != nil {
		quotaList = buildQuotaList(quotas.Items)
	}
	limitList := make([]map[string]interface{}, 0)
	if limitsErr == nil && limits != nil {
		limitList = buildLimitRangeList(limits.Items)
	}

	res := map[string]interface{}{
		"name":             ns.Name,
		"status":           string(ns.Status.Phase),
		"labels":           ns.Labels,
		"annotations":      ns.Annotations,
		"created_at":       toISO(&ns.CreationTimestamp),
		"uid":              string(ns.UID),
		"resource_version": ns.ResourceVersion,
		"finalizers":       ns.Finalizers,
		// a kind that could not be listed has no count (null)
		"resource_counts": map[string]*int{
			"pods":        counted(pods.Total, podsErr),
			"services":    svcCount,
			"deployments": depCount,
			"configmaps":  cmCount,
			"secrets":     secretCount,
		},
		"resource_quotas": quotaList,
		"limit_ranges":    limitList,
	}
	if podsErr == nil {
		res["pod_summary"] = pods
	}

	// Deletion timestamp
	if ns.DeletionTimestamp != nil {
		res["deletion_timestamp"] = toISO(ns.DeletionTimestamp)
	}

	// Owner references
	owners := make([]map[string]interface{}, 0, len(ns.OwnerReferences))
	for _, or := range ns.OwnerReferences {
		owner := map[string]interface{}{
			"kind": or.Kind,
			"name": or.Name,
			"uid":  string(or.UID),
		}
		if or.Controller != nil && *or.Controller {
			owner["controller"] = true
		}
		owners = append(owners, owner)
	}
	res["owner_references"] = owners

	// Conditions
	conditions := make([]map[string]interface{}, 0, len(ns.Status.Conditions))
	for _, c := range ns.Status.Conditions {
		conditions = append(conditions, map[string]interface{}{
			"type":                 string(c.Type),
			"status":               string(c.Status),
			"reason":               c.Reason,
			"message":              c.Message,
			"last_transition_time": toISO(&c.LastTransitionTime),
		})
	}
	res["conditions"] = conditions

	// Events
	setEvents(res, events, eventsErr, about(ns.UID))

	return res, nil
}

// GetNamespaceYAML returns namespace manifest as YAML.
func (s *Service) GetNamespaceYAML(ctx context.Context, name string, forceRefresh bool) (string, error) {
	gvr := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "namespaces"}
	return s.GetResourceYAML(ctx, gvr, "", name, forceRefresh)
}

// CreateNamespace creates a new namespace.
func (s *Service) CreateNamespace(ctx context.Context, name string, labels map[string]string) (map[string]interface{}, error) {
	ns := &corev1.Namespace{
		ObjectMeta: metav1.ObjectMeta{
			Name:   name,
			Labels: labels,
		},
	}
	created, err := s.clientsetCtx(ctx).CoreV1().Namespaces().Create(ctx, ns, metav1.CreateOptions{})
	if err != nil {
		return nil, fmt.Errorf("create namespace %s: %w", name, err)
	}
	return map[string]interface{}{
		"name":       created.Name,
		"status":     string(created.Status.Phase),
		"created_at": toISO(&created.CreationTimestamp),
		"labels":     created.Labels,
	}, nil
}

// DeleteNamespace deletes a namespace.
func (s *Service) DeleteNamespace(ctx context.Context, name string) error {
	return s.clientsetCtx(ctx).CoreV1().Namespaces().Delete(ctx, name, metav1.DeleteOptions{})
}

// GetNamespaceResourceQuotas lists resource quotas in a namespace.
func (s *Service) GetNamespaceResourceQuotas(ctx context.Context, namespace string) ([]map[string]interface{}, error) {
	quotas, err := s.clientsetCtx(ctx).CoreV1().ResourceQuotas(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, fmt.Errorf("list resource quotas: %w", err)
	}

	result := make([]map[string]interface{}, 0, len(quotas.Items))
	for _, q := range quotas.Items {
		hard := make(map[string]string)
		used := make(map[string]string)
		for k, v := range q.Status.Hard {
			hard[string(k)] = v.String()
		}
		for k, v := range q.Status.Used {
			used[string(k)] = v.String()
		}
		result = append(result, map[string]interface{}{
			"name":       q.Name,
			"namespace":  q.Namespace,
			"hard":       hard,
			"used":       used,
			"created_at": toISO(&q.CreationTimestamp),
		})
	}
	return result, nil
}

// GetNamespaceLimitRanges lists limit ranges in a namespace.
func (s *Service) GetNamespaceLimitRanges(ctx context.Context, namespace string) ([]map[string]interface{}, error) {
	limits, err := s.clientsetCtx(ctx).CoreV1().LimitRanges(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, fmt.Errorf("list limit ranges: %w", err)
	}

	result := make([]map[string]interface{}, 0, len(limits.Items))
	for _, l := range limits.Items {
		items := buildLimitItems(l.Spec.Limits)
		result = append(result, map[string]interface{}{
			"name":       l.Name,
			"namespace":  l.Namespace,
			"limits":     items,
			"created_at": toISO(&l.CreationTimestamp),
		})
	}
	return result, nil
}

// GetNamespaceOwnedPods lists pods in a namespace, a page at a time: only the rows stay, not the pods (50 000 pods
// as one list took k8s-service past 512 Mi). A row says what the Pods list says of the pod, with its phase beside it.
func (s *Service) GetNamespaceOwnedPods(ctx context.Context, namespace string) ([]map[string]interface{}, error) {
	result := make([]map[string]interface{}, 0)
	err := eachPod(ctx, s.clientsetCtx(ctx).CoreV1(), namespace, metav1.ListOptions{}, func(p *corev1.Pod) {
		status, ready, total, restarts := podListView(p)
		result = append(result, map[string]interface{}{
			"name":          p.Name,
			"namespace":     p.Namespace,
			"status":        status,
			"phase":         string(p.Status.Phase),
			"ready":         fmt.Sprintf("%d/%d", ready, total),
			"restart_count": restarts,
			"restarts":      restarts,
			"node_name":     p.Spec.NodeName,
			"node":          p.Spec.NodeName,
			"created_at":    toISO(&p.CreationTimestamp),
		})
	})
	if err != nil {
		return nil, fmt.Errorf("list pods in %s: %w", namespace, err)
	}
	return result, nil
}

// editedStrings is a namespace's labels or annotations after a save: a key the text names is set, one it names with no value
// or that left the text the edit began from is removed, and one with a protected prefix is left as it is.
func editedStrings(current map[string]string, edited, opened map[string]interface{}) map[string]string {
	if current == nil {
		current = make(map[string]string)
	}
	for k, v := range edited {
		if isProtectedKey(k) {
			continue
		}
		if v == nil {
			delete(current, k)
			continue
		}
		current[k] = fmt.Sprintf("%v", v)
	}
	for k := range opened {
		if _, kept := edited[k]; !kept && !isProtectedKey(k) {
			delete(current, k)
		}
	}
	return current
}

// editedNamespace is the namespace as a save of the YAML would write it, and the namespace as it is now: its labels and
// annotations as the text says. A save and its preview (PreviewNamespaceYAML) work it out here.
func (s *Service) editedNamespace(ctx context.Context, name, opened, yamlStr string) (edited, live *corev1.Namespace, err error) {
	ns, err := s.clientsetCtx(ctx).CoreV1().Namespaces().Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, nil, fmt.Errorf("get namespace %s: %w", name, err)
	}

	live = ns.DeepCopy()

	parsed, err := editedObject(yamlStr)
	if err != nil {
		return nil, nil, err
	}

	metadata, ok := parsed["metadata"].(map[string]interface{})
	if !ok {
		return nil, nil, badInput("metadata not set: a Namespace's labels and annotations are written under metadata")
	}

	openedMetadata, _ := openedObject(opened)["metadata"].(map[string]interface{})
	stringsOf := func(from map[string]interface{}, key string) map[string]interface{} {
		values, _ := from[key].(map[string]interface{})
		return values
	}
	ns.Labels = editedStrings(ns.Labels, stringsOf(metadata, "labels"), stringsOf(openedMetadata, "labels"))
	ns.Annotations = editedStrings(ns.Annotations, stringsOf(metadata, "annotations"), stringsOf(openedMetadata, "annotations"))

	return ns, live, nil
}

// ApplyNamespaceYAML applies labels/annotations from a YAML string to a namespace.
// Protected keys with kubernetes.io/ and metadata.k8s.io/ prefixes are not modified.
func (s *Service) ApplyNamespaceYAML(ctx context.Context, name, opened, yamlStr string) (map[string]interface{}, error) {
	ns, _, err := s.editedNamespace(ctx, name, opened, yamlStr)
	if err != nil {
		return nil, err
	}

	updated, err := s.clientsetCtx(ctx).CoreV1().Namespaces().Update(ctx, ns, metav1.UpdateOptions{})
	if err != nil {
		return nil, fmt.Errorf("update namespace %s: %w", name, err)
	}

	s.dropCached(ctx, yamlCacheKey(corev1.Resource("namespaces"), "", name))

	return map[string]interface{}{
		"name":        updated.Name,
		"status":      string(updated.Status.Phase),
		"labels":      updated.Labels,
		"annotations": updated.Annotations,
		"created_at":  toISO(&updated.CreationTimestamp),
		// an update that changed nothing is not written: the version read before it stays
		"unchanged": updated.ResourceVersion == ns.ResourceVersion,
	}, nil
}

// isProtectedKey checks if a label/annotation key is protected from modification.
func isProtectedKey(key string) bool {
	return strings.Contains(key, "kubernetes.io/") || strings.Contains(key, "metadata.k8s.io/")
}

// buildQuotaList converts resource quotas to map representation.
func buildQuotaList(items []corev1.ResourceQuota) []map[string]interface{} {
	result := make([]map[string]interface{}, 0, len(items))
	for _, q := range items {
		hard := make(map[string]string)
		used := make(map[string]string)
		for k, v := range q.Status.Hard {
			hard[string(k)] = v.String()
		}
		for k, v := range q.Status.Used {
			used[string(k)] = v.String()
		}
		result = append(result, map[string]interface{}{
			"name": q.Name,
			"hard": hard,
			"used": used,
		})
	}
	return result
}

// buildLimitRangeList converts limit ranges to map representation.
func buildLimitRangeList(items []corev1.LimitRange) []map[string]interface{} {
	result := make([]map[string]interface{}, 0, len(items))
	for _, l := range items {
		result = append(result, map[string]interface{}{
			"name":   l.Name,
			"limits": buildLimitItems(l.Spec.Limits),
		})
	}
	return result
}

// buildLimitItems converts limit range items to map representation.
func buildLimitItems(items []corev1.LimitRangeItem) []map[string]interface{} {
	return limitrangerow.Items(items)
}

// counted is n, or nil when the list it counts failed.
func counted(n int, err error) *int {
	if err != nil {
		return nil
	}
	return &n
}
