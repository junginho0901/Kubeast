package k8s

import (
	rbacv1 "k8s.io/api/rbac/v1"
)

// What the RBAC watch dropped is kept, per cluster, for a short while, so that two things can ask whether a drop
// reached a given person: an answer that was asked before a drop and came after it (set keeps it only
// answerAfterForget when a drop since reached it), and a first rows turn that asked for access before a drop and sends
// after it (changedSince). A drop of another cluster, or of people the answer is not of, reaches neither.

// dropKind is what a drop took away.
type dropKind int

const (
	dropAllows   dropKind = iota // allows of the people a scope names that the rules cover (all of theirs with allRules)
	dropRefusals                 // refusals of the people a scope names
	dropSync                     // every answer asked before the watch came into step
)

// dropLogMax is how many drops of a cluster are kept. An answer or a turn that began before the oldest one still kept is
// taken as reached, as a drop it cannot see may have reached it.
const dropLogMax = 256

type dropRec struct {
	seq      uint64
	kind     dropKind
	scopes   grantScopes
	rules    []rbacv1.PolicyRule
	allRules bool
}

type dropLog struct {
	recs []dropRec
	// lost is the highest seq of a drop no longer kept.
	lost uint64
}

// reaches says whether the drop took, or would have taken, an answer of who that is allowed or refused: by the people
// it named and, for allows, the question its rules covered.
func (r dropRec) reaches(who answerWho, allowed bool) bool {
	switch r.kind {
	case dropSync:
		return true
	case dropRefusals:
		return !allowed && r.scopes.reaches(who, who.q)
	default:
		return allowed && r.scopes.reaches(who, who.q) && (r.allRules || anyRuleAllows(r.rules, who.q))
	}
}

// reachesPerson says whether the drop took allows of who, whatever they were asked: what a first rows turn waits on.
func (r dropRec) reachesPerson(who answerWho) bool {
	switch r.kind {
	case dropSync:
		return true
	case dropAllows:
		for _, set := range r.scopes {
			if set.names(who) {
				return true
			}
		}
	}
	return false
}

// record notes a drop of cluster, under a.mu, and gives it the next seq.
func (a *accessAnswers) record(cluster string, rec dropRec) {
	a.epoch++
	rec.seq = a.epoch
	if a.drops == nil {
		a.drops = map[string]*dropLog{}
	}
	l := a.drops[cluster]
	if l == nil {
		l = &dropLog{}
		a.drops[cluster] = l
	}
	l.recs = append(l.recs, rec)
	if len(l.recs) > dropLogMax {
		l.lost = l.recs[0].seq
		l.recs = append([]dropRec(nil), l.recs[1:]...)
	}
}

// reachedSince says, under a.mu, whether a drop of who's cluster after seq since reached who's answer (allowed or not).
func (a *accessAnswers) reachedSince(who answerWho, allowed bool, since uint64) bool {
	l := a.drops[who.cluster]
	if l == nil {
		return false
	}
	if since < l.lost {
		return true
	}
	for _, r := range l.recs {
		if r.seq > since && r.reaches(who, allowed) {
			return true
		}
	}
	return false
}

// clusterHead is the seq of the last drop of cluster (0 for none), which a question is asked under: a caller that comes
// after a drop does not wait on a question that went out before it.
func (a *accessAnswers) clusterHead(cluster string) uint64 {
	a.mu.RLock()
	defer a.mu.RUnlock()
	if l := a.drops[cluster]; l != nil && len(l.recs) > 0 {
		return l.recs[len(l.recs)-1].seq
	}
	return 0
}

// changedSince says whether a drop after seq since took allows of who, in who's cluster.
func (a *accessAnswers) changedSince(who answerWho, since uint64) bool {
	a.mu.RLock()
	defer a.mu.RUnlock()
	l := a.drops[who.cluster]
	if l == nil {
		return false
	}
	if since < l.lost {
		return true
	}
	for _, r := range l.recs {
		if r.seq > since && r.reachesPerson(who) {
			return true
		}
	}
	return false
}
