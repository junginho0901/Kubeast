package k8s

import (
	"context"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	authorizationv1 "k8s.io/api/authorization/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// grantRig is a Service of cluster "a" whose kubeast:cache client is a fake clientset holding RBAC objects, answering
// each review by allow, with the RBAC watch on.
type grantRig struct {
	s        *Service
	b        *clientBundle
	cs       *fake.Clientset
	api      *listAccessAPI
	watching atomic.Int32 // watches the fake clientset opened
	mu       sync.Mutex
	denied   map[string]bool // users the cluster now refuses
	watchers []watch.Interface
}

// disconnect ends every watch the clientset gave out, as a dropped connection does: the informers list again.
func (r *grantRig) disconnect() {
	r.mu.Lock()
	ws := r.watchers
	r.watchers = nil
	r.mu.Unlock()
	for _, w := range ws {
		w.Stop()
	}
}

func newGrantRig(t *testing.T, on bool, objs ...runtime.Object) *grantRig {
	t.Helper()
	r := &grantRig{denied: map[string]bool{}}
	r.api = &listAccessAPI{allow: func(user string, ra authorizationv1.ResourceAttributes) (bool, int) {
		r.mu.Lock()
		defer r.mu.Unlock()
		return !r.denied[user], 0
	}}
	r.s = listAccessService(t, r.api, true, ServiceOptions{})
	if on {
		r.s.EnableGrantWatch()
	}
	b, err := r.s.For(personOn("a", auth.TokenPayload{}), "a")
	if err != nil {
		t.Fatal(err)
	}
	r.b = b
	r.cs = fake.NewSimpleClientset(objs...)
	r.cs.PrependWatchReactor("*", func(action k8stesting.Action) (bool, watch.Interface, error) {
		w, err := r.cs.Tracker().Watch(action.GetResource(), action.GetNamespace())
		if err != nil {
			return false, nil, err
		}
		r.watching.Add(1)
		r.mu.Lock()
		r.watchers = append(r.watchers, w)
		r.mu.Unlock()
		return true, w, nil
	})
	b.cacheClient = r.cs
	t.Cleanup(func() { _ = b.Close() })
	return r
}

func (r *grantRig) deny(user string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.denied[user] = true
}

// started starts the watch and waits until it is in step and its four watches are open.
func (r *grantRig) started(t *testing.T) *grantWatch {
	t.Helper()
	g := r.s.grantWatchFor(personOn("a", auth.TokenPayload{}), r.b)
	if g == nil {
		t.Fatal("no grant watch started")
	}
	select {
	case <-g.synced:
	case <-time.After(5 * time.Second):
		t.Fatal("the grant watch did not come into step")
	}
	grantEventually(t, func() bool { return r.watching.Load() >= 4 }, "the four RBAC watches to open")
	return g
}

func grantEventually(t *testing.T, cond func() bool, what string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func person(email string) context.Context {
	return personOn("a", auth.TokenPayload{UserID: "u-" + email, Email: email})
}

func (r *grantRig) kept(ctx context.Context) bool {
	_, key := r.s.strictAnswerKey(ctx, authorizationv1.ResourceAttributes{Verb: "list", Group: "apps", Resource: "deployments", Namespace: "shop"})
	_, ok := r.s.accessAnswers.get(key, time.Now())
	return ok
}

func roleBinding(name, user string, groups ...string) *rbacv1.RoleBinding {
	rb := &rbacv1.RoleBinding{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "shop"}, RoleRef: rbacv1.RoleRef{Kind: "ClusterRole", Name: "view"}}
	if user != "" {
		rb.Subjects = append(rb.Subjects, rbacv1.Subject{Kind: rbacv1.UserKind, Name: user})
	}
	for _, g := range groups {
		rb.Subjects = append(rb.Subjects, rbacv1.Subject{Kind: rbacv1.GroupKind, Name: g})
	}
	return rb
}

func clusterRole(name string, verbs ...string) *rbacv1.ClusterRole {
	return &rbacv1.ClusterRole{ObjectMeta: metav1.ObjectMeta{Name: name}, Rules: []rbacv1.PolicyRule{{APIGroups: []string{"apps"}, Resources: []string{"deployments"}, Verbs: verbs}}}
}

// A binding taken away drops the answers kept for the people it named at once, and no one else's; the next question of
// theirs goes to the cluster.
func TestABindingRemovedDropsTheAnswersOfItsSubjectsAtOnce(t *testing.T) {
	r := newGrantRig(t, true, roleBinding("rb", "alice@example.com"))
	r.started(t)
	alice, bob := person("alice@example.com"), person("bob@example.com")
	for _, ctx := range []context.Context{alice, bob} {
		if got := r.s.SharedListAccess(ctx, "apps", "deployments", "shop"); got != "" {
			t.Fatalf("access before the change: %q", got)
		}
	}
	if !r.kept(alice) || !r.kept(bob) {
		t.Fatal("the answers were not kept")
	}
	var told atomic.Int32
	r.s.OnGrantsChanged(func(cluster string, users, groups map[string]bool, all bool) {
		if cluster == "a" && users["alice@example.com"] && !all {
			told.Add(1)
		}
	})
	r.deny("alice@example.com")
	if err := r.cs.RbacV1().RoleBindings("shop").Delete(context.Background(), "rb", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool { return !r.kept(alice) }, "alice's answer to be dropped")
	if !r.kept(bob) {
		t.Error("bob's answer went with alice's")
	}
	if got := r.s.SharedListAccess(alice, "apps", "deployments", "shop"); got != ListRefused {
		t.Errorf("alice after the binding went: %q, want %q", got, ListRefused)
	}
	if got := r.s.SharedListAccess(bob, "apps", "deployments", "shop"); got != "" {
		t.Errorf("bob after the binding went: %q", got)
	}
	if told.Load() != 1 {
		t.Errorf("those who follow were told %d times, want once", told.Load())
	}
}

// A binding that names a group drops the answer shared by the people of that group and the answers of those who have
// the group, and not of those who do not.
func TestABindingOfAGroupDropsTheGroupsSharedAnswer(t *testing.T) {
	r := newGrantRig(t, true, roleBinding("rb-g", "", "kubeast:operator"))
	r.started(t)
	ctx := person("alice@example.com")
	end := time.Now().Add(time.Minute)
	q := authorizationv1.ResourceAttributes{Verb: "list", Group: "apps", Resource: "deployments", Namespace: "shop"}
	r.s.accessAnswers.set("shared-op", true, end, r.s.groupsWho(ctx, r.b, []string{"kubeast:authenticated", "kubeast:operator"}, q))
	r.s.accessAnswers.set("shared-view", true, end, r.s.groupsWho(ctx, r.b, []string{"kubeast:authenticated", "kubeast:viewer"}, q))
	r.s.accessAnswers.set("op-person", true, end, answerWho{cluster: "a", user: "carol@example.com", groups: []string{"kubeast:operator"}, epoch: r.s.accessAnswers.currentEpoch(), q: questionOf(q), at: time.Now().UnixNano()})
	has := func(key string) bool { _, ok := r.s.accessAnswers.get(key, time.Now()); return ok }
	if err := r.cs.RbacV1().RoleBindings("shop").Delete(context.Background(), "rb-g", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	grantEventually(t, func() bool { return !has("shared-op") }, "the group's shared answer to be dropped")
	if has("op-person") {
		t.Error("the answer of a person of the group stayed")
	}
	if !has("shared-view") {
		t.Error("another group's shared answer went")
	}
}

// A change of a role's rules that takes a rule away drops the allows it covered of the people its bindings name, the
// first change at once and the rest within a second as one drop; an update that changes no rule drops nothing.
func TestARoleRuleChangeDropsTheAllowsOfItsBindingsPeopleOnceASecond(t *testing.T) {
	verbs := []string{"list", "watch", "get", "create", "update", "patch", "delete", "deletecollection", "bind", "escalate"}
	r := newGrantRig(t, true, clusterRole("view", verbs...), roleBinding("rb", "alice@example.com"))
	r.started(t)
	ctx := person("alice@example.com")
	if got := r.s.SharedListAccess(ctx, "apps", "deployments", "shop"); got != "" {
		t.Fatalf("access: %q", got)
	}
	var drops atomic.Int32
	var seen []bool
	var gm sync.Mutex
	genBefore := r.s.GrantsGeneration(ctx)
	r.s.OnGrantsChanged(func(cluster string, users, groups map[string]bool, all bool) {
		if users["alice@example.com"] {
			drops.Add(1)
			gm.Lock()
			seen = append(seen, r.s.GrantChangedSince(ctx, genBefore))
			gm.Unlock()
		}
	})

	// a label alone is no change of the rules
	role := clusterRole("view", verbs...)
	role.Labels = map[string]string{"x": "y"}
	if _, err := r.cs.RbacV1().ClusterRoles().Update(context.Background(), role, metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(300 * time.Millisecond)
	if drops.Load() != 0 || !r.kept(ctx) || r.s.GrantChangedSince(ctx, genBefore) {
		t.Fatalf("a label changed: %d drops, answer kept %v, grant changed %v", drops.Load(), r.kept(ctx), r.s.GrantChangedSince(ctx, genBefore))
	}

	for i := range verbs[:len(verbs)-1] {
		if _, err := r.cs.RbacV1().ClusterRoles().Update(context.Background(), clusterRole("view", verbs[i+1:]...), metav1.UpdateOptions{}); err != nil {
			t.Fatal(err)
		}
	}
	grantEventually(t, func() bool { return drops.Load() >= 1 }, "the first drop")
	time.Sleep(grantChangeCoalesce + 400*time.Millisecond)
	if n := drops.Load(); n < 1 || n > 2 {
		t.Errorf("nine changes made %d drops, want at most two", n)
	}
	if r.kept(ctx) {
		t.Error("an answer stayed after the roles changed")
	}
	if !r.s.GrantChangedSince(ctx, genBefore) {
		t.Error("the drop was not found by GrantChangedSince")
	}
	gm.Lock()
	defer gm.Unlock()
	for _, found := range seen {
		if !found {
			t.Error("told of a drop before GrantChangedSince found it")
		}
	}
}

// Answers made before the watch came into step are dropped when it does, and the generation moves.
func TestAnswersAskedBeforeTheGrantWatchSyncedAreDroppedAtSync(t *testing.T) {
	r := newGrantRig(t, true)
	end := time.Now().Add(time.Minute)
	r.s.accessAnswers.set("early", true, end, answerWho{cluster: "a", user: "alice@example.com", epoch: r.s.accessAnswers.currentEpoch()})
	r.s.accessAnswers.set("elsewhere", true, end, answerWho{cluster: "b", user: "alice@example.com", epoch: r.s.accessAnswers.currentEpoch()})
	gen := r.s.GrantsGeneration(person("alice@example.com"))
	r.started(t)
	if _, ok := r.s.accessAnswers.get("early", time.Now()); ok {
		t.Error("an answer asked before the sync stayed")
	}
	if _, ok := r.s.accessAnswers.get("elsewhere", time.Now()); !ok {
		t.Error("another cluster's answer went")
	}
	if !r.s.GrantChangedSince(person("alice@example.com"), gen) {
		t.Error("the sync was not found by GrantChangedSince")
	}
}

// kubeast:cache may not read RBAC: the first rows' access is unsure (the person reads the list), and the shared read
// of P2 is answered as before; nothing is asked again within overviewRetryAfter.
func TestAGrantWatchKubeastCacheMayNotReadLeavesFirstRowsUnsure(t *testing.T) {
	r := newGrantRig(t, true)
	r.cs.PrependReactor("list", "*", func(action k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewForbidden(schema.GroupResource{Group: "rbac.authorization.k8s.io", Resource: action.GetResource().Resource}, "", nil)
	})
	ctx := person("alice@example.com")
	if got, _ := r.s.FirstRowsAccess(ctx, "apps", "deployments", "shop"); got != ListUnsure {
		t.Errorf("first rows access = %q, want %q", got, ListUnsure)
	}
	if got := r.s.SharedListAccess(ctx, "apps", "deployments", "shop"); got != "" {
		t.Errorf("the shared read's access = %q, want it as before (let in)", got)
	}
	grantEventually(t, func() bool {
		r.b.grantMu.Lock()
		defer r.b.grantMu.Unlock()
		return r.b.grants == nil && !r.b.grantsFailedAt.IsZero()
	}, "the refused watch to stop")
	if got, _ := r.s.FirstRowsAccess(ctx, "apps", "deployments", "shop"); got != ListUnsure {
		t.Errorf("first rows access after the refusal = %q, want %q", got, ListUnsure)
	}
	if g := r.s.grantWatchFor(ctx, r.b); g != nil {
		t.Error("a watch started again within the retry time")
	}
}

// With the RBAC watch in step the first rows' access is the shared read's, with the generation read before it.
func TestFirstRowsAccessIsLetInWhileTheGrantWatchIsInStep(t *testing.T) {
	r := newGrantRig(t, true)
	ctx := person("alice@example.com")
	why, gen := r.s.FirstRowsAccess(ctx, "apps", "deployments", "shop")
	if why != "" {
		t.Fatalf("access = %q", why)
	}
	if gen == 0 {
		t.Error("the generation was read before the watch came into step")
	}
	if now := r.s.GrantsGeneration(ctx); now != gen {
		t.Errorf("the generation moved from %d to %d with no change", gen, now)
	}
	r.deny("alice@example.com")
	if why, _ := r.s.FirstRowsAccess(ctx, "apps", "deployments", "shop"); why != "" {
		t.Errorf("a grant taken away outside RBAC objects is the kept answer's till it ends: %q", why)
	}
}

// While the watch is not enabled (main enables it only where auth.impersonation is on) nothing watches RBAC, every
// check keeps its answer as before and no line of the new counter is made.
func TestNoGrantWatchWhileImpersonationIsOff(t *testing.T) {
	families := func() int {
		reg := prometheus.NewPedanticRegistry()
		reg.MustRegister(accessAnswersDropped)
		mf, err := reg.Gather()
		if err != nil {
			t.Fatal(err)
		}
		n := 0
		for _, f := range mf {
			if strings.HasPrefix(f.GetName(), "kubeast_k8s_access_answers_dropped") {
				n += len(f.GetMetric())
			}
		}
		return n
	}
	before := families()
	r := newGrantRig(t, false)
	ctx := person("alice@example.com")
	if got := r.s.SharedListAccess(ctx, "apps", "deployments", "shop"); got != "" {
		t.Fatalf("access = %q", got)
	}
	if _, _, err := r.s.SharedReadAnswer(ctx, "apps", "deployments", "shop", false); err != nil {
		t.Fatal(err)
	}
	if got, _ := r.s.FirstRowsAccess(ctx, "apps", "deployments", "shop"); got != ListUnsure {
		t.Errorf("first rows access with the watch off = %q, want %q", got, ListUnsure)
	}
	time.Sleep(200 * time.Millisecond)
	if n := len(r.cs.Actions()); n != 0 {
		t.Errorf("the RBAC client got %d requests with the watch off", n)
	}
	if r.b.grants != nil {
		t.Error("a grant watch is running with the watch off")
	}
	if got := families(); got != before {
		t.Errorf("the new counter has %d lines, had %d", got, before)
	}
}

// A person's own read the cluster refused drops the answer (counted as refused) and a question asked again goes to the
// cluster.
func TestSharedListAccessAgainAsksTheClusterAgain(t *testing.T) {
	r := newGrantRig(t, false)
	ctx := person("alice@example.com")
	if got := r.s.SharedListAccess(ctx, "apps", "deployments", "shop"); got != "" {
		t.Fatalf("access = %q", got)
	}
	asked := len(r.api.requests())
	r.deny("alice@example.com")
	if got := r.s.SharedListAccess(ctx, "apps", "deployments", "shop"); got != "" || len(r.api.requests()) != asked {
		t.Fatalf("the kept answer was not used: %q, %d requests more", got, len(r.api.requests())-asked)
	}
	r.s.ForgetSharedListAccess(ctx, "apps", "deployments", "shop")
	if got := r.s.SharedListAccessAgain(ctx, "apps", "deployments", "shop"); got != ListRefused {
		t.Errorf("asked again = %q, want %q", got, ListRefused)
	}
}
