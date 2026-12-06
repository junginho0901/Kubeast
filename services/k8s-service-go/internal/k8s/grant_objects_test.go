package k8s

import (
	"fmt"
	"math/rand/v2"
	"reflect"
	"slices"
	"testing"
	"unsafe"

	rbacv1 "k8s.io/api/rbac/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// legacySlim is the transform of the commit before the watch held small shapes, kept as it was.
func legacySlim(obj interface{}) (interface{}, error) {
	meta := func(o metav1.Object) metav1.ObjectMeta {
		return metav1.ObjectMeta{Name: o.GetName(), Namespace: o.GetNamespace(), ResourceVersion: o.GetResourceVersion()}
	}
	switch o := obj.(type) {
	case *rbacv1.RoleBinding:
		return &rbacv1.RoleBinding{ObjectMeta: meta(o), Subjects: o.Subjects, RoleRef: o.RoleRef}, nil
	case *rbacv1.ClusterRoleBinding:
		return &rbacv1.ClusterRoleBinding{ObjectMeta: meta(o), Subjects: o.Subjects, RoleRef: o.RoleRef}, nil
	case *rbacv1.Role:
		return &rbacv1.Role{ObjectMeta: meta(o), Rules: o.Rules}, nil
	case *rbacv1.ClusterRole:
		return &rbacv1.ClusterRole{ObjectMeta: meta(o), Rules: o.Rules}, nil
	}
	return obj, nil
}

func newTestGrantWatch() *grantWatch { return &grantWatch{intern: newGrantIntern()} }

type gen struct{ r *rand.Rand }

func (g gen) list(words ...string) []string {
	switch g.r.IntN(7) {
	case 0:
		return nil
	case 1:
		return []string{}
	}
	n := 1 + g.r.IntN(4)
	out := make([]string, 0, n)
	for i := 0; i < n; i++ {
		out = append(out, words[g.r.IntN(len(words))])
	}
	return out
}

func (g gen) rule() rbacv1.PolicyRule {
	verbs := []string{"get", "list", "watch", "delete", "*", "a\x00b", "a", "b"}
	groups := []string{"", "apps", "*", "example.com"}
	res := []string{"pods", "deployments", "*", "*/scale", "pods/log", "secrets", "widgets"}
	r := rbacv1.PolicyRule{Verbs: g.list(verbs...), APIGroups: g.list(groups...), Resources: g.list(res...)}
	switch g.r.IntN(5) {
	case 0:
		r.ResourceNames = g.list("n1", "n2")
	case 1:
		r.NonResourceURLs = g.list("/healthz", "/version")
		r.Resources, r.APIGroups = nil, nil
	}
	return r
}

func (g gen) rules() []rbacv1.PolicyRule {
	switch g.r.IntN(8) {
	case 0:
		return nil
	case 1:
		return []rbacv1.PolicyRule{}
	}
	n := g.r.IntN(9)
	out := make([]rbacv1.PolicyRule, n)
	for i := range out {
		out[i] = g.rule()
	}
	return out
}

func (g gen) subjects() []rbacv1.Subject {
	switch g.r.IntN(8) {
	case 0:
		return nil
	case 1:
		return []rbacv1.Subject{}
	}
	var out []rbacv1.Subject
	for i, n := 0, g.r.IntN(6); i < n; i++ {
		switch g.r.IntN(6) {
		case 0:
			out = append(out, rbacv1.Subject{Kind: rbacv1.ServiceAccountKind, Name: "sa", Namespace: "ci"})
		case 1:
			out = append(out, rbacv1.Subject{Kind: rbacv1.GroupKind, APIGroup: rbacv1.GroupName, Name: systemAuthenticated})
		case 2:
			out = append(out, rbacv1.Subject{Kind: rbacv1.UserKind, APIGroup: rbacv1.GroupName, Name: fmt.Sprint("u", g.r.IntN(4)), Namespace: "ns"})
		case 3:
			out = append(out, rbacv1.Subject{Kind: rbacv1.GroupKind, Name: fmt.Sprint("g", g.r.IntN(3))})
		default:
			out = append(out, rbacv1.Subject{Kind: rbacv1.UserKind, APIGroup: rbacv1.GroupName, Name: fmt.Sprint("u", g.r.IntN(4))})
		}
	}
	return out
}

func (g gen) object() interface{} {
	ns := []string{"a", "b"}[g.r.IntN(2)]
	rv := fmt.Sprint(g.r.IntN(1000))
	ref := rbacv1.RoleRef{APIGroup: rbacv1.GroupName, Kind: []string{"Role", "ClusterRole"}[g.r.IntN(2)], Name: fmt.Sprint("x", g.r.IntN(5))}
	switch g.r.IntN(4) {
	case 0:
		return &rbacv1.RoleBinding{ObjectMeta: metav1.ObjectMeta{Name: "rb", Namespace: ns, ResourceVersion: rv, Labels: map[string]string{"l": "x"}}, Subjects: g.subjects(), RoleRef: ref}
	case 1:
		return &rbacv1.ClusterRoleBinding{ObjectMeta: metav1.ObjectMeta{Name: "crb", ResourceVersion: rv}, Subjects: g.subjects(), RoleRef: ref}
	case 2:
		return &rbacv1.Role{ObjectMeta: metav1.ObjectMeta{Name: "r", Namespace: ns, ResourceVersion: rv}, Rules: g.rules()}
	}
	return &rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: "cr", ResourceVersion: rv}, Rules: g.rules()}
}

