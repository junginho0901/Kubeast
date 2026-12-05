package k8s

import (
	"strings"

	authorizationv1 "k8s.io/api/authorization/v1"
	rbacv1 "k8s.io/api/rbac/v1"
)

// accessQuestion is what a kept access answer was asked: the resource attributes of its SelfSubjectAccessReview.
type accessQuestion struct {
	verb, group, resource, sub, ns, name string
}

func questionOf(a authorizationv1.ResourceAttributes) accessQuestion {
	return accessQuestion{verb: a.Verb, group: a.Group, resource: a.Resource, sub: a.Subresource, ns: a.Namespace, name: a.Name}
}

// subjectSet is the people a change of RBAC reaches: the user names and group names its bindings name, and everyone
// when one names system:authenticated.
type subjectSet struct {
	users, groups map[string]bool
	everyone      bool
}

func newSubjectSet() *subjectSet {
	return &subjectSet{users: map[string]bool{}, groups: map[string]bool{}}
}

func (s *subjectSet) empty() bool { return !s.everyone && len(s.users) == 0 && len(s.groups) == 0 }

// add names a subject of a binding.
func (s *subjectSet) add(sub rbacv1.Subject, _ string) {
	switch sub.Kind {
	case rbacv1.UserKind:
		s.users[sub.Name] = true
	case rbacv1.GroupKind:
		if sub.Name == systemAuthenticated {
			s.everyone = true
		}
		s.groups[sub.Name] = true
	}
	// a ServiceAccount is no one Kubeast asks as: a binding naming only those reaches no kept answer
}

func (s *subjectSet) merge(o *subjectSet) {
	if o.everyone {
		s.everyone = true
	}
	for u := range o.users {
		s.users[u] = true
	}
	for g := range o.groups {
		s.groups[g] = true
	}
}

// names says whether w is of one of the people s names: its user, or a group it has.
func (s *subjectSet) names(w answerWho) bool {
	if s.everyone {
		return true
	}
	if w.user != "" && s.users[w.user] {
		return true
	}
	for _, g := range w.groups {
		if s.groups[g] {
			return true
		}
	}
	return false
}

// grantScopes are the people a change reaches by the namespace of the bindings that name them: "" is every namespace.
type grantScopes map[string]*subjectSet

func (g grantScopes) of(ns string) *subjectSet {
	if g[ns] == nil {
		g[ns] = newSubjectSet()
	}
	return g[ns]
}

func (g grantScopes) empty() bool {
	for _, s := range g {
		if !s.empty() {
			return false
		}
	}
	return true
}

// all is every person any scope names.
func (g grantScopes) all() *subjectSet {
	out := newSubjectSet()
	for _, s := range g {
		out.merge(s)
	}
	return out
}

// reaches says whether answer w to question q is of someone a scope names for q's namespace.
func (g grantScopes) reaches(w answerWho, q accessQuestion) bool {
	if s := g[""]; s != nil && s.names(w) {
		return true
	}
	if q.ns != "" {
		if s := g[q.ns]; s != nil && s.names(w) {
			return true
		}
	}
	return false
}

func listHas(list []string, v string) bool {
	for _, l := range list {
		if l == v {
			return true
		}
	}
	return false
}

func listMatches(list []string, v string) bool {
	for _, l := range list {
		if l == "*" || l == v {
			return true
		}
	}
	return false
}

func resourceMatches(rules []string, q accessQuestion) bool {
	for _, r := range rules {
		switch {
		case r == "*", r == q.resource && q.sub == "", q.sub != "" && r == q.resource+"/"+q.sub,
			q.sub != "" && r == "*/"+q.sub, q.sub != "" && r == q.resource+"/*":
			return true
		}
	}
	return false
}

// ruleAllows says whether rule grants what q asks, by the API server's own matching (verb, API group, resource and
// subresource, name).
func ruleAllows(r rbacv1.PolicyRule, q accessQuestion) bool {
	if len(r.Resources) == 0 || !listMatches(r.Verbs, q.verb) || !listMatches(r.APIGroups, q.group) || !resourceMatches(r.Resources, q) {
		return false
	}
	return len(r.ResourceNames) == 0 || (q.name != "" && listHas(r.ResourceNames, q.name))
}

func anyRuleAllows(rules []rbacv1.PolicyRule, q accessQuestion) bool {
	for _, r := range rules {
		if ruleAllows(r, q) {
			return true
		}
	}
	return false
}

// listCovers says whether every item of sub is granted by super ("*" grants everything).
func listCovers(super, sub []string) bool {
	if listHas(super, "*") {
		return true
	}
	for _, v := range sub {
		if v == "*" || !listHas(super, v) {
			return false
		}
	}
	return true
}

// resourcesCover says whether the resources of super grant every resource of sub, subresources too.
func resourcesCover(super, sub []string) bool {
	if listHas(super, "*") {
		return true
	}
	for _, v := range sub {
		if listHas(super, v) {
			continue
		}
		slash := strings.Index(v, "/")
		if slash > 0 && slash < len(v)-1 && v != "*" {
			if listHas(super, v[:slash]+"/*") || listHas(super, "*/"+v[slash+1:]) {
				continue
			}
		}
		return false
	}
	return true
}

// ruleCovers says whether n grants everything r grants (rules of resources only; one rule does not cover another by
// the sum of two, which counts as removed).
func ruleCovers(n, r rbacv1.PolicyRule) bool {
	if len(r.Resources) == 0 {
		return true // a rule of URLs answers no resource question
	}
	if len(n.Resources) == 0 || !listCovers(n.Verbs, r.Verbs) || !listCovers(n.APIGroups, r.APIGroups) || !resourcesCover(n.Resources, r.Resources) {
		return false
	}
	if len(n.ResourceNames) == 0 {
		return true
	}
	return len(r.ResourceNames) > 0 && listCovers(n.ResourceNames, r.ResourceNames)
}

// removedRules are the rules of oldRules that no rule of newRules covers: what a role stopped granting. A role that only
// gains rules (the aggregated view, edit and admin when a CRD is installed) removes none.
func removedRules(oldRules, newRules []rbacv1.PolicyRule) []rbacv1.PolicyRule {
	var out []rbacv1.PolicyRule
	for _, o := range oldRules {
		covered := false
		for _, n := range newRules {
			if ruleCovers(n, o) {
				covered = true
				break
			}
		}
		if !covered {
			out = append(out, o)
		}
	}
	return out
}
