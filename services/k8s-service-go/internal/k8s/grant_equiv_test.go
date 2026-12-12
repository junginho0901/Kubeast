package k8s

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	dto "github.com/prometheus/client_model/go"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/watch"
	k8stesting "k8s.io/client-go/testing"
	"k8s.io/client-go/tools/cache"
)

// This test runs the same steps of RBAC changes on a watch and writes down what it dropped, told and recorded for each:
// KUBEAST_GRANT_TRACE_OUT=<dir> writes the three traces there (made at the commit before the watch held small shapes),
// and without it the traces are compared with testdata/grant_drop_trace_seed*.json, which must be the same to the letter.
// It uses only what both trees have (newGrantRig, started, OnGrantsChanged, accessAnswers, meta.Accessor).

const equivSteps = 60

type equivStep struct {
	Step     int                `json:"step"`
	Kind     string             `json:"kind"`
	Dropped  []string           `json:"dropped"`
	Notified []string           `json:"notified"`
	Counts   map[string]float64 `json:"counts"`
	Recs     []string           `json:"recs"`
}

type equivWorld struct {
	t       *testing.T
	rng     *rand.Rand
	r       *grantRig
	g       *grantWatch
	rv      int
	objs    map[string]runtime.Object // "kind/ns/name"
	expect  map[string]string         // store key by kind -> rv, "" = absent
	touched map[string]bool
	expireN atomic.Int32
	cur     string
}

var (
	equivUsers  = []string{"p0@x", "p1@x", "p2@x", "p3@x", "p4@x", "p5@x"}
	equivGroups = []string{"g0", "g1", systemAuthenticated}
	equivNS     = []string{"a", "b"}
)

func eRule(verbs, groups, res []string, names ...string) rbacv1.PolicyRule {
	r := rbacv1.PolicyRule{Verbs: verbs, APIGroups: groups, Resources: res}
	if len(names) > 0 {
		r.ResourceNames = names
	}
	return r
}

func (w *equivWorld) ruleFromPalette() rbacv1.PolicyRule {
	switch w.rng.IntN(14) {
	case 0:
		return eRule([]string{"list", "get", "watch"}, []string{""}, []string{"pods"})
	case 1:
		return eRule([]string{"list", "get"}, []string{"apps"}, []string{"deployments"})
	case 2:
		return eRule([]string{"get"}, []string{""}, []string{"pods/log"})
	case 3:
		return eRule([]string{"*"}, []string{"*"}, []string{"*"})
	case 4:
		return eRule([]string{"get", "list"}, []string{"apps"}, []string{"*/scale"})
	case 5:
		return eRule([]string{"get"}, []string{""}, []string{"secrets"}, "s1")
	case 6:
		return rbacv1.PolicyRule{Verbs: []string{"get"}, NonResourceURLs: []string{"/healthz"}}
	case 7:
		return eRule([]string{"delete", "list"}, []string{""}, []string{"pods"})
	case 8:
		return eRule([]string{"list"}, []string{""}, []string{"secrets"})
	case 9:
		return eRule([]string{"get"}, []string{"*"}, []string{"deployments"})
	case 10:
		return eRule([]string{"list", "watch"}, []string{"apps", ""}, []string{"deployments", "pods"})
	case 11:
		return eRule([]string{"a\x00b"}, []string{""}, []string{"pods"})
	case 12:
		return eRule([]string{"a", "b"}, []string{""}, []string{"pods"})
	default:
		return eRule([]string{"*"}, []string{""}, []string{"pods"})
	}
}

func (w *equivWorld) rules(n int) []rbacv1.PolicyRule {
	var out []rbacv1.PolicyRule
	for i := 0; i < n; i++ {
		out = append(out, w.ruleFromPalette())
	}
	return out
}

