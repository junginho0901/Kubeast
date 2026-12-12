package k8s

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// A role that grants pods does not grant pods/log; pods/log itself, */log and * do, and pods/* is no wildcard (the API
// server's ResourceMatches). The same holds for what a role stopped granting: pods/log to pods/* is a rule taken away,
// to */log or * it is not.
func TestSubresourceRulesMatchLikeTheAPIServer(t *testing.T) {
	logQ := accessQuestion{verb: "get", resource: "pods", sub: "log", ns: "shop"}
	podQ := accessQuestion{verb: "get", resource: "pods", ns: "shop"}
	get := func(res ...string) rbacv1.PolicyRule { return pr([]string{"get"}, []string{""}, res) }
	for _, c := range []struct {
		resources []string
		q         accessQuestion
		want      bool
	}{
		{[]string{"pods"}, logQ, false},
		{[]string{"pods"}, podQ, true},
		{[]string{"pods/log"}, logQ, true},
		{[]string{"pods/log"}, podQ, false},
		{[]string{"pods/*"}, logQ, false}, // not a wildcard: the API server's ResourceMatches takes it literally
		{[]string{"pods/*"}, podQ, false},
		{[]string{"*"}, logQ, true},
		{[]string{"*"}, podQ, true},
		{[]string{"*/log"}, logQ, true},
		{[]string{"*/exec"}, logQ, false},
		{[]string{"pods/exec"}, logQ, false},
	} {
		if got := ruleAllows(get(c.resources...), c.q); got != c.want {
			t.Errorf("rule on %v asked %+v: %v, want %v", c.resources, c.q, got, c.want)
		}
	}
	for _, c := range []struct {
		old, now []string
		removed  bool
	}{
		{[]string{"pods", "pods/log"}, []string{"pods"}, true},
		{[]string{"pods"}, []string{"pods/*"}, true},
		{[]string{"pods/log"}, []string{"pods/*"}, true},
		{[]string{"pods/log"}, []string{"*/log"}, false},
		{[]string{"pods/log"}, []string{"*"}, false},
		{[]string{"pods/log"}, []string{"pods"}, true},
	} {
		if got := len(removedRules([]rbacv1.PolicyRule{get(c.old...)}, []rbacv1.PolicyRule{get(c.now...)})) > 0; got != c.removed {
			t.Errorf("%v became %v: removed %v, want %v", c.old, c.now, got, c.removed)
		}
	}
}

// An answer that was asked before a drop is not kept only when the drop reached its person, cluster and question; a drop
// of another person, another cluster, another namespace, refusals only, or rules the question is not covered by leaves it
// its full time.
func TestADropThatDoesNotReachAnAnswerDoesNotShortenIt(t *testing.T) {
	end := time.Now().Add(time.Minute)
	list := accessQuestion{verb: "list", group: "apps", resource: "deployments", ns: "shop"}
	alice := func(ns string) grantScopes {
		return grantScopes{ns: &subjectSet{users: namesOf("alice@example.com")}}
	}
	deployRule := []rbacv1.PolicyRule{listDeployments}
	podsRule := []rbacv1.PolicyRule{listPods}
	for _, c := range []struct {
		name    string
		drop    func(a *accessAnswers)
		shorten bool
	}{
		{"another person", func(a *accessAnswers) {
			a.forgetAllowsMatching("a", grantScopes{"shop": &subjectSet{users: namesOf("bob@example.com")}}, nil, true)
		}, false},
		{"another cluster", func(a *accessAnswers) { a.forgetAllowsMatching("b", alice("shop"), nil, true) }, false},
		{"another namespace", func(a *accessAnswers) { a.forgetAllowsMatching("a", alice("other"), nil, true) }, false},
		{"refusals only", func(a *accessAnswers) { a.forgetRefusals("a", alice("shop")) }, false},
		{"rules the question is not covered by", func(a *accessAnswers) { a.forgetAllowsMatching("a", alice("shop"), podsRule, false) }, false},
		{"her allows by a covering rule", func(a *accessAnswers) { a.forgetAllowsMatching("a", alice("shop"), deployRule, false) }, true},
		{"her allows, every rule", func(a *accessAnswers) { a.forgetAllowsMatching("a", alice("shop"), nil, true) }, true},
		{"the watch's first sync", func(a *accessAnswers) { a.forgetBefore("a", time.Now()) }, true},
	} {
		var a accessAnswers
		who := answerWho{cluster: "a", user: "alice@example.com", epoch: a.currentEpoch(), q: list}
		c.drop(&a)
		a.set("k", true, end, who)
		_, until, ok := a.until("k", time.Now())
		if ok == c.shorten {
			t.Errorf("%s: kept = %v, want %v", c.name, ok, !c.shorten)
		}
		if ok && time.Until(until) < 30*time.Second {
			t.Errorf("%s: kept only %v", c.name, time.Until(until))
		}
	}
}

