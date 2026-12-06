package k8s

import (
	"slices"
	"strconv"
	"strings"
	"sync"

	rbacv1 "k8s.io/api/rbac/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
)

// What the RBAC watch holds of each object is one of the two small shapes below, not the object the cluster wrote: a
// binding keeps the people it names and the key of the role it names, a role its rules, and both their name, namespace
// and resource version. The lists inside the rules of roles that hold the same words are one list (grantIntern).

// grantMaxInterned is how many different lists a watch's table shares before it copies instead.
const grantMaxInterned = 16384

// grantMeta is the part of metav1.Object the informers' store and the change detector read: the name, the namespace and
// the resource version. Every other field reads as its zero value and a setter other than those three does nothing.
type grantMeta struct{ name, namespace, rv string }

func (m *grantMeta) GetNamespace() string                          { return m.namespace }
func (m *grantMeta) SetNamespace(v string)                         { m.namespace = v }
func (m *grantMeta) GetName() string                               { return m.name }
func (m *grantMeta) SetName(v string)                              { m.name = v }
func (m *grantMeta) GetGenerateName() string                       { return "" }
func (m *grantMeta) SetGenerateName(string)                        {}
func (m *grantMeta) GetUID() types.UID                             { return "" }
func (m *grantMeta) SetUID(types.UID)                              {}
func (m *grantMeta) GetResourceVersion() string                    { return m.rv }
func (m *grantMeta) SetResourceVersion(v string)                   { m.rv = v }
func (m *grantMeta) GetGeneration() int64                          { return 0 }
func (m *grantMeta) SetGeneration(int64)                           {}
func (m *grantMeta) GetSelfLink() string                           { return "" }
func (m *grantMeta) SetSelfLink(string)                            {}
func (m *grantMeta) GetCreationTimestamp() metav1.Time             { return metav1.Time{} }
func (m *grantMeta) SetCreationTimestamp(metav1.Time)              {}
func (m *grantMeta) GetDeletionTimestamp() *metav1.Time            { return nil }
func (m *grantMeta) SetDeletionTimestamp(*metav1.Time)             {}
func (m *grantMeta) GetDeletionGracePeriodSeconds() *int64         { return nil }
func (m *grantMeta) SetDeletionGracePeriodSeconds(*int64)          {}
func (m *grantMeta) GetLabels() map[string]string                  { return nil }
func (m *grantMeta) SetLabels(map[string]string)                   {}
func (m *grantMeta) GetAnnotations() map[string]string             { return nil }
func (m *grantMeta) SetAnnotations(map[string]string)              {}
func (m *grantMeta) GetFinalizers() []string                       { return nil }
func (m *grantMeta) SetFinalizers([]string)                        {}
func (m *grantMeta) GetOwnerReferences() []metav1.OwnerReference   { return nil }
func (m *grantMeta) SetOwnerReferences([]metav1.OwnerReference)    {}
func (m *grantMeta) GetManagedFields() []metav1.ManagedFieldsEntry { return nil }
func (m *grantMeta) SetManagedFields([]metav1.ManagedFieldsEntry)  {}
func (m *grantMeta) GetObjectKind() schema.ObjectKind              { return schema.EmptyObjectKind }

// grantBinding is a RoleBinding or ClusterRoleBinding as the watch holds it: the User and Group subjects it names and
// the key (roleRefKey's) of the role it names.
type grantBinding struct {
	grantMeta
	cluster  bool
	roleKey  string
	subjects []rbacv1.Subject
}

// grantRole is a Role or ClusterRole as the watch holds it: its rules.
type grantRole struct {
	grantMeta
	cluster bool
	rules   []grantRule
}

// grantRule is a rule as the watch holds it: the three lists a question is matched on as pointers to lists the table
// shares, and the two it seldom has (resource names, URLs) apart, nil when both are nil.
type grantRule struct {
	verbs, apiGroups, resources *[]string
	extra                       *grantRuleExtra
}

type grantRuleExtra struct{ resourceNames, nonResourceURLs []string }

func ptrList(p *[]string) []string {
	if p == nil {
		return nil
	}
	return *p
}

// policyRules is the rules as rbacv1 writes them, built anew at each call over the shared lists, which are read only.
func (r *grantRole) policyRules() []rbacv1.PolicyRule {
	if r.rules == nil {
		return nil
	}
	out := make([]rbacv1.PolicyRule, len(r.rules))
	for i, g := range r.rules {
		out[i] = rbacv1.PolicyRule{Verbs: ptrList(g.verbs), APIGroups: ptrList(g.apiGroups), Resources: ptrList(g.resources)}
		if g.extra != nil {
			out[i].ResourceNames, out[i].NonResourceURLs = g.extra.resourceNames, g.extra.nonResourceURLs
		}
	}
	return out
}

func (b *grantBinding) DeepCopyObject() runtime.Object {
	c := *b
	c.subjects = slices.Clone(b.subjects)
	return &c
}