func (w *equivWorld) subject() rbacv1.Subject {
	switch w.rng.IntN(10) {
	case 0, 1, 2, 3:
		return rbacv1.Subject{Kind: rbacv1.UserKind, APIGroup: rbacv1.GroupName, Name: equivUsers[w.rng.IntN(len(equivUsers))]}
	case 4, 5, 6:
		return rbacv1.Subject{Kind: rbacv1.GroupKind, APIGroup: rbacv1.GroupName, Name: equivGroups[w.rng.IntN(len(equivGroups))]}
	case 7:
		return rbacv1.Subject{Kind: rbacv1.ServiceAccountKind, Name: "sa" + fmt.Sprint(w.rng.IntN(3)), Namespace: "ci"}
	case 8:
		return rbacv1.Subject{Kind: rbacv1.UserKind, APIGroup: rbacv1.GroupName, Name: equivUsers[w.rng.IntN(len(equivUsers))], Namespace: "ns" + fmt.Sprint(w.rng.IntN(2))}
	}
	return rbacv1.Subject{Kind: rbacv1.UserKind, Name: equivUsers[w.rng.IntN(len(equivUsers))]}
}

func (w *equivWorld) subjects(max int) []rbacv1.Subject {
	var out []rbacv1.Subject
	for i, n := 0, 1+w.rng.IntN(max); i < n; i++ {
		out = append(out, w.subject())
	}
	return out
}

func objKey(o runtime.Object) string {
	a, _ := meta.Accessor(o)
	switch o.(type) {
	case *rbacv1.RoleBinding:
		return "rb/" + a.GetNamespace() + "/" + a.GetName()
	case *rbacv1.ClusterRoleBinding:
		return "crb//" + a.GetName()
	case *rbacv1.Role:
		return "r/" + a.GetNamespace() + "/" + a.GetName()
	}
	return "cr//" + a.GetName()
}

func (w *equivWorld) stamp(o runtime.Object) {
	w.rv++
	a, _ := meta.Accessor(o)
	a.SetResourceVersion(fmt.Sprint(w.rv))
}

// put writes o to the cluster (a new one made, an old one updated) and remembers what the store should hold.
func (w *equivWorld) put(o runtime.Object) {
	w.t.Helper()
	k := objKey(o)
	_, had := w.objs[k]
	w.stamp(o)
	ctx := context.Background()
	var err error
	switch v := o.(type) {
	case *rbacv1.RoleBinding:
		if had {
			_, err = w.r.cs.RbacV1().RoleBindings(v.Namespace).Update(ctx, v, metav1.UpdateOptions{})
		} else {
			_, err = w.r.cs.RbacV1().RoleBindings(v.Namespace).Create(ctx, v, metav1.CreateOptions{})
		}
	case *rbacv1.ClusterRoleBinding:
		if had {
			_, err = w.r.cs.RbacV1().ClusterRoleBindings().Update(ctx, v, metav1.UpdateOptions{})
		} else {
			_, err = w.r.cs.RbacV1().ClusterRoleBindings().Create(ctx, v, metav1.CreateOptions{})
		}
	case *rbacv1.Role:
		if had {
			_, err = w.r.cs.RbacV1().Roles(v.Namespace).Update(ctx, v, metav1.UpdateOptions{})
		} else {
			_, err = w.r.cs.RbacV1().Roles(v.Namespace).Create(ctx, v, metav1.CreateOptions{})
		}
	case *rbacv1.ClusterRole:
		if had {
			_, err = w.r.cs.RbacV1().ClusterRoles().Update(ctx, v, metav1.UpdateOptions{})
		} else {
			_, err = w.r.cs.RbacV1().ClusterRoles().Create(ctx, v, metav1.CreateOptions{})
		}
	}
	if err != nil {
		w.t.Fatal(err)
	}
	w.objs[k] = o
	a, _ := meta.Accessor(o)
	w.expect[k] = a.GetResourceVersion()
	w.touched[k] = true
}

func (w *equivWorld) del(k string) {
	w.t.Helper()
	o := w.objs[k]
	a, _ := meta.Accessor(o)
	ctx := context.Background()
	var err error
	switch o.(type) {
	case *rbacv1.RoleBinding:
		err = w.r.cs.RbacV1().RoleBindings(a.GetNamespace()).Delete(ctx, a.GetName(), metav1.DeleteOptions{})
	case *rbacv1.ClusterRoleBinding:
		err = w.r.cs.RbacV1().ClusterRoleBindings().Delete(ctx, a.GetName(), metav1.DeleteOptions{})
	case *rbacv1.Role:
		err = w.r.cs.RbacV1().Roles(a.GetNamespace()).Delete(ctx, a.GetName(), metav1.DeleteOptions{})
	case *rbacv1.ClusterRole:
		err = w.r.cs.RbacV1().ClusterRoles().Delete(ctx, a.GetName(), metav1.DeleteOptions{})
	}
	if err != nil && !apierrors.IsNotFound(err) {
		w.t.Fatal(err)
	}
	delete(w.objs, k)
	w.expect[k] = ""
	w.touched[k] = true
}