func snapshotIntern(in *grantIntern) map[string][]string {
	in.mu.Lock()
	defer in.mu.Unlock()
	out := map[string][]string{}
	for k, v := range in.lists {
		out[k] = slices.Clone(*v)
	}
	return out
}

// The small shape answers every question the watch asks of an object as the object the cluster wrote did.
func TestTheSmallShapesAnswerAsTheWrittenObjectsDid(t *testing.T) {
	const seed = 20261206
	g := gen{rand.New(rand.NewPCG(seed, 99))}
	w := newTestGrantWatch()
	type pair struct{ old, small interface{} }
	var roles []pair
	var bindings []pair
	for i := 0; i < 20000; i++ {
		obj := g.object()
		oldV, _ := legacySlim(obj)
		small, err := w.slim(obj)
		if err != nil {
			t.Fatalf("seed %d #%d: %v", seed, i, err)
		}
		switch oldV.(type) {
		case *rbacv1.RoleBinding, *rbacv1.ClusterRoleBinding:
			os, ons, ok := bindingOf(oldV)
			ss, sns, sk := bindingOf(small)
			if ons != sns || ok != sk {
				t.Fatalf("seed %d #%d: binding ns/key %q %q vs %q %q", seed, i, ons, ok, sns, sk)
			}
			var want []rbacv1.Subject
			for _, s := range os {
				if s.Kind == rbacv1.UserKind || s.Kind == rbacv1.GroupKind {
					want = append(want, s)
				}
			}
			if !reflect.DeepEqual(ss, want) {
				t.Fatalf("seed %d #%d: subjects %+v vs %+v", seed, i, ss, want)
			}
			bindings = append(bindings, pair{oldV, small})
		default:
			ok, orules, _ := roleOf(oldV)
			sk, srules, sok := roleOf(small)
			if !sok || ok != sk || !reflect.DeepEqual(orules, srules) {
				t.Fatalf("seed %d #%d: role %q %+v vs %q %+v", seed, i, ok, orules, sk, srules)
			}
			roles = append(roles, pair{oldV, small})
		}
		again, _ := w.slim(small)
		if again != small {
			t.Fatalf("seed %d #%d: slimming twice made another object", seed, i)
		}
	}
	// pairs of roles: the same answers from the change functions
	before := snapshotIntern(w.intern)
	for i := 0; i+1 < len(roles); i += 2 {
		_, o1, _ := roleOf(roles[i].old)
		_, o2, _ := roleOf(roles[i+1].old)
		_, s1, _ := roleOf(roles[i].small)
		_, s2, _ := roleOf(roles[i+1].small)
		if reflect.DeepEqual(o1, o2) != reflect.DeepEqual(s1, s2) {
			t.Fatalf("seed %d pair %d: DeepEqual differs", seed, i)
		}
		if !reflect.DeepEqual(removedRules(o1, o2), removedRules(s1, s2)) {
			t.Fatalf("seed %d pair %d: removedRules differ", seed, i)
		}
		for q := 0; q < 5; q++ {
			qn := accessQuestion{verb: []string{"get", "list", "delete"}[g.r.IntN(3)], group: []string{"", "apps", "example.com"}[g.r.IntN(3)], resource: []string{"pods", "deployments", "widgets", "pods/log"}[g.r.IntN(4)], ns: "a"}
			if anyRuleAllows(o1, qn) != anyRuleAllows(s1, qn) {
				t.Fatalf("seed %d pair %d: anyRuleAllows differs for %+v", seed, i, qn)
			}
		}
	}
	for i := 0; i+1 < len(bindings); i += 2 {
		os1, ons1, _ := bindingOf(bindings[i].old)
		os2, _, _ := bindingOf(bindings[i+1].old)
		ss1, sns1, _ := bindingOf(bindings[i].small)
		ss2, _, _ := bindingOf(bindings[i+1].small)
		o := subjectsOfList(subjectsMinus(os1, os2), ons1)
		s := subjectsOfList(subjectsMinus(ss1, ss2), sns1)
		if !reflect.DeepEqual(o, s) {
			t.Fatalf("seed %d pair %d: the people a binding no longer names differ: %+v vs %+v", seed, i, o, s)
		}
	}
	if !reflect.DeepEqual(before, snapshotIntern(w.intern)) {
		t.Fatal("the shared table changed while only reading")
	}
}

