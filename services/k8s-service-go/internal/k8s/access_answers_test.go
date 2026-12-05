package k8s

import (
	"errors"
	"fmt"
	"testing"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	rbacv1 "k8s.io/api/rbac/v1"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
)

// The answers that decide what a caller sees of the reads made as kubeast:cache come from the cluster to this process:
// an entry of the same name in the shared cache decides nothing, the answers are not written there, and an answer
// asked again within its minute is not asked of the cluster again.
func TestAccessAnswersComeFromTheClusterNotTheSharedCache(t *testing.T) {
	api := &reviewAPI{allow: func(string, []string, authorizationv1.ResourceAttributes) bool { return false }}
	b := api.bundle(t)
	s := &Service{cache: cache.New("", 0, 0, "")}
	ctx := callerCtx("bob")
	for _, question := range []string{"pods_list_allowed:", "nodes_list_allowed:", "apps/deployments_list_allowed:"} {
		s.cache.Set(ctx, s.clusterCacheKey(ctx, question), true, time.Minute)
	}
	ci := overviewInformersWithPods(t)

	ask := func(round string) {
		t.Helper()
		if all, namespaces, err := s.podListAccess(ctx, b, ""); !errors.Is(err, errPodsForbidden) {
			t.Errorf("%s: pods page access = %v %v %v, want the cluster's refusal", round, all, namespaces, err)
		}
		if ok, err := s.mayList(ctx, b, "nodes", ""); ok || err != nil {
			t.Errorf("%s: node list access = %v %v, want the cluster's refusal", round, ok, err)
		}
		ov := ci.overviewFor(nil)
		if err := s.keepListable(ctx, b, ci, nil, ov); err != nil {
			t.Fatal(err)
		}
		if refused, _ := ov["refused"].([]string); len(refused) != len(overviewCounts) {
			t.Errorf("%s: overview refused %v, want every count", round, refused)
		}
	}
	ask("first")
	asked := api.count("bob")
	if asked != len(overviewCounts) {
		t.Errorf("the cluster was asked %d questions, want one per kind (%d)", asked, len(overviewCounts))
	}
	ask("again")
	if got := api.count("bob"); got != asked {
		t.Errorf("asked again within the minute: %d more questions to the cluster, want none", got-asked)
	}
	var written bool
	if s.cache.Peek(ctx, s.clusterCacheKey(ctx, "services_list_allowed:"), &written) {
		t.Errorf("an answer was written to the shared cache: %v", written)
	}
}

// An answer ends at its end, and many questions of the last minute stay while ended ones go.
func TestAccessAnswersEndAndDoNotPileUp(t *testing.T) {
	var a accessAnswers
	now := time.Now()
	a.set("live", true, now.Add(time.Minute), answerWho{})
	a.set("ended", true, now.Add(-time.Millisecond), answerWho{})
	if allowed, ok := a.get("live", now); !ok || !allowed {
		t.Fatalf("live answer = %v %v", allowed, ok)
	}
	if _, ok := a.get("ended", now); ok {
		t.Fatal("an ended answer was given")
	}
	for i := range 5000 {
		a.set(fmt.Sprintf("old-%d", i), false, now.Add(-time.Millisecond), answerWho{})
	}
	a.mu.RLock()
	n := len(a.kept)
	a.mu.RUnlock()
	if n > 2*accessAnswersSweepMin {
		t.Errorf("%d answers kept, most of them ended", n)
	}
	if allowed, ok := a.get("live", time.Now()); !ok || !allowed {
		t.Fatalf("the live answer went with the ended ones: %v %v", allowed, ok)
	}
}

func namesOf(m ...string) map[string]bool {
	out := map[string]bool{}
	for _, v := range m {
		out[v] = true
	}
	return out
}