func (w *equivWorld) storeOf(k string) cache.Indexer {
	switch {
	case strings.HasPrefix(k, "rb/"):
		return w.g.rbs
	case strings.HasPrefix(k, "crb/"):
		return w.g.crbs
	case strings.HasPrefix(k, "r/"):
		return w.g.roles
	}
	return w.g.croles
}

func storeKey(k string) string {
	parts := strings.SplitN(k, "/", 3)
	if parts[1] == "" {
		return parts[2]
	}
	return parts[1] + "/" + parts[2]
}

func (w *equivWorld) storesMatch() bool {
	for k := range w.touched {
		obj, ok, _ := w.storeOf(k).GetByKey(storeKey(k))
		want := w.expect[k]
		if want == "" {
			if ok {
				return false
			}
			continue
		}
		if !ok {
			return false
		}
		a, _ := meta.Accessor(obj)
		if a.GetResourceVersion() != want {
			return false
		}
	}
	return true
}

func (w *equivWorld) keysOf(prefix string) []string {
	var out []string
	for k := range w.objs {
		if strings.HasPrefix(k, prefix) {
			out = append(out, k)
		}
	}
	slices.Sort(out)
	return out
}

func (w *equivWorld) pick(prefix string) (string, bool) {
	ks := w.keysOf(prefix)
	if len(ks) == 0 {
		return "", false
	}
	return ks[w.rng.IntN(len(ks))], true
}

func (w *equivWorld) newRole(k string) runtime.Object {
	var o runtime.Object
	n := 1 + w.rng.IntN(4)
	switch {
	case strings.HasPrefix(k, "cr//"):
		o = &rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: strings.TrimPrefix(k, "cr//")}, Rules: w.rules(n)}
	default:
		parts := strings.SplitN(k, "/", 3)
		o = &rbacv1.Role{ObjectMeta: metav1.ObjectMeta{Name: parts[2], Namespace: parts[1]}, Rules: w.rules(n)}
	}
	return o
}

func rulesOfObj(o runtime.Object) *[]rbacv1.PolicyRule {
	switch v := o.(type) {
	case *rbacv1.ClusterRole:
		return &v.Rules
	case *rbacv1.Role:
		return &v.Rules
	}
	return nil
}

func subjectsOfObj(o runtime.Object) *[]rbacv1.Subject {
	switch v := o.(type) {
	case *rbacv1.RoleBinding:
		return &v.Subjects
	case *rbacv1.ClusterRoleBinding:
		return &v.Subjects
	}
	return nil
}

func roleRefOfObj(o runtime.Object) *rbacv1.RoleRef {
	switch v := o.(type) {
	case *rbacv1.RoleBinding:
		return &v.RoleRef
	case *rbacv1.ClusterRoleBinding:
		return &v.RoleRef
	}
	return nil
}

func (w *equivWorld) someRoleRef(ns string) rbacv1.RoleRef {
	if ns != "" && w.rng.IntN(3) == 0 {
		return rbacv1.RoleRef{APIGroup: rbacv1.GroupName, Kind: "Role", Name: fmt.Sprintf("r%d", w.rng.IntN(2))}
	}
	return rbacv1.RoleRef{APIGroup: rbacv1.GroupName, Kind: "ClusterRole", Name: fmt.Sprintf("cr%d", w.rng.IntN(6))}
}

func (w *equivWorld) newBinding(k string) runtime.Object {
	parts := strings.SplitN(k, "/", 3)
	if parts[0] == "crb" {
		return &rbacv1.ClusterRoleBinding{ObjectMeta: metav1.ObjectMeta{Name: parts[2]}, Subjects: w.subjects(3), RoleRef: w.someRoleRef("")}
	}
	return &rbacv1.RoleBinding{ObjectMeta: metav1.ObjectMeta{Name: parts[2], Namespace: parts[1]}, Subjects: w.subjects(3), RoleRef: w.someRoleRef(parts[1])}
}

