package k8s

import (
	"context"
	"errors"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// While a cluster is marked unreachable, the Timeline is answered from what this process holds, to a person whose
// access check was answered within accessCheckTTL. Nothing in this file asks the cluster or starts a read of it.

// memoryAnswerMade is called between an answer and the second look at its rights; the tests change it.
var memoryAnswerMade = func() {}

type fromMemoryKey struct{}

// WithTimelineFromMemory marks a request answered from memory alone: the transport sends nothing for it.
func WithTimelineFromMemory(ctx context.Context) context.Context {
	return context.WithValue(ctx, fromMemoryKey{}, true)
}

// TimelineFromMemoryOnly says ctx is so marked.
func TimelineFromMemoryOnly(ctx context.Context) bool { return ctx.Value(fromMemoryKey{}) != nil }

var errRolloutsNotHeld = errors.New("the cluster cannot be reached and no earlier list of the rollouts is held")

// mayListRemembered is mayListGroup by the remembered answer alone.
func (s *Service) mayListRemembered(ctx context.Context, b *clientBundle, group, resource, namespace string) bool {
	if b.authz == nil {
		return true
	}
	what, _ := listCheck(group, resource, namespace)
	allowed, ok := s.rememberedAccess(ctx, s.clusterCacheKey(ctx, what), what)
	return ok && allowed
}

var rolloutResources = []string{"deployments", "replicasets", "controllerrevisions"}

// heldTimeline is what one answer from memory is made of.
type heldTimeline struct {
	namespaces  []string
	events      []*eventWindow // one for each of namespaces
	deployments []map[string]bool
	sets        [][]rolloutRS
	revisions   [][]rolloutCR
	rollouts    bool      // the three kinds are held, and allowed, for every namespace
	at          time.Time // the earliest of what is used
}

func (h *heldTimeline) used(at time.Time) {
	if h.at.IsZero() || at.Before(h.at) {
		h.at = at
	}
}

// heldRows is namespace's part of kind: from its followed table, else the kept read.
func heldRows[T any](h *heldTimeline, b *clientBundle, kind string, kept *keptWindows[T], key string, of func(followTable) T) (T, bool) {
	if t, at, ok := b.follows.peek(kind); ok {
		h.used(at)
		return of(t), true
	}
	v, at, ok := kept.peek(key)
	if ok {
		h.used(at)
	}
	return v, ok
}

// heldFor is what may be answered to the caller from memory: false when a permission of the events is not remembered,
// their list is not held, or what is held is older than a followed list or a late reader is given.
func (s *Service) heldFor(ctx context.Context, namespace string, limit int, late bool) (*clientBundle, *heldTimeline, bool) {
	b := s.bundleForCtx(ctx)
	// nothing is answered from memory with the follow off (multicluster.timelineFollow)
	if b == nil || !b.follows.on || limit < 1 || limit > eventPageSize {
		return nil, nil, false
	}
	h := &heldTimeline{namespaces: []string{namespace}, rollouts: true}
	if scope := scopeFromCtx(ctx); namespace == "" && len(scope) > 0 {
		h.namespaces = scope
	}
	for _, ns := range h.namespaces {
		if !s.mayListRemembered(ctx, b, "", "events", ns) {
			return nil, nil, false
		}
		w, ok := heldRows(h, b, followEventsKind, &b.keptEvents, eventWindowKey(ns, metav1.ListOptions{}, eventPageSize, ""),
			func(t followTable) *eventWindow { return t.(*eventTable).window(ns) })
		if !ok {
			return nil, nil, false
		}
		h.events = append(h.events, w)
	}
	eventsAt := h.at
	for _, ns := range h.namespaces {
		for _, resource := range rolloutResources {
			h.rollouts = h.rollouts && s.mayListRemembered(ctx, b, "apps", resource, ns)
		}
		if !h.rollouts {
			break
		}
		keys, okD := heldRows(h, b, "deployments", &b.keptDeployments, ns,
			func(t followTable) map[string]bool { return deploymentKeys(t.(*rolloutTable[string]), ns) })
		sets, okR := heldRows(h, b, "replicasets", &b.keptReplicaSets, ns,
			func(t followTable) []rolloutRS { return t.(*rolloutTable[rolloutRS]).rows(ns) })
		revisions, okC := heldRows(h, b, "controllerrevisions", &b.keptRevisions, ns,
			func(t followTable) []rolloutCR { return t.(*rolloutTable[rolloutCR]).rows(ns) })
		h.rollouts = okD && okR && okC
		h.deployments, h.sets, h.revisions = append(h.deployments, keys), append(h.sets, sets), append(h.revisions, revisions)
	}
	if !h.rollouts {
		h.at = eventsAt // the rollouts are left out, and their age with them
	}
	old := followStale
	if late {
		old = followGone
	}
	if h.at.IsZero() || keptNow().Sub(h.at) > old {
		return nil, nil, false
	}
	return b, h, true
}

// TimelineInMemory says whether TimelineFromMemory would answer the caller.
func (s *Service) TimelineInMemory(ctx context.Context, namespace string, limit int, late bool) bool {
	_, _, ok := s.heldFor(ctx, namespace, limit, late)
	return ok
}

// TimelineFromMemory is the Timeline of namespace from what is held, saying since when it is and that the cluster
// cannot be reached; false when the caller may not be given it.
func (s *Service) TimelineFromMemory(ctx context.Context, namespace string, hours, limit int, eventType string, late bool) (*TimelineResult, bool) {
	b, h, ok := s.heldFor(ctx, namespace, limit, late)
	if !ok {
		return nil, false
	}
	cutoff := time.Now().Add(-time.Duration(hours) * time.Hour)
	merge := newWindowMerge(limit, len(h.namespaces) == 1)
	for _, w := range h.events {
		merge.add(w.of(eventType), cutoff)
	}
	events := merge.rows()

	rollouts := make([]map[string]interface{}, 0)
	var rolloutsErr error
	if h.rollouts {
		for i := range h.deployments {
			sets := since(h.sets[i], func(rs *rolloutRS) time.Time { return rs.created.Time }, cutoff)
			revisions := since(h.revisions[i], func(cr *rolloutCR) time.Time { return cr.created.Time }, cutoff)
			rollouts = append(rollouts, deploymentRolloutRows(h.deployments[i], sets)...)
			rollouts = append(rollouts, revisionRolloutRows(revisions)...)
		}
		sortRolloutsNewestFirst(rollouts)
	} else {
		rolloutsErr = errRolloutsNotHeld
	}
	res := buildTimelineResult(events, merge.counts, rollouts, rolloutsErr, cutoff, eventType)
	memoryAnswerMade()
	// a right taken while the answer was made gives nothing
	for _, ns := range h.namespaces {
		if !s.mayListRemembered(ctx, b, "", "events", ns) {
			return nil, false
		}
		for _, resource := range rolloutResources {
			if h.rollouts && !s.mayListRemembered(ctx, b, "apps", resource, ns) {
				return nil, false
			}
		}
	}
	res.Live = true
	res.Summary["read_at"] = h.at.UTC().Format(time.RFC3339)
	res.Summary["time_range"].(map[string]interface{})["end"] = res.Summary["read_at"]
	res.Summary["newer_not_ready"] = true
	res.Summary["cluster_unreachable"] = true
	return res, true
}
