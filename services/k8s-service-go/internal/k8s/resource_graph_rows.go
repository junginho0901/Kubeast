// resource_graph_rows.go — a large graph's pods from the rows the overview informers keep, for a caller the cluster says
// now may list them, instead of a hundred pages of them.

package k8s

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/tools/cache"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
)

// graphPodFields is what a graph reads from a pod and a row has no field for: its owners and what it names, as one
// string, which the pods of a set share. A name that ends in the pod's own (a claim of a StatefulSet's template) is kept
// without it, and an ephemeral claim as its volume.
const (
	graphPartSeparator  = "\x1d" // between the owners and the refs
	graphEntrySeparator = "\x1e"
	graphOwnName        = "\x01"
	// a pod with one of these bytes in a name or an annotation the graph reads: the cluster holds neither to a form, and
	// a row cannot keep it
	graphUnkept     = "\x01"
	graphSeparators = refSeparator + graphEntrySeparator + graphPartSeparator + graphOwnName
)

func graphPodFields(p *corev1.Pod) string {
	unkept := false
	keep := func(values ...string) []string {
		unkept = unkept || slices.ContainsFunc(values, func(v string) bool { return strings.ContainsAny(v, graphSeparators) })
		return values
	}
	if m := podMarks(p.Annotations, podTrackingAnnotation); m != nil {
		keep(m.tracking, m.installation, m.helmName, m.helmNamespace)
	}
	var owners, refs []string
	for _, o := range p.OwnerReferences {
		controller := ""
		if o.Controller != nil {
			controller = "f"
			if *o.Controller {
				controller = "t"
			}
		}
		owners = append(owners, strings.Join(append(keep(o.APIVersion, o.Kind, o.Name), controller), refSeparator))
	}
	for _, r := range podRefs(p) {
		keep(r.name)
		name := r.name
		if r.ephemeral != "" {
			name = ""
		} else if head, ok := strings.CutSuffix(name, "-"+p.Name); ok {
			name = head + graphOwnName
		}
		optional := ""
		if r.optional {
			optional = "t"
		}
		refs = append(refs, strings.Join([]string{r.kind, name, optional, r.ephemeral}, refSeparator))
	}
	if unkept {
		return graphUnkept
	}
	if owners == nil && refs == nil {
		return ""
	}
	return strings.Join(owners, graphEntrySeparator) + graphPartSeparator + strings.Join(refs, graphEntrySeparator)
}

// rowGraphPods makes rows into the graph's pods; what rows have alike is made once and shared between them, which the
// graph only reads.
type rowGraphPods struct {
	labels map[string]map[string]string
	owners map[*podShared][]metav1.OwnerReference
}

func (m *rowGraphPods) pod(r *podRow) rgPod {
	c := r.common()
	out := rgPod{
		name: r.name, namespace: r.namespace, node: r.node, hostNetwork: r.hostNetwork, status: r.status,
		ready: fmt.Sprintf("%d/%d", r.ready, r.containers), health: r.health, restarts: r.statusRestarts, serviceAccount: r.serviceAccount,
	}
	if r.labels != "" {
		labels, ok := m.labels[r.labels]
		if !ok {
			labels = map[string]string{}
			for _, pair := range strings.Split(r.labels, "\x1e") {
				k, v, _ := strings.Cut(pair, "\x1f")
				labels[k] = v
			}
			m.labels[r.labels] = labels
		}
		out.labels = labels
	}
	if c.marks != "" {
		f := strings.Split(c.marks, refSeparator)
		out.marks = &rgMarks{f[0], f[1], f[2], f[3]}
	}
	owners, refs, _ := strings.Cut(c.graph, graphPartSeparator)
	if owners != "" {
		list, ok := m.owners[r.shared]
		if !ok {
			for _, entry := range strings.Split(owners, graphEntrySeparator) {
				f := strings.Split(entry, refSeparator)
				o := metav1.OwnerReference{APIVersion: f[0], Kind: f[1], Name: f[2]}
				if f[3] != "" {
					controller := f[3] == "t"
					o.Controller = &controller
				}
				list = append(list, o)
			}
			m.owners[r.shared] = list
		}
		out.owners = list
	}
	if refs != "" {
		for _, entry := range strings.Split(refs, graphEntrySeparator) {
			f := strings.Split(entry, refSeparator)
			ref := rgPodRef{kind: f[0], name: f[1], optional: f[2] != "", ephemeral: f[3]}
			if ref.ephemeral != "" {
				ref.name = r.name + "-" + ref.ephemeral
			} else if head, ok := strings.CutSuffix(ref.name, graphOwnName); ok {
				ref.name = head + "-" + r.name
			}
			out.refs = append(out.refs, ref)
		}
	}
	return out
}

// rowKeys are the keys of the rows of namespace ("" = every one).
func (ci *clusterInformers) rowKeys(namespace string) []string {
	if namespace == "" {
		return ci.pods.ListKeys()
	}
	keys, _ := ci.pods.IndexKeys(cache.NamespaceIndex, namespace)
	return keys
}

// watchedGraphPods are the pods of namespace ("" = every one) of a graph past a page, from the rows, in the order the
// cluster lists them. ok is false where they are to be listed as the caller: pods of a page or less, no rows that a watch
// is keeping up now (it starts none, nor keeps one from stopping when idle), no yes from the cluster, asked now as the
// caller, or a pod a row cannot keep. A refusal is then told by the list, as ever. The graph has its place when the rows
// are read.
func (s *Service) watchedGraphPods(ctx context.Context, namespace string, place *graphPlace) (pods []rgPod, ok bool, err error) {
	if scope := scopeFromCtx(ctx); len(scope) > 0 && !slices.Contains(scope, namespace) {
		return nil, false, nil
	}
	b := s.bundleForCtx(ctx)
	// the rows keep the annotation the service was started with
	if b == nil || b.authz == nil || s.gitops.TrackingAnnotation != podTrackingAnnotation {
		return nil, false, nil
	}
	ci := b.syncedInformers()
	if ci == nil || !ci.podWatch.current() || len(ci.rowKeys(namespace)) <= int(podListChunk) {
		return nil, false, nil
	}
	if allowed, err := s.mayListPodsNow(ctx, b, namespace); err != nil || !allowed {
		return nil, false, nil
	}
	// from the answer: a question that waited its turn in the line is not an old one
	asked := time.Now()
	if err := place.take(ctx); err != nil {
		return nil, false, err
	}
	// a wait for the place outlives the answer and may outlive the watch
	if time.Since(asked) >= graphAskAgainAfter {
		if allowed, err := s.mayListPodsNow(ctx, b, namespace); err != nil || !allowed {
			return nil, false, nil
		}
	}
	if !ci.podWatch.current() {
		return nil, false, nil
	}
	keys := ci.rowKeys(namespace)
	slices.Sort(keys)
	made := rowGraphPods{labels: map[string]map[string]string{}, owners: map[*podShared][]metav1.OwnerReference{}}
	pods = make([]rgPod, 0, len(keys))
	for _, key := range keys {
		o, _, _ := ci.pods.GetByKey(key)
		if r, is := o.(*podRow); is {
			if r.common().graph == graphUnkept {
				return nil, false, nil
			}
			pods = append(pods, made.pod(r))
		}
	}
	accesstrail.Cached(ctx, "pod rows (watched as "+overviewCacheUser+")")
	return pods, true, nil
}

// graphAskAgainAfter is how long a yes may wait for the graph's place before the cluster is asked again.
var graphAskAgainAfter = time.Second