func (w *equivWorld) seedObjects() {
	for i := 0; i < 6; i++ {
		w.initPut(w.newRole(fmt.Sprintf("cr//cr%d", i)))
	}
	w.initPut(&rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: "agg"}, AggregationRule: &rbacv1.AggregationRule{ClusterRoleSelectors: []metav1.LabelSelector{{MatchLabels: map[string]string{"agg": "yes"}}}}, Rules: w.rules(1)})
	for _, ns := range equivNS {
		for i := 0; i < 2; i++ {
			w.initPut(w.newRole(fmt.Sprintf("r/%s/r%d", ns, i)))
		}
		for i := 0; i < 3; i++ {
			w.initPut(w.newBinding(fmt.Sprintf("rb/%s/rb%d", ns, i)))
		}
	}
	for i := 0; i < 3; i++ {
		w.initPut(w.newBinding(fmt.Sprintf("crb//crb%d", i)))
	}
}

func (w *equivWorld) initPut(o runtime.Object) {
	w.stamp(o)
	w.objs[objKey(o)] = o
}

// equivStepKinds are the steps, in the order the first ones are made so every case is in each trace, then at random.
var equivStepKinds = []string{
	"role-widen", "role-narrow", "role-star-to-list", "role-names-add", "role-names-remove", "role-names-widen",
	"role-nonres-add", "role-nonres-remove", "role-aggregate-add", "role-aggregate-remove", "role-reorder",
	"role-nil-empty", "role-noop", "role-delete", "role-create", "role-two",
	"bind-add-subject", "bind-remove-subject", "bind-sa-only", "bind-user-namespace", "bind-roleref",
	"bind-reorder", "bind-noop", "bind-delete", "bind-create", "bind-delete-while-down", "relist",
	"bind-authenticated", "role-authenticated", "bind-remove-all", "bind-add-all",
}

