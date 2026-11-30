package k8s

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"

	"github.com/junginho0901/kubeast/services/pkg/response"
	"github.com/junginho0901/kubeast/services/pkg/wiring"
)

// What changed around when each issue began (IssuesOptions.NearChanges, which the AI tools ask with ai.causeDiscovery),
// in a named namespace: the spec changes of the issue's object, of the workload that made its pod or pods, of the
// ConfigMaps and Secrets those pods use (volumes, projected sources, env and envFrom), and of the Services and
// NetworkPolicies that select them — at most nearChangesMax a row (up to nearBefore from before its start and its slack,
// then up to nearAfter after), nearFields field names each. The changes are the timeline's changes view with its further
// sources (GetTimelineChangesWith, the last nearWindow); a change's time is the last write of its manager, an earlier
// write of the same manager is not kept. Restarts, node conditions, HPA scales and syncs are what follows a cause, not a
// change of a spec, and are left out. The pods' references and labels are read from the pages the check reads anyway;
// the NetworkPolicies are listed once as the caller. A source the view could not read is a Collector row changes_near:
// a row without changed_near is then not one whose objects did not change. Nothing is inferred: a change is a candidate.

const (
	nearChangesMax = 3
	nearBefore     = 3
	nearAfter      = 2
	nearFields     = 5
	nearSlack      = 30 * time.Second
	nearWindow     = 24 * time.Hour
	// nearRowsMax is how many rows, critical and warning, get their changes, in the check's order.
	nearRowsMax = 20
	// nearReadLimit is how many changes of the window the view keeps for the rows.
	nearReadLimit = 500
)

// The relations of a change's object to the issue's.
const (
	RelationItself    = "itself"
	RelationWorkload  = "workload"
	RelationConfig    = "config"
	RelationSelectsIt = "selects_it"
	RelationPolicy    = "policy"
)

// nearKinds are the kinds whose changes are a spec's.
var nearKinds = map[string]bool{"Deployment": true, "StatefulSet": true, "DaemonSet": true, "ConfigMap": true, "Secret": true, "Service": true, "NetworkPolicy": true}

// NearChange is one change of an object related to an issue's, around when it began.
type NearChange struct {
	When     string   `json:"when"`
	Kind     string   `json:"kind"`
	Name     string   `json:"name"`
	What     string   `json:"what"`
	By       string   `json:"by,omitempty"`
	Fields   []string `json:"fields,omitempty"`
	Note     string   `json:"note,omitempty"`
	Relation string   `json:"relation"`
	// FromStart is how far it is from the issue's start: "4m10s before", "20s after", "at the start", or "start not
	// known" (then the newest are kept).
	FromStart string `json:"from_start"`
}

// podRel is what a pod, or the pods of a workload, are related to: "Kind/name" → relation.
type podRel map[string]string

// nearRelations keeps the relations of the pods read and of their workloads, by issue ID.
type nearRelations struct {
	mu         sync.Mutex
	services   []*wiredService
	policies   []namedSelector
	byPod      map[string]podRel
	byWorkload map[string]podRel
}

type namedSelector struct {
	name     string
	selector labels.Selector
}

// policiesFor lists the NetworkPolicies of namespace as the caller, with their pod selectors.
func (s *Service) policiesFor(ctx context.Context, namespace string) ([]namedSelector, error) {
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return nil, errNotLoaded
	}
	var out []namedSelector
	err := eachPage(ctx, metav1.ListOptions{Limit: podListChunk}, func(lo metav1.ListOptions) (*networkingv1.NetworkPolicyList, error) {
		return cs.NetworkingV1().NetworkPolicies(namespace).List(ctx, lo)
	}, func(l *networkingv1.NetworkPolicyList) {
		for i := range l.Items {
			if sel, err := metav1.LabelSelectorAsSelector(&l.Items[i].Spec.PodSelector); err == nil {
				out = append(out, namedSelector{name: l.Items[i].Name, selector: sel})
			}
		}
	})
	return out, err
}

func newNearRelations(services []*wiredService, policies []namedSelector) *nearRelations {
	return &nearRelations{services: services, policies: policies, byPod: map[string]podRel{}, byWorkload: map[string]podRel{}}
}