// A question asked before a drop and answered after it is not the answer of a caller that came after the drop: the
// caller asks the cluster itself, and the old answer neither joins it nor outlives it.
func TestACallerAfterADropDoesNotJoinAQuestionAskedBeforeIt(t *testing.T) {
	r := newGrantRig(t, true, roleOfRules("view", listDeployments), roleBinding("rb", "alice@example.com"))
	r.started(t)
	ctx := person("alice@example.com")
	gate := make(chan struct{})
	var calls atomic.Int32
	r.api.allow = func(user string, ra authorizationv1.ResourceAttributes) (bool, int) {
		if calls.Add(1) == 1 {
			<-gate
			return true, 0 // the cluster's answer as it stood before the binding went
		}
		r.mu.Lock()
		defer r.mu.Unlock()
		return !r.denied[user], 0
	}
	type res struct {
		why string
		gen uint64
	}
	ask := func() chan res {
		out := make(chan res, 1)
		go func() {
			why, gen := r.s.FirstRowsAccess(ctx, "apps", "deployments", "shop")
			out <- res{why, gen}
		}()
		return out
	}
	first := ask()
	grantEventually(t, func() bool { return calls.Load() == 1 }, "the first question to go out")
	head := r.s.accessAnswers.clusterHead("a")
	r.deny("alice@example.com")
	if err := r.cs.RbacV1().RoleBindings("shop").Delete(context.Background(), "rb", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool { return r.s.accessAnswers.clusterHead("a") != head && !r.s.rolesUnapplied(r.b) }, "the drop to be applied")
	second := ask()
	grantEventually(t, func() bool { return calls.Load() == 2 }, "the second question to go out of its own")
	close(gate)
	a, b := <-first, <-second
	if a.why != ListRefused {
		t.Errorf("the caller whose question was out across the drop was answered %q, want %q", a.why, ListRefused)
	}
	if b.why != ListRefused {
		t.Errorf("the caller after the drop was answered %q, want %q", b.why, ListRefused)
	}
	if !r.s.GrantChangedSince(ctx, a.gen) {
		t.Error("the first caller's turn would not end unsure although a drop named alice after its question went out")
	}
	if got := r.s.SharedListAccess(ctx, "apps", "deployments", "shop"); got != ListRefused {
		t.Errorf("access after the old answer came in = %q, want %q", got, ListRefused)
	}
}

// While a change of roles is heard and not yet acted on (the second's pacing wait) a first rows turn that starts is
// unsure, and it is let in again once the change is applied.
func TestAFirstRowsTurnDuringARoleChangeWaitIsUnsure(t *testing.T) {
	r := newGrantRig(t, true, clusterRole("view", "list", "watch", "get"), roleBinding("rb", "alice@example.com"))
	r.started(t)
	ctx := person("alice@example.com")
	for _, verbs := range [][]string{{"list", "watch"}, {"list"}} {
		if _, err := r.cs.RbacV1().ClusterRoles().Update(context.Background(), clusterRole("view", verbs...), metav1.UpdateOptions{}); err != nil {
			t.Fatal(err)
		}
	}
	grantEventually(t, func() bool { return r.s.rolesUnapplied(r.b) }, "the second change to wait out its second")
	if why, _ := r.s.FirstRowsAccess(ctx, "apps", "deployments", "shop"); why != ListUnsure {
		t.Errorf("a turn during the wait: %q, want %q", why, ListUnsure)
	}
	grantEventually(t, func() bool { return !r.s.rolesUnapplied(r.b) }, "the change to be applied")
	if why, _ := r.s.FirstRowsAccess(ctx, "apps", "deployments", "shop"); why != "" {
		t.Errorf("a turn after it was applied: %q, want it let in", why)
	}
}