func (w *equivWorld) runStep(kind string) (roleStep bool) {
	t := w.t
	switch kind {
	case "role-widen", "role-narrow", "role-star-to-list", "role-names-add", "role-names-remove", "role-names-widen",
		"role-nonres-add", "role-nonres-remove", "role-reorder", "role-nil-empty", "role-noop", "role-authenticated":
		k, ok := w.pick("cr/")
		if rk, ok2 := w.pick("r/"); ok2 && w.rng.IntN(3) == 0 {
			k, ok = rk, ok2
		}
		if !ok {
			return false
		}
		o := w.objs[k].DeepCopyObject()
		rules := rulesOfObj(o)
		switch kind {
		case "role-widen":
			*rules = append(*rules, w.ruleFromPalette())
		case "role-narrow":
			if len(*rules) > 0 {
				i := w.rng.IntN(len(*rules))
				*rules = append((*rules)[:i], (*rules)[i+1:]...)
			}
		case "role-star-to-list":
			*rules = []rbacv1.PolicyRule{eRule([]string{"*"}, []string{"*"}, []string{"*"}), eRule([]string{"get"}, []string{""}, []string{"pods"})}
			w.put(o)
			w.settle(true)
			o = w.objs[k].DeepCopyObject()
			rules = rulesOfObj(o)
			*rules = []rbacv1.PolicyRule{eRule([]string{"list"}, []string{"apps"}, []string{"deployments"}), eRule([]string{"get"}, []string{""}, []string{"pods"})}
		case "role-names-add":
			*rules = append(*rules, eRule([]string{"get"}, []string{""}, []string{"configmaps"}, "n"+fmt.Sprint(w.rng.IntN(3))))
		case "role-names-remove":
			for i := range *rules {
				(*rules)[i].ResourceNames = nil
			}
			*rules = append(*rules, eRule([]string{"get"}, []string{""}, []string{"secrets"}, "s1"))
			w.put(o)
			w.settle(true)
			o = w.objs[k].DeepCopyObject()
			rules = rulesOfObj(o)
			for i := range *rules {
				(*rules)[i].ResourceNames = nil
			}
		case "role-names-widen":
			*rules = []rbacv1.PolicyRule{eRule([]string{"get"}, []string{""}, []string{"secrets"}, "s1")}
			w.put(o)
			w.settle(true)
			o = w.objs[k].DeepCopyObject()
			rules = rulesOfObj(o)
			*rules = []rbacv1.PolicyRule{eRule([]string{"get"}, []string{""}, []string{"secrets"})}
		case "role-nonres-add":
			*rules = append(*rules, rbacv1.PolicyRule{Verbs: []string{"get"}, NonResourceURLs: []string{"/healthz", "/version"}})
		case "role-nonres-remove":
			*rules = []rbacv1.PolicyRule{{Verbs: []string{"get"}, NonResourceURLs: []string{"/healthz"}}, eRule([]string{"get"}, []string{""}, []string{"pods"})}
			w.put(o)
			w.settle(true)
			o = w.objs[k].DeepCopyObject()
			rules = rulesOfObj(o)
			*rules = (*rules)[1:]
		case "role-reorder":
			slices.Reverse(*rules)
		case "role-nil-empty":
			for i := range *rules {
				if (*rules)[i].Verbs == nil {
					(*rules)[i].Verbs = []string{}
				} else {
					(*rules)[i].Verbs = nil
				}
			}
		case "role-noop":
			a, _ := meta.Accessor(o)
			a.SetLabels(map[string]string{"x": fmt.Sprint(w.rv)})
		case "role-authenticated":
			*rules = append(*rules, w.ruleFromPalette())
			*rules = (*rules)[1:]
		}
		w.put(o)
		return true
	case "role-aggregate-add", "role-aggregate-remove":
		if _, ok := w.objs["cr//agg"]; !ok {
			w.put(&rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: "agg"}, AggregationRule: &rbacv1.AggregationRule{ClusterRoleSelectors: []metav1.LabelSelector{{MatchLabels: map[string]string{"agg": "yes"}}}}, Rules: w.rules(1)})
			return true
		}
		o := w.objs["cr//agg"].DeepCopyObject().(*rbacv1.ClusterRole)
		if kind == "role-aggregate-add" {
			o.Rules = append(o.Rules, eRule([]string{"get", "list"}, []string{"example.com"}, []string{"widgets"}))
		} else if len(o.Rules) > 0 {
			o.Rules = o.Rules[1:]
		}
		w.put(o)
		return true
	case "role-delete":
		k, ok := w.pick("cr/")
		if !ok {
			return false
		}
		w.del(k)
		return true
	case "role-create":
		for i := 0; i < 6; i++ {
			k := fmt.Sprintf("cr//cr%d", i)
			if _, ok := w.objs[k]; !ok {
				w.put(w.newRole(k))
				return true
			}
		}
		for _, ns := range equivNS {
			for i := 0; i < 2; i++ {
				k := fmt.Sprintf("r/%s/r%d", ns, i)
				if _, ok := w.objs[k]; !ok {
					w.put(w.newRole(k))
					return true
				}
			}
		}
		return false
	case "role-two":
		ks := w.keysOf("cr/")
		w.rng.Shuffle(len(ks), func(i, j int) { ks[i], ks[j] = ks[j], ks[i] })
		for _, k := range ks[:min(3, len(ks))] {
			o := w.objs[k].DeepCopyObject()
			rules := rulesOfObj(o)
			if len(*rules) > 0 && w.rng.IntN(2) == 0 {
				*rules = (*rules)[1:]
			} else {
				*rules = append(*rules, w.ruleFromPalette())
			}
			w.put(o)
		}
		return true
	}
	// binding steps
	k, ok := w.pick("rb/")
	if ck, ok2 := w.pick("crb/"); ok2 && (!ok || w.rng.IntN(3) == 0) {
		k, ok = ck, ok2
	}
	switch kind {
	case "bind-create", "bind-delete-while-down", "relist":
	default:
		if !ok {
			return false
		}
	}
	switch kind {
	case "bind-add-subject":
		o := w.objs[k].DeepCopyObject()
		s := subjectsOfObj(o)
		*s = append(*s, w.subject())
		w.put(o)
	case "bind-remove-subject":
		o := w.objs[k].DeepCopyObject()
		s := subjectsOfObj(o)
		if len(*s) > 0 {
			i := w.rng.IntN(len(*s))
			*s = append((*s)[:i], (*s)[i+1:]...)
		}
		w.put(o)
	case "bind-sa-only":
		o := w.objs[k].DeepCopyObject()
		s := subjectsOfObj(o)
		*s = append(*s, rbacv1.Subject{Kind: rbacv1.ServiceAccountKind, Name: fmt.Sprint("sa", w.rv), Namespace: "ci"})
		w.put(o)
	case "bind-user-namespace":
		o := w.objs[k].DeepCopyObject()
		s := subjectsOfObj(o)
		for i := range *s {
			if (*s)[i].Kind == rbacv1.UserKind {
				(*s)[i].Namespace += "n"
				break
			}
		}
		w.put(o)
	case "bind-roleref":
		o := w.objs[k].DeepCopyObject()
		ns, _ := meta.Accessor(o)
		*roleRefOfObj(o) = w.someRoleRef(ns.GetNamespace())
		w.put(o)
	case "bind-reorder":
		o := w.objs[k].DeepCopyObject()
		slices.Reverse(*subjectsOfObj(o))
		w.put(o)
	case "bind-noop":
		o := w.objs[k].DeepCopyObject()
		a, _ := meta.Accessor(o)
		a.SetLabels(map[string]string{"x": fmt.Sprint(w.rv)})
		w.put(o)
	case "bind-delete":
		w.del(k)
	case "bind-create":
		for _, ns := range equivNS {
			for i := 0; i < 3; i++ {
				kk := fmt.Sprintf("rb/%s/rb%d", ns, i)
				if _, ok := w.objs[kk]; !ok {
					w.put(w.newBinding(kk))
					return false
				}
			}
		}
		for i := 0; i < 3; i++ {
			kk := fmt.Sprintf("crb//crb%d", i)
			if _, ok := w.objs[kk]; !ok {
				w.put(w.newBinding(kk))
				return false
			}
		}
		kk := fmt.Sprintf("rb/a/extra%d", w.rv)
		w.put(w.newBinding(kk))
	case "bind-delete-while-down":
		ks := w.keysOf("rb/")
		if len(ks) == 0 {
			return false
		}
		k = ks[w.rng.IntN(len(ks))]
		w.expireN.Store(4)
		w.r.disconnect()
		w.del(k)
	case "relist":
		before := w.r.watching.Load()
		w.expireN.Store(4)
		w.r.disconnect()
		deadline := time.Now().Add(30 * time.Second)
		for w.r.watching.Load() < before+4 && time.Now().Before(deadline) {
			time.Sleep(50 * time.Millisecond)
		}
		if w.r.watching.Load() < before+4 {
			t.Logf("relist: %d of 4 watches opened again", w.r.watching.Load()-before)
		}
	case "bind-authenticated":
		o := w.objs[k].DeepCopyObject()
		s := subjectsOfObj(o)
		*s = append(*s, rbacv1.Subject{Kind: rbacv1.GroupKind, APIGroup: rbacv1.GroupName, Name: systemAuthenticated})
		w.put(o)
	case "bind-remove-all":
		o := w.objs[k].DeepCopyObject()
		*subjectsOfObj(o) = nil
		w.put(o)
	case "bind-add-all":
		o := w.objs[k].DeepCopyObject()
		*subjectsOfObj(o) = w.subjects(4)
		w.put(o)
	}
	return false
}

