package k8s

import (
	"cmp"
	"context"
	"encoding/json"
	"slices"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
)

// The Infra Map draws every pod on its node with its Service, so it needs all the caller's pods at once: one short array
// per pod, what many pods share sent once. Over PodMapLimit it gets the count alone and draws nothing.

// PodMapLimit is the most pods one map answer holds.
const PodMapLimit = 3000

// PodMapOwner is a pod's controller.
type PodMapOwner struct {
	Kind string `json:"kind"`
	Name string `json:"name"`
}

// PodMapRow is one pod, sent as [name, namespace, node, owner, labels, health, reason, restarts, ended]: the middle
// four are places in the PodMap's lists, owner and labels -1 when the pod has none, health 0 ok, 1 warn, 2 error, ended 1
// for a pod that Succeeded or Failed, which no Service sends to.
type PodMapRow struct {
	Name                           string
	Namespace, Node, Owner, Labels int
	Health                         uint8
	Reason                         int
	Restarts                       int32
	Ended                          uint8
}

// MarshalJSON writes the row as its array.
func (r PodMapRow) MarshalJSON() ([]byte, error) {
	return json.Marshal([]any{r.Name, r.Namespace, r.Node, r.Owner, r.Labels, r.Health, r.Reason, r.Restarts, r.Ended})
}

type PodMap struct {
	Nodes      []string            `json:"nodes"` // "" is the pods not yet scheduled
	Namespaces []string            `json:"namespaces"`
	Owners     []PodMapOwner       `json:"owners"`
	Labels     []map[string]string `json:"labels"` // each distinct label set once
	Reasons    []string            `json:"reasons"`
	Pods       []PodMapRow         `json:"pods"` // by namespace, then name
	// ReadNamespaces are those whose pods were read, null for every namespace: a Service in another one is not "no pods"
	ReadNamespaces []string `json:"read_namespaces"`
	Total          int      `json:"total"`
	Limit          int      `json:"limit"`
	Over           bool     `json:"over"`
	Revision       string   `json:"revision"`
	Unchanged      bool     `json:"unchanged,omitempty"`
	Source         string   `json:"source"`
}

// GetPodMapJSON is the map of the caller's pods in namespace ("" = every namespace it may see), with the same access
// check and the same rows as the node map, the informer path's built once per podShareKey at one moment.
func (s *Service) GetPodMapJSON(ctx context.Context, namespace, revision string) ([]byte, error) {
	set, err := s.callerPodRows(ctx, namespace, revision, true)
	if err != nil {
		return nil, err
	}
	if set.ci == nil {
		return ownPodAnswer(set, func() any { return podMapOf(set) }), nil
	}
	key := podMapShareKey(set, namespace)
	return s.sharedPodAnswer(ctx, &set.ci.answers.mapped, key, set.ci.podRows, func(rows []*podRow, rev string, _ time.Time) any {
		return podMapFrom(rows, rev, "index", readNamespaces(key.All, key.Namespaces))
	})
}

// podMapShareKey is the key of set's map of namespace.
func podMapShareKey(set *podRowSet, namespace string) podShareKey {
	return podShareKey{Revision: set.revision, All: set.all, Namespaces: set.namespaces, Query: struct{ Namespace string }{namespace}}
}

// podMapOf is the map of set's rows, or the short answer when the caller's revision is current.
func podMapOf(set *podRowSet) *PodMap {
	if set.unchanged {
		m := emptyPodMap()
		m.Revision, m.Unchanged, m.Source = set.revision, true, set.source
		return m
	}
	return podMapFrom(set.rows, set.revision, set.source, readNamespaces(set.all, set.namespaces))
}

// readNamespaces is the decision as PodMap says it: null for every namespace, else the list, empty not null.
func readNamespaces(all bool, namespaces []string) []string {
	if all {
		return nil
	}
	return append([]string{}, namespaces...)
}

// emptyPodMap holds no pod and answers empty lists, not null.
func emptyPodMap() *PodMap {
	return &PodMap{Nodes: []string{}, Namespaces: []string{}, Owners: []PodMapOwner{}, Labels: []map[string]string{},
		Reasons: []string{}, Pods: []PodMapRow{}, Limit: PodMapLimit}
}

// podMapFrom is the map of rows under the revision rev. It sorts rows, which are the caller's own copy.
func podMapFrom(rows []*podRow, rev, source string, read []string) *PodMap {
	m := emptyPodMap()
	m.ReadNamespaces = read
	m.Total, m.Revision, m.Source = len(rows), rev, source
	if len(rows) > PodMapLimit {
		m.Over = true
		return m
	}
	slices.SortFunc(rows, func(a, b *podRow) int {
		return cmp.Or(strings.Compare(a.namespace, b.namespace), strings.Compare(a.name, b.name))
	})
	nodes, namespaces, reasons, labels := map[string]int{}, map[string]int{}, map[string]int{}, map[string]int{}
	owners := map[PodMapOwner]int{}
	m.Pods = make([]PodMapRow, 0, len(rows))
	for _, r := range rows {
		p := PodMapRow{Name: r.name, Owner: -1, Labels: -1, Health: r.health, Restarts: r.restarts}
		p.Namespace = placeOf(namespaces, &m.Namespaces, r.namespace, r.namespace)
		p.Node = placeOf(nodes, &m.Nodes, r.node, r.node)
		p.Reason = placeOf(reasons, &m.Reasons, r.healthReason, r.healthReason)
		if r.phase == string(corev1.PodSucceeded) || r.phase == string(corev1.PodFailed) {
			p.Ended = 1
		}
		if r.ownerKind != "" {
			owner := PodMapOwner{Kind: r.ownerKind, Name: r.ownerName}
			p.Owner = placeOf(owners, &m.Owners, owner, owner)
		}
		if r.labels != "" {
			i, ok := labels[r.labels]
			if !ok {
				i = len(m.Labels)
				labels[r.labels] = i
				m.Labels = append(m.Labels, labelsOfPairs(r.labels))
			}
			p.Labels = i
		}
		m.Pods = append(m.Pods, p)
	}
	return m
}

// placeOf is key's place in list, value added the first time.
func placeOf[K comparable, V any](places map[K]int, list *[]V, key K, value V) int {
	i, ok := places[key]
	if !ok {
		i = len(*list)
		places[key] = i
		*list = append(*list, value)
	}
	return i
}

// labelsOfPairs reads podLabelPairs' string back.
func labelsOfPairs(pairs string) map[string]string {
	out := map[string]string{}
	for pair := range strings.SplitSeq(pairs, "\x1e") {
		k, v, _ := strings.Cut(pair, "\x1f")
		out[k] = v
	}
	return out
}