// DeepCopyObject copies the lists the rules point to as well, as the runtime.Object contract has it. Client-go calls it
// only for the cache mutation detector (KUBE_CACHE_MUTATION_DETECTOR), which compares the copy with the stored object, so
// a write into a shared list shows there.
func (r *grantRole) DeepCopyObject() runtime.Object {
	c := *r
	if r.rules != nil {
		c.rules = make([]grantRule, len(r.rules))
		for i, g := range r.rules {
			c.rules[i] = grantRule{verbs: copyListPtr(g.verbs), apiGroups: copyListPtr(g.apiGroups), resources: copyListPtr(g.resources)}
			if g.extra != nil {
				c.rules[i].extra = &grantRuleExtra{resourceNames: exactCopy(g.extra.resourceNames), nonResourceURLs: exactCopy(g.extra.nonResourceURLs)}
			}
		}
	}
	return &c
}

func copyListPtr(p *[]string) *[]string {
	if p == nil {
		return nil
	}
	c := exactCopy(*p)
	if c == nil {
		c = []string{}
	}
	return &c
}

// grantIntern shares one list among the rules that hold the same words, one table to a watch.
type grantIntern struct {
	mu    sync.Mutex
	lists map[string]*[]string
}

func newGrantIntern() *grantIntern { return &grantIntern{lists: map[string]*[]string{}} }

// listKey names a list's words; two lists of other words may still give one key, which list's check against the shared
// one catches.
func listKey(l []string) string {
	var b strings.Builder
	b.WriteString(strconv.Itoa(len(l)))
	for _, s := range l {
		b.WriteByte(0)
		b.WriteString(s)
	}
	return b.String()
}

// list is l as a list of its own, or the one the table holds of its words. nil stays nil and an empty list an empty one.
func (in *grantIntern) list(l []string) *[]string {
	if l == nil {
		return nil
	}
	if len(l) == 0 {
		return emptyList
	}
	key := listKey(l)
	in.mu.Lock()
	defer in.mu.Unlock()
	if shared, ok := in.lists[key]; ok {
		if slices.Equal(*shared, l) {
			return shared
		}
		c := exactCopy(l)
		return &c
	}
	c := exactCopy(l)
	if len(in.lists) < grantMaxInterned {
		in.lists[key] = &c
	}
	return &c
}

var emptyList = &[]string{}

func exactCopy(l []string) []string {
	if l == nil {
		return nil
	}
	c := make([]string, len(l))
	copy(c, l)
	return c
}

func (in *grantIntern) rules(rules []rbacv1.PolicyRule) []grantRule {
	if rules == nil {
		return nil
	}
	out := make([]grantRule, len(rules))
	for i, r := range rules {
		out[i] = grantRule{verbs: in.list(r.Verbs), apiGroups: in.list(r.APIGroups), resources: in.list(r.Resources)}
		if r.ResourceNames != nil || r.NonResourceURLs != nil {
			out[i].extra = &grantRuleExtra{resourceNames: exactCopy(r.ResourceNames), nonResourceURLs: exactCopy(r.NonResourceURLs)}
		}
	}
	return out
}

// grantSubjects are the User and Group subjects of subjects, which are the ones a person can be (subjectSet.add).
func grantSubjects(subjects []rbacv1.Subject) []rbacv1.Subject {
	n := 0
	for _, s := range subjects {
		if s.Kind == rbacv1.UserKind || s.Kind == rbacv1.GroupKind {
			n++
		}
	}
	if n == 0 {
		return nil
	}
	out := make([]rbacv1.Subject, 0, n)
	for _, s := range subjects {
		switch s.Kind {
		case rbacv1.UserKind:
			s.Kind = rbacv1.UserKind
		case rbacv1.GroupKind:
			s.Kind = rbacv1.GroupKind
		default:
			continue
		}
		if s.APIGroup == rbacv1.GroupName {
			s.APIGroup = rbacv1.GroupName
		}
		out = append(out, s)
	}
	return out
}

// slim is the informers' transform: the object a cluster wrote becomes the small shape the watch holds. One that is
// already small, or of another kind, is returned as it is.
func (g *grantWatch) slim(obj interface{}) (interface{}, error) {
	meta := func(name, ns, rv string) grantMeta { return grantMeta{name: name, namespace: ns, rv: rv} }
	switch o := obj.(type) {
	case *rbacv1.RoleBinding:
		return &grantBinding{grantMeta: meta(o.Name, o.Namespace, o.ResourceVersion), roleKey: roleRefKey(o.Namespace, o.RoleRef), subjects: grantSubjects(o.Subjects)}, nil
	case *rbacv1.ClusterRoleBinding:
		return &grantBinding{grantMeta: meta(o.Name, o.Namespace, o.ResourceVersion), cluster: true, roleKey: roleRefKey("", o.RoleRef), subjects: grantSubjects(o.Subjects)}, nil
	case *rbacv1.Role:
		return &grantRole{grantMeta: meta(o.Name, o.Namespace, o.ResourceVersion), rules: g.intern.rules(o.Rules)}, nil
	case *rbacv1.ClusterRole:
		return &grantRole{grantMeta: meta(o.Name, o.Namespace, o.ResourceVersion), cluster: true, rules: g.intern.rules(o.Rules)}, nil
	}
	return obj, nil
}