// settle waits until the stores hold what was written and the watch has acted on it.
func (w *equivWorld) settle(role bool) {
	w.t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for !w.storesMatch() {
		if time.Now().After(deadline) {
			for k := range w.touched {
				obj, ok, _ := w.storeOf(k).GetByKey(storeKey(k))
				got := "absent"
				if ok {
					a, _ := meta.Accessor(obj)
					got = a.GetResourceVersion()
				}
				w.t.Logf("step %s: %s want rv %q got %s", w.cur, k, w.expect[k], got)
			}
			w.t.Fatalf("the stores did not take what was written: %v", w.touched)
		}
		time.Sleep(10 * time.Millisecond)
	}
	time.Sleep(300 * time.Millisecond)
	for {
		w.g.mu.Lock()
		pending := w.g.pending
		w.g.mu.Unlock()
		if !pending && w.g.unapplied.Load() == 0 {
			break
		}
		if time.Now().After(deadline) {
			w.t.Fatal("the watch did not finish acting")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if role {
		time.Sleep(1100 * time.Millisecond)
	} else {
		time.Sleep(100 * time.Millisecond)
	}
	w.touched = map[string]bool{}
}

func (w *equivWorld) fillAnswers() {
	a := &w.r.s.accessAnswers
	a.clear()
	end := time.Now().Add(10 * time.Minute)
	verbs := []string{"list", "get", "watch", "delete"}
	res := []struct{ group, resource, sub, name string }{
		{"", "pods", "", ""}, {"apps", "deployments", "", ""}, {"", "pods", "log", ""}, {"", "secrets", "", "s1"}, {"example.com", "widgets", "", ""},
	}
	nss := []string{"a", "b", ""}
	n := 0
	for pi, user := range equivUsers {
		groups := []string{"kubeast:authenticated"}
		if pi%2 == 0 {
			groups = append(groups, "g0")
		}
		if pi%3 == 0 {
			groups = append(groups, "g1")
		}
		for _, v := range verbs {
			for _, rs := range res {
				for _, ns := range nss {
					q := accessQuestion{verb: v, group: rs.group, resource: rs.resource, sub: rs.sub, ns: ns, name: rs.name}
					who := answerWho{cluster: "a", user: user, groups: groups, epoch: a.currentEpoch(), q: q, at: time.Now().UnixNano()}
					a.set(fmt.Sprintf("p/%d/%s/%s/%s/%s/%s", pi, v, rs.group, rs.resource+"/"+rs.sub+"/"+rs.name, ns, ""), w.rng.IntN(2) == 0, end, who)
					n++
				}
			}
		}
	}
	for gi, groups := range [][]string{{"kubeast:authenticated", "g0"}, {"kubeast:authenticated", "g1"}, {"kubeast:authenticated"}, {"g0", "g1"}} {
		for _, v := range verbs {
			for _, rs := range res {
				for _, ns := range nss {
					q := accessQuestion{verb: v, group: rs.group, resource: rs.resource, sub: rs.sub, ns: ns, name: rs.name}
					who := answerWho{cluster: "a", groups: groups, byGroups: true, epoch: a.currentEpoch(), q: q, at: time.Now().UnixNano()}
					a.set(fmt.Sprintf("g/%d/%s/%s/%s/%s", gi, v, rs.group, rs.resource+"/"+rs.sub+"/"+rs.name, ns), w.rng.IntN(2) == 0, end, who)
				}
			}
		}
	}
}

func (w *equivWorld) keptKeys() map[string]bool {
	a := &w.r.s.accessAnswers
	a.mu.RLock()
	defer a.mu.RUnlock()
	out := map[string]bool{}
	for k, e := range a.kept {
		out[k] = e.allowed
	}
	return out
}

func equivCounts() map[string]float64 {
	out := map[string]float64{}
	for _, reason := range []string{droppedBinding, droppedRole, droppedSync, droppedBroad} {
		m := &dto.Metric{}
		_ = accessAnswersDropped.WithLabelValues(reason).Write(m)
		out[reason] = m.GetCounter().GetValue()
	}
	return out
}

func (w *equivWorld) recsSince(n int) []string {
	a := &w.r.s.accessAnswers
	a.mu.RLock()
	defer a.mu.RUnlock()
	l := a.drops["a"]
	if l == nil || len(l.recs) <= n {
		return nil
	}
	var out []string
	for _, rec := range l.recs[n:] {
		scopes := map[string]string{}
		for ns, set := range rec.scopes {
			if set.empty() {
				continue
			}
			users, groups := sortedKeys(set.users), sortedKeys(set.groups)
			scopes[ns] = fmt.Sprintf("u=%v g=%v e=%v", users, groups, set.everyone)
		}
		b, _ := json.Marshal(map[string]any{"kind": rec.kind, "scopes": scopes, "rules": rec.rules, "all": rec.allRules})
		out = append(out, string(b))
	}
	slices.Sort(out)
	return out
}

func (w *equivWorld) recCount() int {
	a := &w.r.s.accessAnswers
	a.mu.RLock()
	defer a.mu.RUnlock()
	if l := a.drops["a"]; l != nil {
		return len(l.recs)
	}
	return 0
}

func runEquivSeed(t *testing.T, seed uint64) []byte {
	w := &equivWorld{t: t, rng: rand.New(rand.NewPCG(seed, seed*7919+1)), objs: map[string]runtime.Object{}, expect: map[string]string{}, touched: map[string]bool{}}
	w.seedObjects()
	var initial []runtime.Object
	for _, k := range w.keysOf("") {
		initial = append(initial, w.objs[k])
	}
	w.r = newGrantRig(t, true, initial...)
	w.r.cs.PrependWatchReactor("*", func(action k8stesting.Action) (bool, watch.Interface, error) {
		for {
			n := w.expireN.Load()
			if n <= 0 {
				break
			}
			if w.expireN.CompareAndSwap(n, n-1) {
				return true, nil, apierrors.NewResourceExpired("the resource version is gone")
			}
		}
		return false, nil, nil
	})
	w.g = w.r.started(t)
	var told []string
	var mu sync.Mutex
	w.r.s.OnGrantsChanged(func(cluster string, users, groups map[string]bool, all bool) {
		mu.Lock()
		told = append(told, fmt.Sprintf("%s u=%v g=%v all=%v", cluster, sortedKeys(users), sortedKeys(groups), all))
		mu.Unlock()
	})
	var kinds []string
	kinds = append(kinds, equivStepKinds...)
	for len(kinds) < equivSteps {
		kinds = append(kinds, equivStepKinds[w.rng.IntN(len(equivStepKinds))])
	}
	var steps []equivStep
	guard := internGuard(snapshotIntern(w.g.intern))
	for i, kind := range kinds {
		w.fillAnswers()
		before := w.keptKeys()
		counts := equivCounts()
		recs := w.recCount()
		mu.Lock()
		told = nil
		mu.Unlock()
		w.cur = kind
		role := w.runStep(kind)
		if len(w.touched) == 0 && kind != "relist" {
			role = false
		}
		w.settle(role)
		guard.check(t, w.g.intern, fmt.Sprintf("step %d %s", i, kind))
		guard = internGuard(snapshotIntern(w.g.intern))
		after := w.keptKeys()
		var dropped []string
		for k, allowed := range before {
			if _, ok := after[k]; !ok {
				dropped = append(dropped, fmt.Sprintf("%v %s", allowed, k))
			}
		}
		slices.Sort(dropped)
		now := equivCounts()
		delta := map[string]float64{}
		for k := range now {
			delta[k] = now[k] - counts[k]
		}
		mu.Lock()
		notified := slices.Clone(told)
		mu.Unlock()
		slices.Sort(notified)
		if w.r.s.rolesUnapplied(w.r.b) {
			t.Fatalf("step %d %s: a role change is still unapplied", i, kind)
		}
		steps = append(steps, equivStep{Step: i, Kind: kind, Dropped: dropped, Notified: notified, Counts: delta, Recs: w.recsSince(recs)})
	}
	out, err := json.MarshalIndent(steps, "", " ")
	if err != nil {
		t.Fatal(err)
	}
	return append(out, '\n')
}

func TestTheGrantWatchDropsWhatTheGoldenTraceDrops(t *testing.T) {
	if testing.Short() {
		t.Skip("about a minute a seed")
	}
	outDir := os.Getenv("KUBEAST_GRANT_TRACE_OUT")
	for _, seed := range []uint64{1, 2, 3} {
		seed := seed
		t.Run(fmt.Sprintf("seed%d", seed), func(t *testing.T) {
			got := runEquivSeed(t, seed)
			name := fmt.Sprintf("grant_drop_trace_seed%d.json", seed)
			if outDir != "" {
				if err := os.WriteFile(filepath.Join(outDir, name), got, 0o644); err != nil {
					t.Fatal(err)
				}
				return
			}
			want, err := os.ReadFile(filepath.Join("testdata", name))
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(got, want) {
				var g, wnt []equivStep
				_ = json.Unmarshal(got, &g)
				_ = json.Unmarshal(want, &wnt)
				for i := range g {
					if i < len(wnt) && fmt.Sprint(g[i]) != fmt.Sprint(wnt[i]) {
						t.Fatalf("step %d (%s) differs:\n got %+v\nwant %+v", i, g[i].Kind, g[i], wnt[i])
					}
				}
				t.Fatalf("the trace differs from %s", name)
			}
		})
	}
}
