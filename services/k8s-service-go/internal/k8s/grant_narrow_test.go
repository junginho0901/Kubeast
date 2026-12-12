package k8s

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	authorizationv1 "k8s.io/api/authorization/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	k8stesting "k8s.io/client-go/testing"
)

func pr(verbs, groups, resources []string) rbacv1.PolicyRule {
	return rbacv1.PolicyRule{Verbs: verbs, APIGroups: groups, Resources: resources}
}

var (
	listDeployments = pr([]string{"list"}, []string{"apps"}, []string{"deployments"})
	listPods        = pr([]string{"list"}, []string{""}, []string{"pods"})
)

func roleOfRules(name string, rules ...rbacv1.PolicyRule) *rbacv1.ClusterRole {
	return &rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: name}, Rules: rules}
}

// answerOf keeps an answer of cluster "a" about user (in groups) to a list of resource in shop, as the checks keep it.
func (r *grantRig) answerOf(key string, allowed bool, user string, groups []string, group, resource string) {
	q := accessQuestion{verb: "list", group: group, resource: resource, ns: "shop"}
	r.s.accessAnswers.set(key, allowed, time.Now().Add(time.Minute), answerWho{cluster: "a", user: user, groups: groups, epoch: r.s.accessAnswers.currentEpoch(), q: q, at: time.Now().UnixNano()})
}

// mark is the drop sequence a first-rows turn would hold now; changed says whether a drop since then names user.
func (r *grantRig) mark() uint64 { return r.s.GrantsGeneration(person("alice@example.com")) }

func (r *grantRig) changed(since uint64, user string) bool {
	return r.s.GrantChangedSince(person(user), since)
}

func (r *grantRig) has(key string) bool {
	_, ok := r.s.accessAnswers.get(key, time.Now())
	return ok
}

func (r *grantRig) steady(t *testing.T, key string) {
	t.Helper()
	time.Sleep(300 * time.Millisecond)
	if !r.has(key) {
		t.Errorf("answer %s went", key)
	}
}

// A role that only gains rules (a CRD installed into an aggregated role) drops no allow and does not move the
// generation; the refusals of the people it reaches are dropped, so a grant it gave is asked for again at once.
func TestARoleThatOnlyGainsRulesDropsOnlyRefusals(t *testing.T) {
	r := newGrantRig(t, true, roleOfRules("view", listDeployments), roleBinding("rb", "alice@example.com"))
	r.started(t)
	r.answerOf("allow", true, "alice@example.com", nil, "apps", "deployments")
	r.answerOf("refusal", false, "alice@example.com", nil, "", "pods")
	gen := r.mark()
	if _, err := r.cs.RbacV1().ClusterRoles().Update(context.Background(), roleOfRules("view", listDeployments, listPods, pr([]string{"get"}, []string{"example.com"}, []string{"widgets"})), metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool { return !r.has("refusal") }, "the refusal to be dropped")
	r.steady(t, "allow")
	if r.changed(gen, "alice@example.com") {
		t.Error("a first-rows turn would end unsure for a role that only gained rules")
	}
}

// A rule taken away drops the allows it covers and keeps the others of the same people.
func TestARuleRemovedDropsOnlyTheAllowsItCovers(t *testing.T) {
	r := newGrantRig(t, true, roleOfRules("view", listDeployments, listPods), roleBinding("rb", "alice@example.com"))
	r.started(t)
	r.answerOf("deployments", true, "alice@example.com", nil, "apps", "deployments")
	r.answerOf("pods", true, "alice@example.com", nil, "", "pods")
	gen := r.mark()
	if _, err := r.cs.RbacV1().ClusterRoles().Update(context.Background(), roleOfRules("view", listDeployments), metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool { return !r.has("pods") }, "the pods answer to be dropped")
	r.steady(t, "deployments")
	if !r.changed(gen, "alice@example.com") {
		t.Error("alice's turn would not end unsure for a rule taken away")
	}
	if r.changed(gen, "bob@example.com") {
		t.Error("bob's turn would end unsure for a rule only alice has")
	}
}

// A wildcard rule taken away drops every allow of the people its bindings name.
func TestARemovedWildcardRuleDropsEveryAllowOfItsSubjects(t *testing.T) {
	all := pr([]string{"*"}, []string{"*"}, []string{"*"})
	r := newGrantRig(t, true, roleOfRules("view", all), roleBinding("rb", "alice@example.com"))
	r.started(t)
	r.answerOf("deployments", true, "alice@example.com", nil, "apps", "deployments")
	r.answerOf("pods", true, "alice@example.com", nil, "", "pods")
	if _, err := r.cs.RbacV1().ClusterRoles().Update(context.Background(), roleOfRules("view", listDeployments), metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool { return !r.has("pods") && !r.has("deployments") }, "every allow of alice to be dropped")
}

