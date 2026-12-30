package k8s

import (
	"context"
	"errors"
	"maps"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/anomaly"
)

// Whether the object a Warning event is about is still there (IssuesOptions.EndedByObject, which the AI tools ask with
// ai.issuesEndedByObject and needs Timing): a row only an event made, about an object of a kind the check read by its
// list that the list does not hold, is about an object that is gone, so it no longer happens however recent the event;
// a ReplicaSet row is also over when a newer revision of its Deployment replaced it or it is scaled to zero. The row
// says which in ended_because, is not failing now (timing.still no) and is background stopped. An object the list holds
// that does not look failing is read as before (the event's own quiet time), and a new pod that fails for the same
// reason is a row of its own the check made, still yes. A list that could not be read, in part too, says nothing.

// The values of Issue.EndedBecause.
const (
	EndedGone         = "gone"
	EndedSuperseded   = "superseded"
	EndedScaledToZero = "scaled_to_zero"
)

const revisionAnnotation = "deployment.kubernetes.io/revision"

// newObjectGrace: an event this close to the start of the check may be about an object made after its lists were read.
const newObjectGrace = time.Minute

// endedReadTime bounds the ReplicaSet lists, one per namespace in name order: a namespace not read by then is named on a Collector row.
var endedReadTime = 5 * time.Second

// listedObjects keeps the IDs of the objects the check's lists held.
type listedObjects struct {
	mu  sync.Mutex
	ids map[string]bool
}

func (l *listedObjects) add(kind, namespace, name string) {
	if l == nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.ids == nil {
		l.ids = map[string]bool{}
	}
	l.ids[issueID(kind, namespace, name)] = true
}

func (l *listedObjects) has(id string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.ids[id]
}

// list adds the objects of a list read as maps (name, and namespace when it has one).
func (l *listedObjects) list(kind string, items []map[string]interface{}) {
	for _, it := range items {
		l.add(kind, mapStr(it, "namespace"), mapStr(it, "name"))
	}
}

// markEnded sets EndedBecause on the rows only an event made (own: the check's own rows, before the events') and returns
// the row of what it had no time to read, if any.
func (s *Service) markEnded(ctx context.Context, issues []Issue, own map[string]bool, listed *listedObjects, now time.Time) []Issue {
	unread := map[string]bool{}
	for _, is := range issues {
		if is.Kind == "Collector" {
			unread[is.Name] = true
		}
	}
	rows := map[string][]*Issue{} // ReplicaSet rows by namespace
	for i := range issues {
		is := &issues[i]
		if is.Kind == "Collector" || own[is.ID] {
			continue
		}
		if is.Kind == "ReplicaSet" && apiGroup(is.APIVersion) == "apps" && is.Namespace != "" {
			rows[is.Namespace] = append(rows[is.Namespace], is)
			continue
		}
		list, ok := stoppedLists[is.Kind]
		if !ok || unread[list] || !strings.HasPrefix(is.ID, is.Kind+"/") {
			continue
		}
		// the lists are read before the events: an object made after them, whose event is newer than the check began, is not gone
		if seen, err := time.Parse(time.RFC3339, is.LastSeen); err == nil && seen.Before(now.Add(-newObjectGrace)) && !listed.has(is.ID) {
			is.EndedBecause = EndedGone
		}
	}
	ctx, cancel := context.WithTimeout(ctx, endedReadTime)
	defer cancel()
	var late []string
	for _, namespace := range slices.Sorted(maps.Keys(rows)) {
		if !s.replicaSetsEnded(ctx, namespace, rows[namespace]) && errors.Is(ctx.Err(), context.DeadlineExceeded) {
			late = append(late, namespace)
		}
	}
	if len(late) == 0 {
		return nil
	}
	return []Issue{{ID: "Collector/replicasets", Kind: "Collector", Name: "replicasets", Severity: severityInfo, Reason: anomaly.ReasonEndedNotChecked,
		Message:    "whether ReplicaSet rows are over was not checked, " + notReadIn(late, "the time limit of "+endedReadTime.String()+" passed"),
		Namespaces: late}}
}

// replicaSetsEnded reads the ReplicaSets of one namespace and marks the rows of those that are gone, replaced or scaled
// to zero. A list that cannot be read leaves the rows as they are and returns false.
func (s *Service) replicaSetsEnded(ctx context.Context, namespace string, rows []*Issue) bool {
	verdict, ok := s.replicaSetVerdicts(ctx, namespace)
	if !ok {
		return false
	}
	for _, is := range rows {
		is.EndedBecause = verdict(is.Name)
	}
	return true
}

// replicaSetVerdicts reads the ReplicaSets of one namespace once and gives the ended_because of a ReplicaSet by name
// ("" when it is not over); false when the list could not be read.
func (s *Service) replicaSetVerdicts(ctx context.Context, namespace string) (func(name string) string, bool) {
	type set struct {
		revision int
		replicas int32
		made     int32 // status.replicas: the pods it has made
		owner    string
	}
	found := map[string]set{}
	newest := map[string]int{}
	err := eachPage(ctx, metav1.ListOptions{Limit: podListChunk}, func(lo metav1.ListOptions) (*appsv1.ReplicaSetList, error) {
		return s.clientsetCtx(ctx).AppsV1().ReplicaSets(namespace).List(ctx, lo)
	}, func(l *appsv1.ReplicaSetList) {
		for _, rs := range l.Items {
			cur := set{replicas: 1, made: rs.Status.Replicas}
			if rs.Spec.Replicas != nil {
				cur.replicas = *rs.Spec.Replicas
			}
			cur.revision, _ = strconv.Atoi(rs.Annotations[revisionAnnotation])
			for _, o := range rs.OwnerReferences {
				if o.Kind == "Deployment" && o.Controller != nil && *o.Controller {
					cur.owner = o.Name
				}
			}
			found[rs.Name] = cur
			if cur.owner != "" && cur.revision > newest[cur.owner] {
				newest[cur.owner] = cur.revision
			}
		}
	})
	if err != nil {
		return nil, false
	}
	return func(name string) string {
		rs, ok := found[name]
		switch {
		case !ok:
			return EndedGone
		case rs.owner != "" && rs.revision > 0 && rs.revision < newest[rs.owner] && rs.made >= rs.replicas:
			// replaced and making no pod: one still short of its pods keeps trying to make them, and what it fails at is now
			return EndedSuperseded
		case rs.replicas == 0:
			return EndedScaledToZero
		}
		return ""
	}, true
}
