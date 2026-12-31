// applications_read.go reads, as the caller, what the Applications screen is made of: the workloads whole but kept
// small, Services, Ingresses, claims and ReplicaSets as metadata only. Nothing is watched or written.

package k8s

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	utiljson "k8s.io/apimachinery/pkg/util/json"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// appObjectCap is the most objects of one kind an answer is made from.
const appObjectCap = 20000

const appPageSize = 500

// ErrTooManyObjects: a kind has more objects than appObjectCap in what was asked for.
var ErrTooManyObjects = errors.New("Too many objects. Choose one namespace.")

// appKind is a kind the screen reads. page reads one page of it in a namespace ("" for every one) and says how many
// objects that page held.
type appKind struct {
	group, name string
	page        func(ctx context.Context, namespace string, opts metav1.ListOptions) (metav1.ListMeta, int, error)
}

// appRead collects what the pages hold.
type appRead struct {
	started time.Time // when the read began, for a table made of it
	labels  []string  // the label keys an application is read from
	track   string
	keep    map[string]bool // the namespaces chosen, where a wider list is cut to them; nil keeps every one

	mu          sync.Mutex
	objects     []*appObject // of a cut, the bundle's own: never written to
	workloads   []*appWorkload
	replicaSets []*appObject
	left        map[string]map[string]bool // kind → the namespaces it was not read in ("" for the whole list)
	answered    map[string]bool            // the namespaces that gave pods or a list of a kind that decides a status

	// of a read for everyone (app_shared.go): a kind's failure is its own, a probe stops past the first pages, and
	// paged says a kind had a second page
	failed           map[string]error
	firstOnly, paged bool
	onPaged          func() // called once the first pages show a second
	// labelMaps holds one map for each set of label values, shared by the objects that have it: of a read for everyone,
	// whose objects no one writes to. nil: each object has its own.
	labelMaps map[string]map[string]string
	onePlace  bool // the pages past the first are asked with one place for all kinds
}

// errAppMorePages: a probe found a kind of more than one page.
var errAppMorePages = errors.New("more than one page")

func (r *appRead) fail(kind string, err error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.failed[kind] = err
}

func (r *appRead) wanted(namespace string) bool { return r.keep == nil || r.keep[namespace] }

func (r *appRead) notRead(kind, namespace string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.left[kind] == nil {
		r.left[kind] = map[string]bool{}
	}
	r.left[kind][namespace] = true
}

func (r *appRead) gave(namespace string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.answered == nil {
		r.answered = map[string]bool{}
	}
	r.answered[namespace] = true
}

// forget drops what was not read in namespace, for one that is taken out of the search.
func (r *appRead) forget(namespace string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for kind, in := range r.left {
		if delete(in, namespace); len(in) == 0 {
			delete(r.left, kind)
		}
	}
}

func (r *appRead) isRead(kind, namespace string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return !r.left[kind][""] && !r.left[kind][namespace]
}

// appValues copies what in points to, as a read for everyone keeps it.
func appValues[T any](in []*T) []T {
	out := make([]T, len(in))
	for i, v := range in {
		out[i] = *v
	}
	return out
}

