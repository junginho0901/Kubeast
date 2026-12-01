package ws

import (
	"context"
	"slices"
	"strings"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/protectedns"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/validation"
)

// The live lists of the namespaced kinds (group 3 of watchKindGroups: pods, deployments, services, ConfigMaps …) share
// one watch per cluster, kind and namespace: a list of namespace N reads the hub of N, whose watch the hub opens itself
// as kubeast:cache in N alone, so the API server sends it nothing of another namespace; a list of every namespace reads
// the hub of the kind across the cluster (namespace ""). Each person is asked as themselves for the namespace their
// list names ("" for every namespace), and never with another namespace's answer. The "" hub asks the guarded
// namespaces' rule of each event's namespace for each list, as the REQUEST asked it of a namespace's list; an object of
// a namespace its hub does not follow, or of none, reaches no list (misplaced). Secrets are in no group.

// sharesNamespacedKind says whether req is a live list of a kind of group 3 a hub can follow, and names it and its
// namespace ("" = every namespace): the path is that kind's, of one namespace (/api/v1/namespaces/<ns>/<name>,
// /apis/<group>/<version>/namespaces/<ns>/<name>) or of every namespace (/api/v1/<name>, /apis/<group>/<version>/<name>),
// /api/v1 for any kind of the group (a list's own watch reads the kind from the path's last part there, and most list
// screens watch on it) and /apis of the kind's own group, with the alias pvcs as PersistentVolumeClaims, a namespace
// that is a name a namespace can have, and the query watch=1 alone.
func sharesNamespacedKind(req RequestMessage) (gvr schema.GroupVersionResource, namespace string, ok bool) {
	if !onlyWatch(req.Query) {
		return schema.GroupVersionResource{}, "", false
	}
	parts := strings.Split(req.Path, "/")
	if len(parts) < 4 || parts[0] != "" {
		return schema.GroupVersionResource{}, "", false
	}
	var group string
	var rest []string
	core := false
	switch {
	case parts[1] == "api" && parts[2] == "v1":
		rest, core = parts[3:], true
	case parts[1] == "apis" && len(parts) >= 5 && parts[2] != "" && parts[3] != "":
		group, rest = parts[2], parts[4:]
	default:
		return schema.GroupVersionResource{}, "", false
	}
	var name string
	switch {
	case len(rest) == 1:
		name = rest[0]
	case len(rest) == 3 && rest[0] == "namespaces" && len(validation.IsDNS1123Label(rest[1])) == 0:
		namespace, name = rest[1], rest[2]
	default:
		return schema.GroupVersionResource{}, "", false
	}
	if !slices.Contains(watchKindGroups[watchGroupNamespaced], name) {
		return schema.GroupVersionResource{}, "", false
	}
	gvr, found := watchKinds[name]
	if !found || (!core && gvr.Group != group) {
		return schema.GroupVersionResource{}, "", false
	}
	return gvr, namespace, true
}

// misplaced says whether e's object is outside what the hub of a namespaced kind follows: of another namespace than its
// own, or of none. Such an object reaches no list, and is counted: the API server sends a watch of a namespace nothing
// else.
func (h *sharedHub) misplaced(obj *unstructured.Unstructured) bool {
	if h.group != sharedwatch.GroupNamespaced {
		return false
	}
	ns := obj.GetNamespace()
	return ns == "" || (h.key.namespace != "" && ns != h.key.namespace)
}

// readRules keeps, for the hub of a namespaced kind across every namespace, the guarded namespaces of its cluster as
// the provider names them now. The hub reads them as its watch starts and again at each sweep, so an event costs no
// read of them and a change reaches the hub within a sweep.
func (h *sharedHub) readRules() {
	if h.group != sharedwatch.GroupNamespaced || h.key.namespace != "" {
		return
	}
	r, ok := h.m.provider.(ProtectedResolver)
	if !ok {
		return
	}
	rules := r.ProtectedNamespaces(cluster.WithID(context.Background(), cluster.ID(h.key.cluster)))
	h.rules.Store(&rules)
}

// protectedGate is, for the hub of a namespaced kind across every namespace, what tells whether the guarded namespaces'
// rule refuses a list's person the event of an object of namespace ns, read as that kind's watch; nil for every other
// hub, whose REQUEST asked the rule of the one namespace it names, and where no provider names guarded namespaces.
func (h *sharedHub) protectedGate(ns string) func(s *sharedSub) bool {
	rules := h.rules.Load()
	if rules == nil {
		return nil
	}
	act := protectedns.ActOf(h.key.gvr.Group, "watch", h.key.gvr.Resource, "")
	refusal := protectedns.Namespaces.Refusal
	if h.m.sharedRefusal != nil {
		refusal = h.m.sharedRefusal
	}
	return func(s *sharedSub) bool {
		return refusal(*rules, s.payload, h.key.cluster, ns, act) != nil
	}
}