func clusterRoleBinding(name, user string, groups ...string) *rbacv1.ClusterRoleBinding {
	crb := &rbacv1.ClusterRoleBinding{ObjectMeta: metav1.ObjectMeta{Name: name}, RoleRef: rbacv1.RoleRef{Kind: "ClusterRole", Name: "view"}}
	if user != "" {
		crb.Subjects = append(crb.Subjects, rbacv1.Subject{Kind: rbacv1.UserKind, Name: user})
	}
	for _, g := range groups {
		crb.Subjects = append(crb.Subjects, rbacv1.Subject{Kind: rbacv1.GroupKind, Name: g})
	}
	return crb
}

func namespacedRole(name string, rules ...rbacv1.PolicyRule) *rbacv1.Role {
	return &rbacv1.Role{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "shop"}, Rules: rules}
}

func roleBindingToRole(name, role, user string) *rbacv1.RoleBinding {
	rb := roleBinding(name, user)
	rb.RoleRef = rbacv1.RoleRef{Kind: "Role", Name: role}
	return rb
}

// Each of the four objects the watch reads is read: a ClusterRoleBinding taken away drops its subjects' allows.
func TestAClusterRoleBindingRemovedDropsItsSubjectsAllows(t *testing.T) {
	r := newGrantRig(t, true, roleOfRules("view", listDeployments), clusterRoleBinding("crb", "alice@example.com"))
	r.started(t)
	r.answerOf("alice", true, "alice@example.com", nil, "apps", "deployments")
	r.answerOf("bob", true, "bob@example.com", nil, "apps", "deployments")
	if err := r.cs.RbacV1().ClusterRoleBindings().Delete(context.Background(), "crb", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool { return !r.has("alice") }, "alice's answer to be dropped")
	r.steady(t, "bob")
}

// A namespaced Role whose rule is taken away drops the allows of the people bound to it, and a Role deleted drops all
// theirs.
func TestANamespacedRoleChangedOrDeletedDropsItsBoundPeoplesAllows(t *testing.T) {
	r := newGrantRig(t, true, namespacedRole("viewer", listDeployments, listPods), roleBindingToRole("rb", "viewer", "alice@example.com"))
	r.started(t)
	r.answerOf("deployments", true, "alice@example.com", nil, "apps", "deployments")
	r.answerOf("pods", true, "alice@example.com", nil, "", "pods")
	r.answerOf("bob", true, "bob@example.com", nil, "", "pods")
	if _, err := r.cs.RbacV1().Roles("shop").Update(context.Background(), namespacedRole("viewer", listDeployments), metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool { return !r.has("pods") }, "the pods answer to be dropped")
	r.steady(t, "deployments")
	r.steady(t, "bob")
	if err := r.cs.RbacV1().Roles("shop").Delete(context.Background(), "viewer", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool { return !r.has("deployments") }, "the Role's deletion to drop alice's last allow")
	r.steady(t, "bob")
}

// A ClusterRole deleted drops every allow of the people its bindings name.
func TestAClusterRoleDeletedDropsItsBoundPeoplesAllows(t *testing.T) {
	r := newGrantRig(t, true, roleOfRules("view", listDeployments), roleBinding("rb", "alice@example.com"))
	r.started(t)
	r.answerOf("alice", true, "alice@example.com", nil, "apps", "deployments")
	r.answerOf("bob", true, "bob@example.com", nil, "apps", "deployments")
	if err := r.cs.RbacV1().ClusterRoles().Delete(context.Background(), "view", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool { return !r.has("alice") }, "alice's answer to be dropped")
	r.steady(t, "bob")
}