func (r *appRead) appLabels(labels map[string]string) map[string]string {
	var out map[string]string
	for _, k := range r.labels {
		if v, ok := labels[k]; ok {
			if out == nil {
				out = map[string]string{}
			}
			out[k] = v
		}
	}
	if out == nil || r.labelMaps == nil {
		return out
	}
	var key strings.Builder
	for _, k := range r.labels {
		if v, ok := out[k]; ok {
			key.WriteString(k + "\x1f" + strconv.Quote(v) + "\x1e")
		}
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if same, ok := r.labelMaps[key.String()]; ok {
		return same
	}
	r.labelMaps[key.String()] = out
	return out
}

// object is the appObject of m with only the marks and labels an application is read from.
func (r *appRead) object(group, kind string, m *metav1.ObjectMeta) appObject {
	o := appObjectOf(group, kind, m)
	o.Annotations, o.marks = nil, podMarks(m.Annotations, r.track)
	o.Labels = r.appLabels(m.Labels)
	o.created = m.CreationTimestamp.Time
	return o
}

// add keeps an object and, for a workload, what its status is decided from.
func (r *appRead) add(o appObject, w *appWorkload) {
	if o.Namespace != "" && !r.wanted(o.Namespace) {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.objects = append(r.objects, &o)
	if w != nil {
		w.Owner = appObjectKey(o)
		if len(o.owners) > 0 {
			w.ControlledBy = &o.owners[0]
		}
		r.workloads = append(r.workloads, w)
	}
}

func desiredOf(replicas *int32) int32 {
	if replicas == nil {
		return 1
	}
	return *replicas
}

func (r *appRead) deployment(d *appsv1.Deployment) {
	o := r.object("apps", "Deployment", &d.ObjectMeta)
	o.template = r.appLabels(d.Spec.Template.Labels)
	status, _ := deploymentStatus(d)
	r.add(o, &appWorkload{Desired: desiredOf(d.Spec.Replicas), Available: d.Status.AvailableReplicas, Status: status,
		Behind: d.Status.ObservedGeneration < d.Generation})
}

func (r *appRead) statefulSet(s *appsv1.StatefulSet) {
	o := r.object("apps", "StatefulSet", &s.ObjectMeta)
	o.template = r.appLabels(s.Spec.Template.Labels)
	for _, c := range s.Spec.VolumeClaimTemplates {
		o.claims = append(o.claims, c.Name)
	}
	want := desiredOf(s.Spec.Replicas)
	r.add(o, &appWorkload{Desired: want, Available: s.Status.AvailableReplicas,
		Status: replicaStatus(want, s.Status.AvailableReplicas, s.Status.ReadyReplicas), Behind: s.Status.ObservedGeneration < s.Generation})
}

func (r *appRead) daemonSet(d *appsv1.DaemonSet) {
	o := r.object("apps", "DaemonSet", &d.ObjectMeta)
	o.template = r.appLabels(d.Spec.Template.Labels)
	want := d.Status.DesiredNumberScheduled
	behind := d.Status.ObservedGeneration < d.Generation
	if behind && want == 0 {
		want = 1 // not counted yet: it is not known to match no node
	}
	r.add(o, &appWorkload{Desired: want, Available: d.Status.NumberAvailable,
		Status: replicaStatus(want, d.Status.NumberAvailable, d.Status.NumberReady), Behind: behind})
}

func (r *appRead) cronJob(c *batchv1.CronJob) {
	o := r.object("batch", "CronJob", &c.ObjectMeta)
	o.template = r.appLabels(cronJobTemplate(c))
	w := &appWorkload{Suspended: c.Spec.Suspend != nil && *c.Spec.Suspend,
		Replaces: c.Spec.ConcurrencyPolicy == batchv1.ReplaceConcurrent, FailedLimit: c.Spec.FailedJobsHistoryLimit,
		Expires: c.Spec.JobTemplate.Spec.TTLSecondsAfterFinished != nil}
	for _, a := range c.Status.Active {
		w.Active = append(w.Active, a.Name)
	}
	if t := c.Status.LastScheduleTime; t != nil {
		w.LastScheduled = t.Time
	}
	if t := c.Status.LastSuccessfulTime; t != nil {
		w.LastSuccess = t.Time
	}
	r.add(o, w)
}

func (r *appRead) job(j *batchv1.Job) {
	o := r.object("batch", "Job", &j.ObjectMeta)
	o.template = r.appLabels(j.Spec.Template.Labels)
	// one whose start was never written is timed from when it was made
	started := j.CreationTimestamp.Time
	var written time.Time
	if j.Status.StartTime != nil {
		written = j.Status.StartTime.Time
		started = written
	}
	w := &appWorkload{Status: jobStatus(j), Created: j.CreationTimestamp.Time, Started: written,
		Manual: j.Annotations["cronjob.kubernetes.io/instantiate"] == "manual",
		Stale:  !started.IsZero() && time.Since(started) >= appStarting}
	if jobSucceeded(w.Status) && j.Status.CompletionTime != nil {
		w.Ended = j.Status.CompletionTime.Time
	}
	for _, c := range j.Status.Conditions {
		if c.Type == batchv1.JobFailed && c.Status == corev1.ConditionTrue {
			w.Ended = c.LastTransitionTime.Time
		}
	}
	r.add(o, w)
}

func (r *appRead) rollout(u *unstructured.Unstructured) {
	meta := metav1.ObjectMeta{Name: u.GetName(), Namespace: u.GetNamespace(), Labels: u.GetLabels(), Annotations: u.GetAnnotations(),
		OwnerReferences: u.GetOwnerReferences(), CreationTimestamp: u.GetCreationTimestamp()}
	o := r.object("argoproj.io", "Rollout", &meta)
	template, _, _ := unstructured.NestedStringMap(u.Object, "spec", "template", "metadata", "labels")
	o.template = r.appLabels(template)
	w := &appWorkload{Desired: 1}
	if n, ok, _ := unstructured.NestedInt64(u.Object, "spec", "replicas"); ok {
		w.Desired = int32(n)
	}
	n, _, _ := unstructured.NestedInt64(u.Object, "status", "availableReplicas")
	w.Available = int32(n)
	w.Status, _, _ = unstructured.NestedString(u.Object, "status", "phase")
	// Argo Rollouts writes the generation it has seen as a string
	if seen, ok, _ := unstructured.NestedString(u.Object, "status", "observedGeneration"); ok {
		if g, err := strconv.ParseInt(seen, 10, 64); err == nil {
			w.Behind = g < u.GetGeneration()
		}
	}
	r.add(o, w)
}

// appList is the kind read whole, a page at a time, each object given to keep and dropped.
func appList[T any](group, kind, resource string, rc rest.Interface, keep func(*T)) appKind {
	return appKind{group, kind, func(ctx context.Context, namespace string, opts metav1.ListOptions) (metav1.ListMeta, int, error) {
		n := 0
		meta, err := listJSON(ctx, rc, namespace, resource, opts, func(raw []byte) error {
			var o T
			if err := utiljson.Unmarshal(raw, &o); err != nil {
				return err
			}
			n++
			keep(&o)
			return nil
		})
		return meta, n, err
	}}
}

// appMetadata is the kind read as metadata only.
func appMetadata(cs kubernetes.Interface, api []string, group, kind, resource string, keep func(*metav1.ObjectMeta)) appKind {
	return appKind{group, kind, func(ctx context.Context, namespace string, opts metav1.ListOptions) (metav1.ListMeta, int, error) {
		if err := pathSegments(namespace, resource); err != nil {
			return metav1.ListMeta{}, 0, err
		}
		path := slices.Clone(api)
		if namespace != "" {
			path = append(path, "namespaces", namespace)
		}
		req := cs.CoreV1().RESTClient().Get().AbsPath(append(path, resource)...).SetHeader("Accept", metadataListAccept).
			Param("limit", strconv.FormatInt(opts.Limit, 10))
		if opts.Continue != "" {
			req = req.Param("continue", opts.Continue)
		}
		raw, err := tableBody(ctx, req)
		if err != nil {
			return metav1.ListMeta{}, 0, err
		}
		list := &metav1.PartialObjectMetadataList{}
		if err := utiljson.Unmarshal(raw, list); err != nil {
			return metav1.ListMeta{}, 0, fmt.Errorf("list %s: unreadable metadata: %w", resource, err)
		}
		for i := range list.Items {
			keep(&list.Items[i].ObjectMeta)
		}
		return list.ListMeta, len(list.Items), nil
	}}
}

// appListKinds are the built-in kinds read first: every one but Pod (the pod rows) and ReplicaSet (where a pod needs
// it).
func appListKinds(cs kubernetes.Interface, r *appRead) []appKind {
	plain := func(group, kind string) func(*metav1.ObjectMeta) {
		return func(m *metav1.ObjectMeta) { r.add(r.object(group, kind, m), nil) }
	}
	return []appKind{
		appList("apps", "Deployment", "deployments", cs.AppsV1().RESTClient(), r.deployment),
		appList("apps", "StatefulSet", "statefulsets", cs.AppsV1().RESTClient(), r.statefulSet),
		appList("apps", "DaemonSet", "daemonsets", cs.AppsV1().RESTClient(), r.daemonSet),
		appList("batch", "CronJob", "cronjobs", cs.BatchV1().RESTClient(), r.cronJob),
		appList("batch", "Job", "jobs", cs.BatchV1().RESTClient(), r.job),
		appMetadata(cs, []string{"api", "v1"}, "", "Service", "services", plain("", "Service")),
		appMetadata(cs, []string{"apis", "networking.k8s.io", "v1"}, "networking.k8s.io", "Ingress", "ingresses", plain("networking.k8s.io", "Ingress")),
		appMetadata(cs, []string{"api", "v1"}, "", "PersistentVolumeClaim", "persistentvolumeclaims", plain("", "PersistentVolumeClaim")),
	}
}

func appRolloutKind(dyn dynamic.Interface, gvr schema.GroupVersionResource, r *appRead) appKind {
	return appKind{"argoproj.io", "Rollout", func(ctx context.Context, namespace string, opts metav1.ListOptions) (metav1.ListMeta, int, error) {
		list, err := dyn.Resource(gvr).Namespace(namespace).List(ctx, opts)
		if err != nil {
			return metav1.ListMeta{}, 0, err
		}
		for i := range list.Items {
			r.rollout(&list.Items[i])
		}
		return metav1.ListMeta{Continue: list.GetContinue(), RemainingItemCount: list.GetRemainingItemCount()}, len(list.Items), nil
	}}
}

// appSetKind is the ReplicaSets, kept in r.replicaSets.
func appSetKind(cs kubernetes.Interface, r *appRead) appKind {
	return appMetadata(cs, []string{"apis", "apps", "v1"}, "apps", "ReplicaSet", "replicasets", func(m *metav1.ObjectMeta) {
		o := r.object("apps", "ReplicaSet", m)
		if r.wanted(o.Namespace) {
			r.addSet(&o)
		}
	})
}

// addSet keeps a ReplicaSet. Where its owners or marks are those of the one before it, as the sets of one Deployment
// are listed side by side, it shares them; nobody writes to either after the read.
func (r *appRead) addSet(o *appObject) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if n := len(r.replicaSets); n > 0 {
		last := r.replicaSets[n-1]
		if slices.Equal(last.owners, o.owners) {
			o.owners = last.owners
		}
		if last.marks != nil && o.marks != nil && *last.marks == *o.marks {
			o.marks = last.marks
		}
	}
	r.replicaSets = append(r.replicaSets, o)
}

// appKinds is the kinds read first, as the client of cs and ctx.
func (s *Service) appKinds(ctx context.Context, cs kubernetes.Interface, r *appRead) ([]appKind, error) {
	kinds := appListKinds(cs, r)
	// only a discovery that answered and does not name Rollouts says the cluster has none
	match, err := s.resolveResourceMatch(ctx, "rollouts.argoproj.io")
	if err != nil {
		if found, derr := s.discover(ctx); !errors.Is(err, errResourceTypeNotServed) || derr != nil || slices.Contains(found.failed, "argoproj.io") {
			r.notRead("Rollout", "")
		}
		return kinds, nil
	}
	dyn := s.dynamicCtx(ctx)
	if dyn == nil {
		return nil, errNotLoaded
	}
	return append(kinds, appRolloutKind(dyn, match.gvr, r)), nil
}

// readAppKinds reads kinds in targets: the first page of each at once, then the rest of one kind at a time, each kind
// holding one place among bigReadSlots, the reads for everyone one for all of them (onePlace). A refusal is noted and
// leaves the kind out; over says a kind holds more than appObjectCap, known from its first pages.
func readAppKinds(ctx context.Context, r *appRead, kinds []appKind, targets []string, over func(kind string) error) error {
	n := len(kinds) * len(targets)
	next := make([]string, n)
	held := make([]int64, n)
	errs := make([]error, n)
	got := make([]int64, n) // the objects each list has given so far
	read := func(i int, cont string) {
		k, ns := kinds[i/len(targets)], targets[i%len(targets)]
		meta, count, err := k.page(ctx, ns, metav1.ListOptions{Limit: appPageSize, Continue: cont})
		next[i] = ""
		switch {
		case apierrors.IsForbidden(err):
			r.notRead(k.name, ns)
		// the kind is not served; on a later page it is a failed read, or what came before would stand for all of it
		case apierrors.IsNotFound(err) && cont == "":
		case err != nil && r.failed != nil:
			r.fail(k.name, err)
		case err != nil:
			errs[i] = fmt.Errorf("list %s: %w", k.name, err)
		default:
			if appDecidesStatus(k.name) {
				r.gave(ns)
			}
			next[i] = meta.Continue
			got[i] += int64(count)
			held[i] = int64(count)
			if meta.RemainingItemCount != nil {
				held[i] += *meta.RemainingItemCount
			}
		}
	}
	sideBySide(n, func(i int) { read(i, "") })
	if err := errors.Join(errs...); err != nil {
		return err
	}
	if slices.ContainsFunc(next, func(c string) bool { return c != "" }) {
		r.paged = true
		if r.onPaged != nil {
			r.onPaged()
		}
		if r.firstOnly {
			return errAppMorePages
		}
	}
	for k, kind := range kinds {
		total := int64(0)
		for t := range targets {
			total += held[k*len(targets)+t]
		}
		if total > appObjectCap {
			if err := over(kind.name); err != nil {
				return err
			}
			for t := range targets {
				next[k*len(targets)+t] = ""
			}
		}
	}
	// the pages past the first hold a place among the big reads, which other screens wait for: not behind the access checks
	if classOf(ctx) != turnFront {
		ctx = yielding(behind(ctx, turnGraphPages))
	}
	var all pagedRead
	defer all.done()
	for k, kind := range kinds {
		err := func() error {
			place := &all
			if !r.onePlace {
				place = &pagedRead{}
				defer place.done()
			}
			for t := range targets {
				for i := k*len(targets) + t; next[i] != ""; {
					if err := place.nextPage(ctx); err != nil {
						return err
					}
					read(i, next[i])
					if errs[i] != nil {
						return errs[i]
					}
					total := int64(0)
					for u := range targets {
						total += got[k*len(targets)+u]
					}
					if total > appObjectCap {
						if err := over(kind.name); err != nil {
							return err
						}
						clear(next[k*len(targets) : (k+1)*len(targets)])
					}
				}
			}
			return nil
		}()
		if err != nil {
			return err
		}
	}
	return nil
}

// appPodKey is what the pods of one group have alike.
type appPodKey struct {
	namespace, group, kind, owner string
	deployment                    string // of a ReplicaSet's pod, the Deployment its name says
	marks, labels, name           string
}

// appPodKeyOf is what of p its application is found by; labelKeys are the labels an application is read from.
func appPodKeyOf(p *podRow, labelKeys []string) appPodKey {
	shared := p.common()
	key := appPodKey{namespace: p.namespace, marks: shared.marks}
	if p.ownerKind != "" && !(shared.ownerGroup == "" && p.ownerKind == "Node") {
		key.group, key.kind, key.owner = shared.ownerGroup, p.ownerKind, p.ownerName
		if shared.workloadKind == "Deployment" && p.ownerKind == "ReplicaSet" {
			key.deployment = shared.workloadName
		}
	} else if shared.marks != "" {
		key.name = p.name // a tracking annotation may name the pod itself
	}
	var labels []string
	for _, k := range labelKeys {
		if v, ok := rowLabels(p.labels).Lookup(k); ok {
			labels = append(labels, k+"\x1f"+v)
		}
	}
	key.labels = strings.Join(labels, "\x1e")
	return key
}

// appPodObject is the object of a pod of k named name, under owner.
func appPodObject(k appPodKey, name, track string, owner *gitops.Owner) appObject {
	o := appObject{Object: gitops.Object{Kind: "Pod", Namespace: k.namespace, Name: name}}
	if k.marks != "" {
		m := strings.Split(k.marks, refSeparator)
		o.Annotations = (&rgMarks{m[0], m[1], m[2], m[3]}).annotations(track)
	}
	if k.labels != "" {
		o.Labels = map[string]string{}
		for _, pair := range strings.Split(k.labels, "\x1e") {
			key, value, _ := strings.Cut(pair, "\x1f")
			o.Labels[key] = value
		}
	}
	if owner != nil {
		o.owners = []gitops.Owner{*owner}
	}
	return o
}

// appFold folds pod rows into the groups their application is found by.
type appFold struct {
	groups    map[appPodKey]*appPodGroup
	owning    map[string]*appPodGroup // the groups of the pods claimPods names
	claimPods map[string]bool
	labels    []string
	named     bool
	now       int64
}

func newAppFold(labels []string, claimPods map[string]bool, named bool) *appFold {
	return &appFold{groups: map[appPodKey]*appPodGroup{}, owning: map[string]*appPodGroup{}, claimPods: claimPods,
		labels: labels, named: named, now: time.Now().Unix()}
}

func (f *appFold) add(p *podRow) {
	key := appPodKeyOf(p, f.labels)
	g := f.groups[key]
	if g == nil {
		g = &appPodGroup{key: key, Namespace: p.namespace, Name: p.name}
		f.groups[key] = g
	}
	// the first by name, whatever the order of reading
	if p.name < g.Name {
		g.Name = p.name
	}
	if f.claimPods[p.namespace+"/"+p.name] {
		f.owning[p.namespace+"/"+p.name] = g
	}
	g.add(p, f.now)
	if f.named {
		g.pods = append(g.pods, ApplicationObject{Kind: "Pod", Namespace: p.namespace, Name: p.name, Status: p.status,
			State: appPodState(p.health), Created: appCreated(time.Unix(p.created, 0)),
			ended: p.phase == string(corev1.PodFailed) || p.phase == string(corev1.PodSucceeded)})
	}
}

// list is the groups in no order; the fold is not used after.
func (f *appFold) list() []*appPodGroup {
	return slices.AppendSeq(make([]*appPodGroup, 0, len(f.groups)), maps.Values(f.groups))
}

// appPods folds the pod rows the caller may see into groups and gives the rows' place back.
func (s *Service) appPods(ctx context.Context, r *appRead, chosen, targets []string, claimPods map[string]bool, named bool, added string) ([]*appPodGroup, map[string]*appPodGroup, error) {
	fold := newAppFold(r.labels, claimPods, named)
	var one []string
	if len(chosen) == 1 {
		one = chosen
	}
	mine := map[string]bool{}
	for _, ns := range targets {
		mine[ns] = true
	}
	// take folds the rows of one read of asked and gives their place back
	take := func(set *podRowSet, asked []string) {
		defer set.done()
		for _, ns := range asked {
			if set.all || slices.Contains(set.namespaces, ns) {
				r.gave(ns)
			} else {
				r.notRead("Pod", ns)
			}
		}
		for _, p := range set.rows {
			if !mine[""] && !mine[p.namespace] || !r.wanted(p.namespace) {
				continue
			}
			fold.add(p)
		}
	}
	// the places asked for, the one added for an application's key not counted
	places := len(targets)
	if added != "" && slices.Contains(targets, added) {
		places--
	}
	set, err := s.callerPodRowsIn(ctx, one, "", false)
	switch {
	case apierrors.IsForbidden(err) && one == nil && targets[0] != "" && places <= appNamespaceLists:
		// pods the caller may not list in the whole cluster may be listed one namespace at a time
		// the read above has waited for the informers: waiting again for each namespace would outlast the request
		for _, ns := range targets {
			set, err := s.callerPodRowsWithin(ctx, []string{ns}, "", false, 0)
			switch {
			case apierrors.IsForbidden(err):
				r.notRead("Pod", ns)
			case err != nil:
				return nil, nil, err
			default:
				take(set, []string{ns})
			}
		}
	case apierrors.IsForbidden(err):
		for _, ns := range targets {
			r.notRead("Pod", ns)
		}
	case err != nil:
		return nil, nil, err
	default:
		take(set, targets)
	}
	return fold.list(), fold.owning, nil
}

func (g *appPodGroup) add(p *podRow, now int64) {
	g.Count++
	finished := p.phase == string(corev1.PodSucceeded)
	failed := p.phase == string(corev1.PodFailed)
	if !finished {
		g.Total++
		if p.phase == string(corev1.PodRunning) && p.containers > 0 && p.ready == p.containers {
			g.Ready++
		}
	}
	if p.health == podHealthError {
		g.Failing++
	}
	limit := int64(appStarting / time.Second)
	if !finished && !failed {
		g.Unfinished++
		if p.health == podHealthError {
			g.Errored++
			g.ErroredPod = g.ErroredPod.newer(appErrored{Made: p.created, Word: p.healthReason})
		}
		if p.containers > 0 && p.ready == p.containers {
			g.Prepared++
		}
		if now-p.created >= limit {
			g.Old++
		}
		if p.health == podHealthError || !(now-p.created < limit || p.deleted != 0 && now-p.deleted < limit) {
			g.Stuck++
		}
	}
	if finished || p.health == podHealthOK {
		g.GoodAt = max(g.GoodAt, p.created)
	}
	if failed {
		g.FailedCount++
		if p.health == podHealthError {
			g.FailedErrors++
		}
		g.Untimed = g.Untimed || p.failedAt == 0
		if g.Failed == "" || p.failedAt > g.FailedAt || p.failedAt == g.FailedAt && p.name < g.Failed {
			g.FailedAt, g.Failed, g.Ground = p.failedAt, p.name, p.healthReason
		}
		return
	}
	level := appHealthy
	switch p.health {
	case podHealthWarn:
		level = appWarning
	case podHealthError:
		level = appError
	}
	if level > g.Level || level == g.Level && p.name < g.Worst {
		g.Level, g.Reason, g.Worst = level, p.healthReason, p.name
	}
}

// appPodLabelKeys is the labels an application is read from.
func appPodLabelKeys(cfg gitops.Config) []string {
	keys := []string{"app.kubernetes.io/part-of", "app.kubernetes.io/instance", "app.kubernetes.io/name",
		"app.kubernetes.io/managed-by", "helm.sh/chart"}
	if cfg.InstanceLabel != "" && !slices.Contains(keys, cfg.InstanceLabel) {
		keys = append(keys, cfg.InstanceLabel)
	}
	return keys
}
