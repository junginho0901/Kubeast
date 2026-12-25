package connectioncheck

import (
	"fmt"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// Question is one SubjectAccessReview the check asks: may this identity do this, and what the install needs the answer to be.
type Question struct {
	// Row is the row the answer goes to.
	Row         string
	Role        string // viewer, operator, admin, cache, investigator or alert-engine
	Verb        string
	Group       string
	Resource    string
	Subresource string
	Name        string
	// Want is the answer a working install gives.
	Want bool
}

// Roles a Question names.
const (
	RoleViewer       = "viewer"
	RoleOperator     = "operator"
	RoleAdmin        = "admin"
	RoleCache        = "cache"
	RoleInvestigator = "investigator"
	RoleAlertEngine  = "alert-engine"
)

// checkUser is the user name the docs' `kubectl auth can-i` lines use.
const checkUser = "check"

// Questions are the RBAC questions of a cluster, the same the docs' Check block asks (TestSARQuestionsAreTheDocsChecks).
// investigator adds the alert investigator's two, alertEngine the alert engine's read of events (its proxy and the
// credential's right to act as its group are rows of their own).
func Questions(investigator, alertEngine bool) []Question {
	qs := []Question{
		{Row: "viewer_reads", Role: RoleViewer, Verb: "list", Resource: "pods", Want: true},
		{Row: "viewer_no_secrets", Role: RoleViewer, Verb: "get", Resource: "secrets", Want: false},
		{Row: "operator_writes", Role: RoleOperator, Verb: "patch", Group: "apps", Resource: "deployments", Want: true},
		{Row: "admin_all", Role: RoleAdmin, Verb: "create", Group: "rbac.authorization.k8s.io", Resource: "clusterrolebindings", Want: true},
	}
	for _, r := range []struct{ resource string }{{"rolebindings"}, {"clusterrolebindings"}, {"roles"}, {"clusterroles"}} {
		qs = append(qs, Question{Row: "cache_rbac_watch", Role: RoleCache, Verb: "watch", Group: "rbac.authorization.k8s.io", Resource: r.resource, Want: true})
	}
	if investigator {
		qs = append(qs,
			Question{Row: "investigator", Role: RoleInvestigator, Verb: "get", Resource: "pods", Subresource: "log", Want: true},
			Question{Row: "investigator", Role: RoleInvestigator, Verb: "get", Resource: "secrets", Want: false},
		)
	}
	if alertEngine {
		qs = append(qs, Question{Row: "alert_engine", Role: RoleAlertEngine, Verb: "list", Resource: "events", Want: true})
	}
	return qs
}

// Subject is the user and groups a Question is asked as: the groups the transport sends a person of that role, so the
// answer is the cluster's for what a screen would send.
func Subject(role, clusterID string) (user string, groups []string) {
	switch role {
	case RoleCache:
		return "kubeast:cache", []string{auth.GroupViewer}
	case RoleInvestigator:
		return auth.UserInvestigator, []string{auth.GroupInvestigator}
	case RoleAlertEngine:
		return auth.UserAlertEngine, []string{auth.GroupAlertEngine}
	}
	name := map[string]string{RoleViewer: "Read", RoleOperator: "Write", RoleAdmin: "Admin"}[role]
	p := auth.TokenPayload{Email: checkUser, Roles: map[string]string{clusterID: name}}
	_, groups = p.Impersonation(clusterID)
	return checkUser, append(groups, "system:authenticated")
}

// CanI is the kubectl line that asks the question by hand.
func (q Question) CanI(clusterID string) string {
	user, groups := Subject(q.Role, clusterID)
	var b strings.Builder
	b.WriteString("kubectl --context <cluster> auth can-i " + q.Verb + " " + q.resource())
	if q.Subresource != "" {
		b.WriteString(" --subresource=" + q.Subresource)
	}
	b.WriteString(" -A --as=" + user)
	for _, g := range groups {
		b.WriteString(" --as-group=" + g)
	}
	return b.String()
}

func (q Question) resource() string {
	if q.Group == "" {
		return q.Resource
	}
	return q.Resource + "." + q.Group
}

// Answer is what the cluster said to a Question: Err is why it could not be asked.
type Answer struct {
	Allowed bool
	Err     string
}

// AnswerRow turns the answers to the questions of one row into the row.
func AnswerRow(id, clusterID string, qs []Question, answers []Answer) Row {
	row := Row{ID: id, State: Ok}
	var wrong, unasked []string
	for i, q := range qs {
		desc := q.Verb + " " + q.resource()
		if q.Subresource != "" {
			desc += "/" + q.Subresource
		}
		switch {
		case answers[i].Err != "":
			unasked = append(unasked, desc)
			if row.Verify == "" {
				row.Verify = q.CanI(clusterID)
			}
		case answers[i].Allowed != q.Want:
			if q.Want {
				wrong = append(wrong, desc+" is refused")
			} else {
				wrong = append(wrong, desc+" is allowed")
			}
		}
	}
	switch {
	case len(wrong) > 0:
		row.State = Warn
		for i, q := range qs {
			if q.Want && answers[i].Err == "" && !answers[i].Allowed {
				row.State = Missing
			}
		}
		row.Detail = strings.Join(wrong, "; ")
		row.Fix = &Fix{Kind: "command", Text: "scripts/render-target-rbac.sh -f values.yaml | kubectl --context <cluster> apply -f -", Doc: DocRBAC}
	case len(unasked) > 0:
		row.State = Unchecked
		row.Detail = "could not ask the cluster: " + answerErr(answers)
	default:
		row.Detail = fmt.Sprintf("%d of %d answers as the install expects", len(qs), len(qs))
	}
	return row
}

func answerErr(answers []Answer) string {
	for _, a := range answers {
		if a.Err != "" {
			return a.Err
		}
	}
	return ""
}

// ViewerGroup is the group a Read person reaches the cluster as, for the viewer-proxy question.
func ViewerGroups(clusterID string) (user string, groups []string) {
	return Subject(RoleViewer, clusterID)
}

// CustomRoleGroup is the group a custom role's person is sent in (kubeast:role:<slug>), "" when the role acts as no group.
func CustomRoleGroup(roleName, clusterID string) string {
	p := auth.TokenPayload{Email: checkUser, Roles: map[string]string{clusterID: roleName}}
	_, groups := p.Impersonation(clusterID)
	for _, g := range groups {
		if strings.HasPrefix(g, "kubeast:role:") {
			return g
		}
	}
	return ""
}