// A binding that names system:authenticated reaches everyone: its removal drops the allows of people it does not name.
func TestABindingOfSystemAuthenticatedReachesEveryone(t *testing.T) {
	r := newGrantRig(t, true, roleOfRules("view", listDeployments), roleBinding("rb-all", "", "system:authenticated"))
	r.started(t)
	r.answerOf("carol", true, "carol@example.com", nil, "apps", "deployments")
	if err := r.cs.RbacV1().RoleBindings("shop").Delete(context.Background(), "rb-all", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool { return !r.has("carol") }, "carol's answer to be dropped")
}

// A service account subject is not a user of that name: Kubeast sends no request as a service account (no path of its
// impersonation names a system:serviceaccount: user), so a binding of one drops nothing, whatever its name looks like.
func TestAServiceAccountSubjectIsNotAUserOfItsName(t *testing.T) {
	r := newGrantRig(t, true, roleOfRules("view", listDeployments))
	rb := roleBinding("rb-sa", "")
	rb.Subjects = []rbacv1.Subject{
		{Kind: rbacv1.ServiceAccountKind, Name: "alice@example.com", Namespace: "ci"},
		{Kind: rbacv1.ServiceAccountKind, Name: "runner", Namespace: "ci"},
	}
	if _, err := r.cs.RbacV1().RoleBindings("shop").Create(context.Background(), rb, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	r.started(t)
	r.answerOf("alice", true, "alice@example.com", nil, "apps", "deployments")
	r.answerOf("sa", true, "system:serviceaccount:ci:runner", nil, "apps", "deployments")
	if err := r.cs.RbacV1().RoleBindings("shop").Delete(context.Background(), "rb-sa", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	r.steady(t, "alice")
	r.steady(t, "sa")
}

// A change made while the watches were down is found when the informers list again: the binding deleted between a
// disconnect and the next list drops its subject's allow.
func TestABindingRemovedWhileTheWatchesWereDownIsFoundAtTheNextList(t *testing.T) {
	r := newGrantRig(t, true, roleOfRules("view", listDeployments), roleBinding("rb", "alice@example.com"))
	r.started(t)
	r.answerOf("alice", true, "alice@example.com", nil, "apps", "deployments")
	r.answerOf("bob", true, "bob@example.com", nil, "apps", "deployments")
	r.disconnect()
	if err := r.cs.RbacV1().RoleBindings("shop").Delete(context.Background(), "rb", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool { return !r.has("alice") }, "alice's answer to be dropped by the list after the disconnect")
	r.steady(t, "bob")
}

// R1: a drop on another cluster, for another person, does not turn a kept answer of alice on cluster a into one of a
// second.
func TestAnUnrelatedDropOfAnotherClusterDoesNotShortenAnAnswer(t *testing.T) {
	var a accessAnswers
	q := accessQuestion{verb: "list", group: "apps", resource: "deployments", ns: "shop"}
	asked := answerWho{cluster: "a", user: "alice@example.com", epoch: a.currentEpoch(), q: q}
	a.forgetRefusals("b", grantScopes{"shop": &subjectSet{users: namesOf("bob@example.com")}})
	a.set("alice", true, time.Now().Add(time.Minute), asked)
	if _, end, ok := a.until("alice", time.Now()); !ok || time.Until(end) < 30*time.Second {
		t.Fatalf("alice's answer = %v %v, want it kept its minute", end, ok)
	}
}

// R2: a change that takes a rule from a role and the binding from the person in one go (a Helm upgrade) leaves no allow
// of the person, whichever informer is heard first and while the role's second of pacing is still running.
func TestARoleRuleAndTheBindingTakenInOneGoLeaveNoAllow(t *testing.T) {
	r := newGrantRig(t, true, roleOfRules("view", listDeployments, listPods), roleOfRules("other", listPods, listDeployments), roleBinding("rb", "alice@example.com"))
	r.started(t)
	// the first change of a role opens the second of pacing
	if _, err := r.cs.RbacV1().ClusterRoles().Update(context.Background(), roleOfRules("other", listPods), metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(100 * time.Millisecond)
	r.answerOf("pods", true, "alice@example.com", nil, "", "pods")
	if _, err := r.cs.RbacV1().ClusterRoles().Update(context.Background(), roleOfRules("view", listDeployments), metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond)
	if err := r.cs.RbacV1().RoleBindings("shop").Delete(context.Background(), "rb", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool { return !r.has("pods") }, "alice's allow to be dropped with the binding")
}

// M1 residual: a question that went out before alice's binding was removed and came after the drop is not kept, so a
// first rows turn that begins after the drop asks the cluster and is refused.
func TestAnAnswerComingAfterTheDropIsNotReadByALaterTurn(t *testing.T) {
	r := newGrantRig(t, true, roleOfRules("view", listDeployments), roleBinding("rb", "alice@example.com"))
	r.started(t)
	ctx := person("alice@example.com")
	gate := make(chan struct{})
	var calls atomic.Int32
	r.api.allow = func(user string, ra authorizationv1.ResourceAttributes) (bool, int) {
		if calls.Add(1) == 1 {
			<-gate
			return true, 0
		}
		r.mu.Lock()
		defer r.mu.Unlock()
		return !r.denied[user], 0
	}
	first := make(chan struct{}, 1)
	go func() {
		r.s.FirstRowsAccess(ctx, "apps", "deployments", "shop")
		first <- struct{}{}
	}()
	grantEventually(t, func() bool { return calls.Load() == 1 }, "the first question to go out")
	head := r.s.accessAnswers.clusterHead("a")
	r.deny("alice@example.com")
	if err := r.cs.RbacV1().RoleBindings("shop").Delete(context.Background(), "rb", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool { return r.s.accessAnswers.clusterHead("a") != head && !r.s.rolesUnapplied(r.b) }, "the drop to be applied")
	close(gate)
	<-first
	why, gen := r.s.FirstRowsAccess(ctx, "apps", "deployments", "shop")
	if why == "" && !r.s.GrantChangedSince(ctx, gen) {
		t.Errorf("a first rows turn begun after the binding was removed is let in")
	}
	if why != ListRefused {
		t.Errorf("the turn after the drop: %q, want %q", why, ListRefused)
	}
}

// A drop log that overflowed (dropLogMax drops of others) no longer says what it dropped: an answer or a turn that began
// before its oldest kept drop is taken as reached.
func TestAnAnswerAskedBeforeTheDropLogOverflowedIsTakenAsReached(t *testing.T) {
	var a accessAnswers
	q := accessQuestion{verb: "list", group: "apps", resource: "deployments", ns: "shop"}
	who := answerWho{cluster: "a", user: "alice@example.com", epoch: a.currentEpoch(), q: q}
	for i := 0; i < dropLogMax+10; i++ {
		a.forgetRefusals("a", grantScopes{"shop": &subjectSet{users: namesOf("bob@example.com")}})
	}
	a.set("old", true, time.Now().Add(time.Minute), who)
	if _, _, ok := a.until("old", time.Now()); ok {
		t.Error("an answer asked before the log overflowed was kept")
	}
	if !a.changedSince(who, who.epoch) {
		t.Error("a turn that began before the log overflowed was not taken as reached")
	}
	after := who
	after.epoch = a.currentEpoch()
	a.set("new", true, time.Now().Add(time.Minute), after)
	if _, _, ok := a.until("new", time.Now()); !ok {
		t.Error("an answer asked after the last drop was not kept")
	}
	if a.changedSince(after, after.epoch) {
		t.Error("a turn that began after the last drop was taken as reached")
	}
}