func TestTheGrantStoresHoldTheSmallShapes(t *testing.T) {
	r := newGrantRig(t, true, roleOfRules("view", listPods), roleBinding("rb", "alice@example.com"))
	g := r.started(t)
	for name, store := range map[string]interface{ List() []interface{} }{"rbs": g.rbs, "crbs": g.crbs, "roles": g.roles, "croles": g.croles} {
		for _, o := range store.List() {
			switch o.(type) {
			case *grantBinding, *grantRole:
			default:
				t.Errorf("%s holds a %T", name, o)
			}
		}
	}
	if len(g.rbs.List()) != 1 || len(g.croles.List()) != 1 {
		t.Fatalf("the stores hold %d bindings and %d roles", len(g.rbs.List()), len(g.croles.List()))
	}
}

func TestTwoRolesShareOneVerbList(t *testing.T) {
	w := newTestGrantWatch()
	mk := func(name string) *rbacv1.ClusterRole {
		return &rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: name}, Rules: []rbacv1.PolicyRule{{Verbs: []string{"get", "list"}, APIGroups: []string{""}, Resources: []string{"pods"}}}}
	}
	a, _ := w.slim(mk("a"))
	b, _ := w.slim(mk("b"))
	ra, rb := a.(*grantRole).policyRules()[0], b.(*grantRole).policyRules()[0]
	if unsafe.SliceData(ra.Verbs) != unsafe.SliceData(rb.Verbs) || unsafe.SliceData(ra.Resources) != unsafe.SliceData(rb.Resources) {
		t.Error("two roles that hold the same words hold two lists")
	}
	if cap(ra.Verbs) != len(ra.Verbs) {
		t.Error("a shared list has room to be appended to")
	}
}

func TestAJoinedLookingVerbListIsNotShared(t *testing.T) {
	w := newTestGrantWatch()
	mk := func(verbs ...string) interface{} {
		o, _ := w.slim(&rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: "x"}, Rules: []rbacv1.PolicyRule{{Verbs: verbs}}})
		return o
	}
	a := mk("a\x00b").(*grantRole).policyRules()[0].Verbs
	b := mk("a", "b").(*grantRole).policyRules()[0].Verbs
	if len(a) != 1 || len(b) != 2 || a[0] != "a\x00b" || b[0] != "a" || b[1] != "b" {
		t.Fatalf("lists of other words were mixed: %q %q", a, b)
	}
}

func TestNilAndEmptyListsStayApart(t *testing.T) {
	w := newTestGrantWatch()
	o, _ := w.slim(&rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: "x"}, Rules: []rbacv1.PolicyRule{{Verbs: nil, APIGroups: []string{}, ResourceNames: nil, NonResourceURLs: []string{}}}})
	r := o.(*grantRole).policyRules()[0]
	if r.Verbs != nil || r.APIGroups == nil || r.ResourceNames != nil || r.NonResourceURLs == nil {
		t.Fatalf("nil and empty lists were mixed: %+v", r)
	}
	n, _ := w.slim(&rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: "x"}})
	e, _ := w.slim(&rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: "x"}, Rules: []rbacv1.PolicyRule{}})
	if n.(*grantRole).rules != nil || e.(*grantRole).rules == nil {
		t.Fatal("nil and empty rules were mixed")
	}
}

func TestAnObjectThatSkippedTheSlimmingStillDrops(t *testing.T) {
	r := newGrantRig(t, true, roleOfRules("view", listDeployments), roleBinding("rb", "alice@example.com"))
	g := r.started(t)
	alice := person("alice@example.com")
	if got := r.s.SharedListAccess(alice, "apps", "deployments", "shop"); got != "" {
		t.Fatalf("access: %q", got)
	}
	if !r.kept(alice) {
		t.Fatal("the answer was not kept")
	}
	g.bindingChanged(roleBinding("rb", "alice@example.com"), nil)
	if r.kept(alice) {
		t.Fatal("a binding as the cluster wrote it dropped nothing")
	}
}

func TestAnAppendToASharedListDoesNotReachAnotherRole(t *testing.T) {
	w := newTestGrantWatch()
	o := &rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: "x"}, Rules: []rbacv1.PolicyRule{{Verbs: []string{"get"}, Resources: []string{"pods"}}}}
	a, _ := w.slim(o)
	b, _ := w.slim(o)
	before := snapshotIntern(w.intern)
	got := append(a.(*grantRole).policyRules()[0].Verbs, "extra")
	_ = got
	if !reflect.DeepEqual(b.(*grantRole).policyRules()[0].Verbs, []string{"get"}) || !reflect.DeepEqual(before, snapshotIntern(w.intern)) {
		t.Fatal("an append to a shared list changed another role")
	}
}