// pod keeps what p is related to, and adds it to its workload's.
func (n *nearRelations) pod(p *corev1.Pod) {
	if n == nil {
		return
	}
	rel := podRel{}
	workload := workloadIssueID(p)
	if parts := strings.SplitN(workload, "/", 3); len(parts) == 3 {
		rel[parts[0]+"/"+parts[2]] = RelationWorkload
	}
	for _, ref := range configRefs(p) {
		rel[ref] = RelationConfig
	}
	for _, svc := range n.services {
		if svc.namespace == p.Namespace && wiring.Selects(svc.selector, p.Labels) {
			rel["Service/"+svc.name] = RelationSelectsIt
		}
	}
	for _, np := range n.policies {
		if np.selector.Matches(labels.Set(p.Labels)) {
			rel["NetworkPolicy/"+np.name] = RelationPolicy
		}
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	n.byPod[issueID("Pod", p.Namespace, p.Name)] = rel
	if workload != "" {
		w := n.byWorkload[workload]
		if w == nil {
			w = podRel{}
			n.byWorkload[workload] = w
		}
		for k, v := range rel {
			if v != RelationWorkload {
				w[k] = v
			}
		}
	}
}

// configRefs are the ConfigMaps and Secrets a pod's containers and volumes name, as "Kind/name".
func configRefs(p *corev1.Pod) []string {
	seen := map[string]bool{}
	add := func(kind, name string) {
		if name != "" {
			seen[kind+"/"+name] = true
		}
	}
	for _, v := range p.Spec.Volumes {
		if v.ConfigMap != nil {
			add("ConfigMap", v.ConfigMap.Name)
		}
		if v.Secret != nil {
			add("Secret", v.Secret.SecretName)
		}
		if v.Projected != nil {
			for _, src := range v.Projected.Sources {
				if src.ConfigMap != nil {
					add("ConfigMap", src.ConfigMap.Name)
				}
				if src.Secret != nil {
					add("Secret", src.Secret.Name)
				}
			}
		}
	}
	for _, c := range append(append([]corev1.Container{}, p.Spec.InitContainers...), p.Spec.Containers...) {
		for _, from := range c.EnvFrom {
			if from.ConfigMapRef != nil {
				add("ConfigMap", from.ConfigMapRef.Name)
			}
			if from.SecretRef != nil {
				add("Secret", from.SecretRef.Name)
			}
		}
		for _, e := range c.Env {
			if e.ValueFrom == nil {
				continue
			}
			if r := e.ValueFrom.ConfigMapKeyRef; r != nil {
				add("ConfigMap", r.Name)
			}
			if r := e.ValueFrom.SecretKeyRef; r != nil {
				add("Secret", r.Name)
			}
		}
	}
	out := make([]string, 0, len(seen))
	for k := range seen {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// related is what an issue's object is related to.
func (n *nearRelations) related(is Issue) podRel {
	rel := podRel{is.Kind + "/" + is.Name: RelationItself}
	n.mu.Lock()
	defer n.mu.Unlock()
	from := n.byWorkload[is.ID]
	if is.Kind == "Pod" {
		from = n.byPod[is.ID]
	}
	for k, v := range from {
		if _, ok := rel[k]; !ok {
			rel[k] = v
		}
	}
	return rel
}

// issueStart is when the record shows an issue began: its timing's first, its first_seen, its since or its last_seen.
func issueStart(is Issue) time.Time {
	for _, s := range []string{timingFirst(is), is.FirstSeen, is.Since, is.LastSeen} {
		if t, err := time.Parse(time.RFC3339, s); err == nil {
			return t
		}
	}
	return time.Time{}
}

func timingFirst(is Issue) string {
	if is.Timing == nil {
		return ""
	}
	return is.Timing.First
}

// attachNearChanges reads the changes of namespace and gives each of the first nearRowsMax critical and warning rows the
// changes of what it is related to; it returns the Collector row for what the view could not read, if any, with unread
// (what the relations could not read) said too.
func (s *Service) attachNearChanges(ctx context.Context, issues []Issue, rel *nearRelations, namespace string, now time.Time, unread string) []Issue {
	res, err := s.GetTimelineChangesWith(ctx, namespace, now.Add(-nearWindow), now, nearReadLimit, ChangesOptions{More: true})
	if err != nil {
		return []Issue{nearNotRead("the changes could not be read: " + response.Public(err))}
	}
	var names []string
	if unread != "" {
		names = append(names, unread)
	}
	rows := 0
	for i := range issues {
		is := &issues[i]
		if is.Kind == "Collector" || is.Severity == severityInfo {
			continue
		}
		if rows++; rows > nearRowsMax {
			break
		}
		is.ChangedNear = nearChangesOf(res.Changes, rel.related(*is), issueStart(*is))
	}
	notRead, _ := res.Summary["not_read"].(map[string]string)
	sources := make([]string, 0, len(notRead))
	for source, why := range notRead {
		sources = append(sources, source+": "+why)
	}
	sort.Strings(sources)
	if names = append(names, sources...); len(names) > 0 {
		return []Issue{nearNotRead("these could not be read, so a row without changed_near may have had a change there: " + strings.Join(names, "; "))}
	}
	return nil
}

// nearChangesOf picks the changes of the related objects around start: newest first in changes.
func nearChangesOf(changes []TimelineChange, rel podRel, start time.Time) []NearChange {
	var before, after []TimelineChange
	for _, ch := range changes {
		relation, ok := rel[ch.Kind+"/"+ch.Name]
		if !ok || !nearKinds[ch.Kind] || ch.at.IsZero() || relation == "" {
			continue
		}
		if start.IsZero() || !ch.at.After(start.Add(nearSlack)) {
			before = append(before, ch)
		} else {
			after = append(after, ch)
		}
	}
	if len(before) > nearBefore {
		before = before[:nearBefore]
	}
	sort.SliceStable(after, func(i, j int) bool { return after[i].at.Before(after[j].at) })
	if len(after) > nearAfter {
		after = after[:nearAfter]
	}
	picked := append(before, after...)
	if len(picked) > nearChangesMax {
		picked = picked[:nearChangesMax]
	}
	var out []NearChange
	for _, ch := range picked {
		out = append(out, NearChange{When: ch.When, Kind: ch.Kind, Name: ch.Name, What: ch.What, By: ch.By, Fields: changeFields(ch),
			Note: shortNote(ch), Relation: rel[ch.Kind+"/"+ch.Name], FromStart: fromStart(ch.at, start)})
	}
	return out
}

// changeFields are the names of what a change changed: a rollout's fields, or those a write's manager sets.
func changeFields(ch TimelineChange) []string {
	var out []string
	add := func(name string) {
		if name != "" && len(out) < nearFields && !containsString(out, name) {
			out = append(out, name)
		}
	}
	for _, f := range ch.Changed {
		add(f.Field)
	}
	if sets, ok := strings.CutPrefix(ch.Note, "its manager sets "); ok {
		sets, _, _ = strings.Cut(sets, ";")
		for _, name := range strings.Split(sets, ", ") {
			add(strings.TrimSpace(name))
		}
	}
	return out
}

// shortNote is a change's note within 160 characters, without the field names changeFields took.
func shortNote(ch TimelineChange) string {
	note := ch.Note
	if _, rest, ok := strings.Cut(note, "; "); ok && strings.HasPrefix(note, "its manager sets ") {
		note = rest
	}
	if r := []rune(note); len(r) > 160 {
		note = string(r[:160]) + "…"
	}
	return note
}

func fromStart(at, start time.Time) string {
	if start.IsZero() {
		return "start not known"
	}
	d := start.Sub(at).Round(time.Second)
	switch {
	case d > 0:
		return d.String() + " before"
	case d < 0:
		return (-d).String() + " after"
	}
	return "at the start"
}

func nearNotRead(why string) Issue {
	return Issue{ID: "Collector/changes_near", Kind: "Collector", Name: "changes_near", Severity: severityInfo, Reason: "NotRead",
		Message: fmt.Sprintf("What changed near each issue (changed_near) is partial: %s", why)}
}
