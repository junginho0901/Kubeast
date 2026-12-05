package k8s

import (
	"context"
	"sync"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	rbacv1 "k8s.io/api/rbac/v1"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// accessAnswers are the access checks' answers this process got from the clusters, each kept until its end. They decide
// what a caller is shown of the reads made as kubeast:cache, so they stay in this process and out of the shared cache:
// every replica asks the cluster for itself.
type accessAnswers struct {
	mu   sync.RWMutex
	kept map[string]accessAnswer
	// sweepAt is the count at which set next drops the ended answers.
	sweepAt int
	// epoch counts the drops by the RBAC watch (record): a question asked before a drop that reached it and answered
	// after it is kept only answerAfterForget, since the cluster may have answered it from before the change that dropped
	// the others. The drops themselves are kept per cluster (access_drops.go).
	epoch uint64
	drops map[string]*dropLog
}

type accessAnswer struct {
	allowed bool
	end     int64 // unix nanoseconds
	who     answerWho
}

// answerWho is whose answer a kept answer is, which the key (a hash of the identity) does not tell: the cluster, the
// name the review went out as and its groups. An answer asked as a shared name for the groups of the people it stands
// for (askAsGroups) has no user and byGroups set.
type answerWho struct {
	cluster  string
	user     string
	groups   []string
	byGroups bool
	// epoch is accessAnswers.epoch when the question was asked (whoOf, groupsWho).
	epoch uint64
	// q is the question the review asked and at when (unix nanoseconds): what the RBAC watch matches a removed rule
	// against, and which answers a watch that came into step covered.
	q  accessQuestion
	at int64
}

// answerAfterForget is how long an answer lasts that was asked before answers were dropped and came after: the answer
// is used by the question that asked it and soon asked again.
const answerAfterForget = time.Second

// accessAnswersSweepMin is how many answers are kept before set looks for ended ones. Each ends within podAccessTTL, so
// what stays is the questions answered in the last minute.
const accessAnswersSweepMin = 1024

// get is key's answer while it lasts.
func (a *accessAnswers) get(key string, now time.Time) (allowed, ok bool) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	e, found := a.kept[key]
	if !found || e.end <= now.UnixNano() {
		return false, false
	}
	return e.allowed, true
}

// until is key's answer and when it ends, while it lasts.
func (a *accessAnswers) until(key string, now time.Time) (allowed bool, end time.Time, ok bool) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	e, found := a.kept[key]
	if !found || e.end <= now.UnixNano() {
		return false, time.Time{}, false
	}
	return e.allowed, time.Unix(0, e.end), true
}

// currentEpoch is the epoch an answer asked now is tagged with.
func (a *accessAnswers) currentEpoch() uint64 {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.epoch
}

// set keeps key's answer, whose question who asked, until end — or, when answers were dropped since it was asked, only
// answerAfterForget.
func (a *accessAnswers) set(key string, allowed bool, end time.Time, who answerWho) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.kept == nil {
		a.kept = map[string]accessAnswer{}
	}
	if a.reachedSince(who, allowed, who.epoch) {
		end = minTime(end, time.Now().Add(answerAfterForget))
	}
	// an answer asked after a drop is not taken out by one that was asked before it and came later
	if e, ok := a.kept[key]; ok && e.end > time.Now().UnixNano() && e.who.epoch > who.epoch {
		return
	}
	a.kept[key] = accessAnswer{allowed: allowed, end: end.UnixNano(), who: who}
	if len(a.kept) < max(a.sweepAt, accessAnswersSweepMin) {
		return
	}
	now := time.Now().UnixNano()
	for k, e := range a.kept {
		if e.end <= now {
			delete(a.kept, k)
		}
	}
	// Twice what stayed, so the walk does not run on every set of a full map.
	a.sweepAt = 2 * len(a.kept)
}

// forget drops key's answer, so the next question of it asks the cluster again.
func (a *accessAnswers) forget(key string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	_, had := a.kept[key]
	delete(a.kept, key)
	return had
}

// forgetAllowsMatching drops, on cluster, the allows of the people the scopes name that the rules cover (every allow of
// theirs when allRules is set: the role they were granted by is gone from what the watch holds), and says how many.
// An answer asked of a question no rule covers is kept, as when a role only lost another resource. The map holds the
// questions of the last minute, so it is walked whole.
func (a *accessAnswers) forgetAllowsMatching(cluster string, scopes grantScopes, rules []rbacv1.PolicyRule, allRules bool) int {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.record(cluster, dropRec{kind: dropAllows, scopes: scopes, rules: rules, allRules: allRules})
	n := 0
	for k, e := range a.kept {
		if e.who.cluster != cluster || !e.allowed || !scopes.reaches(e.who, e.who.q) {
			continue
		}
		if allRules || anyRuleAllows(rules, e.who.q) {
			delete(a.kept, k)
			n++
		}
	}
	return n
}

// forgetRefusals drops, on cluster, the refusals of the people the scopes name, and says how many: a grant given to
// them is then asked for again at once.
func (a *accessAnswers) forgetRefusals(cluster string, scopes grantScopes) int {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.record(cluster, dropRec{kind: dropRefusals, scopes: scopes})
	n := 0
	for k, e := range a.kept {
		if e.who.cluster != cluster || e.allowed || !scopes.reaches(e.who, e.who.q) {
			continue
		}
		delete(a.kept, k)
		n++
	}
	return n
}

// forgetBefore drops every answer of cluster that was asked before t, and says how many: what a watch that came into
// step at t did not cover.
func (a *accessAnswers) forgetBefore(cluster string, t time.Time) int {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.record(cluster, dropRec{kind: dropSync})
	n := 0
	for k, e := range a.kept {
		if e.who.cluster == cluster && e.who.at < t.UnixNano() {
			delete(a.kept, k)
			n++
		}
	}
	return n
}

func minTime(a, b time.Time) time.Time {
	if b.Before(a) {
		return b
	}
	return a
}

// clusterKey is the name this process's answers and grant watches know b's cluster by.
func clusterKey(ctx context.Context, b *clientBundle) string {
	if b != nil && b.id != "" {
		return string(b.id)
	}
	return string(ctxClusterID(ctx))
}

// whoOf is whose answer a review asked in ctx on b's cluster is: the name and groups the request goes out as. Take it
// before the review is sent, so an answer that comes after a drop is known for one asked before it.
func (s *Service) whoOf(ctx context.Context, b *clientBundle, attrs authorizationv1.ResourceAttributes) answerWho {
	w := answerWho{cluster: clusterKey(ctx, b), epoch: s.accessAnswers.currentEpoch(), q: questionOf(attrs), at: time.Now().UnixNano()}
	if p, ok := auth.FromContext(ctx); ok {
		w.user, w.groups = p.Impersonation(w.cluster)
	}
	return w
}

// groupsWho is whoOf for a review asked as the shared name for groups (askAsGroups).
func (s *Service) groupsWho(ctx context.Context, b *clientBundle, groups []string, attrs authorizationv1.ResourceAttributes) answerWho {
	return answerWho{cluster: clusterKey(ctx, b), groups: groups, byGroups: true, epoch: s.accessAnswers.currentEpoch(), q: questionOf(attrs), at: time.Now().UnixNano()}
}

// clear drops every answer (a cluster's bundle rebuilt).
func (a *accessAnswers) clear() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.kept, a.sweepAt = nil, 0
}