// A change of a role reaches the people its bindings name and no others.
func TestARoleChangeReachesOnlyTheSubjectsOfItsBindings(t *testing.T) {
	other := roleBinding("rb-other", "bob@example.com")
	other.RoleRef.Name = "other"
	r := newGrantRig(t, true, roleOfRules("view", listPods), roleOfRules("other", listPods), roleBinding("rb", "alice@example.com"), other)
	r.started(t)
	r.answerOf("alice", true, "alice@example.com", nil, "", "pods")
	r.answerOf("bob", true, "bob@example.com", nil, "", "pods")
	r.answerOf("carol", true, "carol@example.com", nil, "", "pods")
	if _, err := r.cs.RbacV1().ClusterRoles().Update(context.Background(), roleOfRules("view", listDeployments), metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool { return !r.has("alice") }, "alice's answer to be dropped")
	r.steady(t, "bob")
	r.steady(t, "carol")
}

// A binding that names someone more drops that person's refusals and no allow.
func TestABindingAddedDropsOnlyRefusals(t *testing.T) {
	r := newGrantRig(t, true, roleOfRules("view", listPods))
	r.started(t)
	r.answerOf("allow", true, "alice@example.com", nil, "", "pods")
	r.answerOf("refusal", false, "alice@example.com", nil, "apps", "deployments")
	r.answerOf("bob-refusal", false, "bob@example.com", nil, "apps", "deployments")
	gen := r.mark()
	if _, err := r.cs.RbacV1().RoleBindings("shop").Create(context.Background(), roleBinding("rb", "alice@example.com"), metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool { return !r.has("refusal") }, "alice's refusal to be dropped")
	r.steady(t, "allow")
	r.steady(t, "bob-refusal")
	if r.changed(gen, "alice@example.com") {
		t.Error("a turn would end unsure for a binding that only gave")
	}
}