// The copy a role gives the change detector owns its lists, so a write into a list of the stored role shows as a
// difference, and a write into the copy does not reach the table.
func TestACopyOfARoleOwnsItsListsAndADetectorSeesAWriteToTheStoredOnes(t *testing.T) {
	w := newTestGrantWatch()
	o := &rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: "x"}, Rules: []rbacv1.PolicyRule{{Verbs: []string{"get"}, APIGroups: []string{"apps"}, Resources: []string{"pods"}, ResourceNames: []string{"n"}, NonResourceURLs: []string{"/u"}}, {Verbs: nil, APIGroups: []string{}}}}
	stored, _ := w.slim(o)
	role := stored.(*grantRole)
	// each of the five lists of a rule, as the array a write would reach
	lists := map[string]func(*grantRole) []string{
		"verbs":           func(r *grantRole) []string { return *r.rules[0].verbs },
		"apiGroups":       func(r *grantRole) []string { return *r.rules[0].apiGroups },
		"resources":       func(r *grantRole) []string { return *r.rules[0].resources },
		"resourceNames":   func(r *grantRole) []string { return r.rules[0].extra.resourceNames },
		"nonResourceURLs": func(r *grantRole) []string { return r.rules[0].extra.nonResourceURLs },
	}
	before := snapshotIntern(w.intern)
	cp := role.DeepCopyObject().(*grantRole)
	if !reflect.DeepEqual(role, cp) {
		t.Fatal("a copy of a role differs from it")
	}
	for name, list := range lists {
		list(cp)[0] = "w"
		if list(role)[0] == "w" {
			t.Fatalf("a write into the copy's %s reached the stored role", name)
		}
	}
	if !reflect.DeepEqual(before, snapshotIntern(w.intern)) {
		t.Fatal("a write into a copy reached the table")
	}
	if cp.rules[1].verbs != nil || cp.rules[1].apiGroups == nil || cp.rules[1].apiGroups == role.rules[1].apiGroups {
		t.Fatal("a copy mixed nil and empty lists or shared an empty one")
	}
	// the write the detector must see: into each list of the stored role after the copy was taken; a copy that shares a list fails here
	for name, list := range lists {
		cp = role.DeepCopyObject().(*grantRole)
		was := list(role)[0]
		list(role)[0] = "w"
		seen := !reflect.DeepEqual(role, cp)
		list(role)[0] = was
		if !seen {
			t.Fatalf("a write into the stored role's %s was not seen against a copy", name)
		}
	}
}

// internGuard remembers the words of every list the table holds now; check fails when a list that was there has other
// words (the table may hold more lists later, never other words in a list).
type internGuard map[string][]string

func (g internGuard) written(in *grantIntern) string {
	in.mu.Lock()
	defer in.mu.Unlock()
	for k, was := range g {
		if v, ok := in.lists[k]; ok && !slices.Equal(*v, was) {
			return fmt.Sprintf("a shared list was written: %q was %q, now %q", k, was, *v)
		}
	}
	return ""
}

func (g internGuard) check(t *testing.T, in *grantIntern, where string) {
	t.Helper()
	if s := g.written(in); s != "" {
		t.Fatalf("%s: %s", where, s)
	}
}

func TestTheInternGuardSeesAWriteToASharedList(t *testing.T) {
	w := newTestGrantWatch()
	o, _ := w.slim(&rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: "x"}, Rules: []rbacv1.PolicyRule{{Verbs: []string{"get"}}}})
	g := internGuard(snapshotIntern(w.intern))
	if g.written(w.intern) != "" {
		t.Fatal("the guard saw a write that was not made")
	}
	o.(*grantRole).policyRules()[0].Verbs[0] = "delete"
	if g.written(w.intern) == "" {
		t.Fatal("the guard missed a write into a shared list")
	}
}

func TestTheInternTableStopsSharingPastItsCap(t *testing.T) {
	in := newGrantIntern()
	for i := 0; i < grantMaxInterned+10; i++ {
		in.list([]string{fmt.Sprint("v", i)})
	}
	if len(in.lists) != grantMaxInterned {
		t.Fatalf("the table holds %d lists", len(in.lists))
	}
	px, py := in.list([]string{"past-the-cap"}), in.list([]string{"past-the-cap"})
	x, y := *px, *py
	if !slices.Equal(x, y) || unsafe.SliceData(x) == unsafe.SliceData(y) {
		t.Fatal("past its cap the table shared or lost a list")
	}
}