// forgetAllowsMatching drops the allows of the people a scope names, as a user or by a group they have (a shared answer
// for groups too), whose question a rule covers, on that cluster only; refusals and other questions stay.
func TestForgetAllowsMatchingDropsTheCoveredAllowsOfTheNamedPeopleOfOneClusterOnly(t *testing.T) {
	var a accessAnswers
	end := time.Now().Add(time.Minute)
	list := accessQuestion{verb: "list", group: "apps", resource: "deployments", ns: "shop"}
	pods := accessQuestion{verb: "list", resource: "pods", ns: "shop"}
	a.set("alice-list", true, end, answerWho{cluster: "a", user: "alice@example.com", groups: []string{"kubeast:viewer"}, q: list})
	a.set("alice-pods", true, end, answerWho{cluster: "a", user: "alice@example.com", groups: []string{"kubeast:viewer"}, q: pods})
	a.set("alice-no", false, end, answerWho{cluster: "a", user: "alice@example.com", q: list})
	a.set("bob-list", true, end, answerWho{cluster: "a", user: "bob@example.com", groups: []string{"kubeast:operator"}, q: list})
	a.set("alice-b", true, end, answerWho{cluster: "b", user: "alice@example.com", q: list})
	a.set("shared-op", true, end, answerWho{cluster: "a", groups: []string{"kubeast:authenticated", "kubeast:operator"}, byGroups: true, q: list})
	a.set("shared-view", true, end, answerWho{cluster: "a", groups: []string{"kubeast:authenticated", "kubeast:viewer"}, byGroups: true, q: list})
	has := func(key string) bool { _, ok := a.get(key, time.Now()); return ok }
	scopes := grantScopes{"shop": &subjectSet{users: namesOf("alice@example.com"), groups: namesOf("kubeast:operator")}}
	rule := []rbacv1.PolicyRule{{APIGroups: []string{"apps"}, Resources: []string{"deployments"}, Verbs: []string{"list"}}}

	if n := a.forgetAllowsMatching("a", scopes, rule, false); n != 3 {
		t.Errorf("dropped %d answers, want 3 (alice's list, bob's by his group, the shared answer of that group)", n)
	}
	for key, want := range map[string]bool{"alice-list": false, "bob-list": false, "shared-op": false, "alice-pods": true, "alice-no": true, "shared-view": true, "alice-b": true} {
		if has(key) != want {
			t.Errorf("%s kept = %v, want %v", key, has(key), want)
		}
	}
	if n := a.forgetAllowsMatching("a", scopes, nil, true); n != 1 || has("alice-pods") {
		t.Errorf("with every rule: dropped %d, alice's pods answer kept %v, want her last allow only", n, has("alice-pods"))
	}
	if n := a.forgetRefusals("a", scopes); n != 1 || has("alice-no") || !has("alice-b") {
		t.Errorf("forgetRefusals dropped %d; alice's refusal kept %v", n, has("alice-no"))
	}
	if n := a.forgetBefore("b", time.Now().Add(time.Hour)); n != 1 || has("alice-b") || !has("shared-view") {
		t.Errorf("forgetBefore(b) dropped %d; alice-b kept %v, a's shared answer kept %v", n, has("alice-b"), has("shared-view"))
	}
}

// An answer that was asked before answers were dropped and came after is kept only a second, so it does not outlive the
// change that dropped the others.
func TestAnAnswerAskedBeforeADropAndSetAfterItLastsASecond(t *testing.T) {
	var a accessAnswers
	who := answerWho{cluster: "a", user: "alice@example.com", epoch: a.currentEpoch()}
	a.forgetBefore("a", time.Now())
	a.set("late", true, time.Now().Add(time.Minute), who)
	if _, end, ok := a.until("late", time.Now()); !ok || time.Until(end) > 2*answerAfterForget {
		t.Fatalf("a late answer = %v %v, want one ending within %v", end, ok, answerAfterForget)
	}
	a.set("fresh", true, time.Now().Add(time.Minute), answerWho{cluster: "a", epoch: a.currentEpoch()})
	if _, end, ok := a.until("fresh", time.Now()); !ok || time.Until(end) < 30*time.Second {
		t.Fatalf("an answer asked after the drop = %v %v, want it kept its minute", end, ok)
	}
}