// A binding of service accounts only reaches no kept answer and moves nothing.
func TestABindingOfServiceAccountsOnlyChangesNothing(t *testing.T) {
	r := newGrantRig(t, true, roleOfRules("view", listPods))
	r.started(t)
	r.answerOf("alice", true, "alice@example.com", nil, "", "pods")
	gen := r.mark()
	rb := roleBinding("rb-sa", "")
	rb.Subjects = []rbacv1.Subject{{Kind: rbacv1.ServiceAccountKind, Name: "runner", Namespace: "ci"}}
	if _, err := r.cs.RbacV1().RoleBindings("shop").Create(context.Background(), rb, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := r.cs.RbacV1().RoleBindings("shop").Delete(context.Background(), "rb-sa", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	r.steady(t, "alice")
	if r.s.GrantsGeneration(person("alice@example.com")) != gen || r.changed(gen, "alice@example.com") {
		t.Error("the drop sequence moved for a service account's binding")
	}
}

// The default screens' answers (mayListGroup, remembered for the Pods page, nodes, namespaces and the dashboard's
// counts) are dropped on a removed binding too, with the shared reads' switch off: the next check goes to the cluster.
func TestTheDefaultScreensAnswerIsDroppedWithListReadsOff(t *testing.T) {
	r := newGrantRig(t, true, roleBinding("rb", "alice@example.com"))
	ctx := person("alice@example.com")
	r.started(t)
	if allowed, err := r.s.mayListGroup(ctx, r.b, "apps", "deployments", "shop"); err != nil || !allowed {
		t.Fatalf("mayListGroup = %v, %v", allowed, err)
	}
	asked := len(r.api.requests())
	if allowed, _ := r.s.mayListGroup(ctx, r.b, "apps", "deployments", "shop"); !allowed || len(r.api.requests()) != asked {
		t.Fatalf("the kept answer was not used: %v, %d more requests", allowed, len(r.api.requests())-asked)
	}
	r.deny("alice@example.com")
	if err := r.cs.RbacV1().RoleBindings("shop").Delete(context.Background(), "rb", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool {
		allowed, err := r.s.mayListGroup(ctx, r.b, "apps", "deployments", "shop")
		return err == nil && !allowed
	}, "the Pods screen's answer to be asked again and refused")
}

// A kept answer that was asked after the watch started is not dropped by its first sync.
func TestTheFirstSyncDropsOnlyAnswersOlderThanTheWatch(t *testing.T) {
	r := newGrantRig(t, true)
	q := accessQuestion{verb: "list", resource: "pods", ns: "shop"}
	end := time.Now().Add(time.Minute)
	r.s.accessAnswers.set("old", true, end, answerWho{cluster: "a", user: "alice@example.com", q: q, at: time.Now().Add(-time.Second).UnixNano()})
	r.s.accessAnswers.set("new", true, end, answerWho{cluster: "a", user: "alice@example.com", q: q, at: time.Now().Add(time.Hour).UnixNano()})
	r.started(t)
	if r.has("old") {
		t.Error("an answer asked before the watch stayed")
	}
	if !r.has("new") {
		t.Error("an answer asked after the watch's sync went")
	}
}

// A question asked again after its answer was dropped goes behind the others (turnLimiter's asked-again rule).
func TestReAsksAfterADropGoBehindOtherRequests(t *testing.T) {
	r := newGrantRig(t, true, roleBinding("rb", "alice@example.com"))
	r.started(t)
	ctx := person("alice@example.com")
	if got := r.s.SharedListAccess(ctx, "apps", "deployments", "shop"); got != "" {
		t.Fatalf("access = %q", got)
	}
	_, key := r.s.strictAnswerKey(ctx, attrsList("apps", "deployments", "shop"))
	if r.s.answered.askedAgain("a question never asked", time.Now()) {
		t.Fatal("a question never asked is taken as asked again")
	}
	if err := r.cs.RbacV1().RoleBindings("shop").Delete(context.Background(), "rb", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool { return !r.kept(ctx) }, "the answer to be dropped")
	if !r.s.answered.askedAgain(key, time.Now()) {
		t.Error("the question asked after a drop is not taken as asked again")
	}
}

// kubeast:cache may not read RBAC: the gauge says 0, one line is logged, and the answers end by their time (a removed
// binding drops nothing).
func TestAForbiddenGrantWatchFallsBackToTheKeptAnswerAndSaysSo(t *testing.T) {
	r := newGrantRig(t, true, roleBinding("rb", "alice@example.com"))
	r.cs.PrependReactor("list", "*", func(action k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewForbidden(schema.GroupResource{Group: "rbac.authorization.k8s.io", Resource: action.GetResource().Resource}, "", nil)
	})
	ctx := person("alice@example.com")
	if got := r.s.SharedListAccess(ctx, "apps", "deployments", "shop"); got != "" {
		t.Fatalf("access = %q", got)
	}
	grantEventually(t, func() bool {
		r.b.grantMu.Lock()
		defer r.b.grantMu.Unlock()
		return r.b.grants == nil && !r.b.grantsFailedAt.IsZero()
	}, "the refused watch to stop")
	if up, ok := watchUpSeries(t)["a"]; !ok || up != 0 {
		t.Errorf("kubeast_grant_watch_up = %v (present %v), want 0", up, ok)
	}
	if !r.kept(ctx) {
		t.Error("the answer did not stay for its time")
	}
}

// A synced watch says 1 and the series ends with the bundle.
func TestTheGrantWatchGaugeIsOneWhileInStep(t *testing.T) {
	r := newGrantRig(t, true)
	r.started(t)
	if up := watchUpSeries(t)["a"]; up != 1 {
		t.Errorf("kubeast_grant_watch_up = %v, want 1", up)
	}
	_ = r.b.Close()
	if n := len(watchUpSeries(t)); n != 0 {
		t.Errorf("%d series left after the bundle closed", n)
	}
}

func TestRuleMatchingFollowsTheAPIServers(t *testing.T) {
	q := func(verb, group, resource, sub, name string) accessQuestion {
		return accessQuestion{verb: verb, group: group, resource: resource, sub: sub, name: name}
	}
	cases := []struct {
		rule rbacv1.PolicyRule
		q    accessQuestion
		want bool
	}{
		{listPods, q("list", "", "pods", "", ""), true},
		{listPods, q("watch", "", "pods", "", ""), false},
		{listPods, q("list", "", "pods", "log", ""), false},
		{pr([]string{"*"}, []string{"*"}, []string{"*"}), q("get", "apps", "deployments", "scale", ""), true},
		{pr([]string{"get"}, []string{""}, []string{"pods/log"}), q("get", "", "pods", "log", ""), true},
		{pr([]string{"get"}, []string{""}, []string{"pods/*"}), q("get", "", "pods", "exec", ""), false}, // not a wildcard: ResourceMatches matches it literally
		{pr([]string{"get"}, []string{""}, []string{"*/scale"}), q("get", "", "pods", "scale", ""), true},
		{rbacv1.PolicyRule{Verbs: []string{"get"}, APIGroups: []string{""}, Resources: []string{"configmaps"}, ResourceNames: []string{"a"}}, q("get", "", "configmaps", "", "b"), false},
		{rbacv1.PolicyRule{Verbs: []string{"get"}, APIGroups: []string{""}, Resources: []string{"configmaps"}, ResourceNames: []string{"a"}}, q("get", "", "configmaps", "", "a"), true},
		{rbacv1.PolicyRule{Verbs: []string{"get"}, NonResourceURLs: []string{"/healthz"}}, q("get", "", "pods", "", ""), false},
	}
	for i, c := range cases {
		if got := ruleAllows(c.rule, c.q); got != c.want {
			t.Errorf("case %d: ruleAllows = %v, want %v", i, got, c.want)
		}
	}
}

func TestRemovedRulesIsWhatNoNewRuleCovers(t *testing.T) {
	all := pr([]string{"*"}, []string{"*"}, []string{"*"})
	crd := pr([]string{"get", "list"}, []string{"example.com"}, []string{"widgets"})
	if got := removedRules([]rbacv1.PolicyRule{listPods}, []rbacv1.PolicyRule{crd, listPods}); len(got) != 0 {
		t.Errorf("a role that gained a rule removed %v", got)
	}
	if got := removedRules([]rbacv1.PolicyRule{listPods, crd}, []rbacv1.PolicyRule{crd}); len(got) != 1 || got[0].Resources[0] != "pods" {
		t.Errorf("removed = %v, want the pods rule", got)
	}
	if got := removedRules([]rbacv1.PolicyRule{all}, []rbacv1.PolicyRule{listPods}); len(got) != 1 {
		t.Errorf("a wildcard narrowed to one rule removed %v, want the wildcard", got)
	}
	if got := removedRules([]rbacv1.PolicyRule{listPods}, []rbacv1.PolicyRule{all}); len(got) != 0 {
		t.Errorf("a rule widened to a wildcard removed %v", got)
	}
	namedOnly := rbacv1.PolicyRule{Verbs: []string{"list"}, APIGroups: []string{""}, Resources: []string{"pods"}, ResourceNames: []string{"a"}}
	if got := removedRules([]rbacv1.PolicyRule{listPods}, []rbacv1.PolicyRule{namedOnly}); len(got) != 1 {
		t.Errorf("a rule narrowed to names removed %v, want it", got)
	}
}

// BenchmarkForgetAllowsMatching is one change of a role against 7 000 kept answers (700 people, about ten each).
func BenchmarkForgetAllowsMatching(b *testing.B) {
	rules := []rbacv1.PolicyRule{listPods}
	scopes := grantScopes{"": &subjectSet{users: namesOf("u3@example.com"), groups: map[string]bool{}}}
	b.ReportAllocs()
	for range b.N {
		b.StopTimer()
		var a accessAnswers
		end := time.Now().Add(time.Minute)
		for p := range 700 {
			for k := range 10 {
				a.set(fmt.Sprintf("%d-%d", p, k), true, end, answerWho{cluster: "a", user: fmt.Sprintf("u%d@example.com", p), q: accessQuestion{verb: "list", resource: []string{"pods", "nodes", "namespaces"}[k%3], ns: fmt.Sprintf("ns%d", k)}})
			}
		}
		b.StartTimer()
		a.forgetAllowsMatching("a", scopes, rules, false)
	}
}

// BenchmarkRemovedRulesAggregatedAdmin is the rule difference of an aggregated admin role of 400 rules that gained one.
func BenchmarkRemovedRulesAggregatedAdmin(b *testing.B) {
	var old []rbacv1.PolicyRule
	for i := range 400 {
		old = append(old, pr([]string{"get", "list", "watch"}, []string{fmt.Sprintf("g%d.example.com", i)}, []string{"things", "other"}))
	}
	updated := append(append([]rbacv1.PolicyRule(nil), old...), listPods)
	b.ReportAllocs()
	for range b.N {
		if got := removedRules(old, updated); len(got) != 0 {
			b.Fatal("removed rules for a gain")
		}
	}
}

// watchUpSeries is the lines of kubeast_grant_watch_up by cluster.
func watchUpSeries(t *testing.T) map[string]float64 {
	t.Helper()
	reg := prometheus.NewPedanticRegistry()
	reg.MustRegister(grantWatchUp)
	mf, err := reg.Gather()
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]float64{}
	for _, f := range mf {
		for _, m := range f.GetMetric() {
			for _, l := range m.GetLabel() {
				if l.GetName() == "cluster" {
					out[l.GetValue()] = m.GetGauge().GetValue()
				}
			}
		}
	}
	return out
}

func attrsList(group, resource, ns string) authorizationv1.ResourceAttributes {
	return authorizationv1.ResourceAttributes{Verb: "list", Group: group, Resource: resource, Namespace: ns}
}
