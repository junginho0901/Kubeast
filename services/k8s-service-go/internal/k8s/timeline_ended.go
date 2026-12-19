package k8s

import (
	"context"
	"slices"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// Whether the object a timeline event row is about is still there (the AI tool asks with with_ended, ai.endedAcrossTools):
// a row about a Pod the namespace's pod list does not hold, whose event is older than a minute, says ended_because gone;
// a row about a ReplicaSet says what issues_ended.go says of it (gone, superseded or scaled_to_zero). A namespace's pods and
// ReplicaSets are read once, and only when a row of that kind is in the list; a list that cannot be read marks nothing.

const (
	// timelineEndedWait and timelineEndedNamespaces bound the lists the marks are made from
	timelineEndedWait       = 3 * time.Second
	timelineEndedNamespaces = 10
)

func isPodObject(object map[string]interface{}) bool {
	return mapStr(object, "kind") == "Pod" && apiGroup(mapStr(object, "api_version")) == ""
}

func isReplicaSetObject(object map[string]interface{}) bool {
	return mapStr(object, "kind") == "ReplicaSet" && apiGroup(mapStr(object, "api_version")) == "apps"
}

// MarkTimelineEnded gives the event rows of res an ended_because. The rows may be shared with other answers, so a marked
// row is a copy and the list of rows is a new one; unmarked rows stay as they are.
func (s *Service) MarkTimelineEnded(ctx context.Context, res *TimelineResult, now time.Time) {
	if res == nil || len(res.Events) == 0 {
		return
	}
	podRows := map[string]bool{}
	setRows := map[string]bool{}
	for _, e := range res.Events {
		object, _ := e["involved_object"].(map[string]interface{})
		namespace := mapStr(object, "namespace")
		if namespace == "" {
			continue
		}
		switch {
		case isPodObject(object):
			podRows[namespace] = true
		case isReplicaSetObject(object):
			setRows[namespace] = true
		}
	}
	// the marks are a help and the call is not: past this many namespaces, or this much time, no row is marked and the
	// timeline answers as it would without them
	if len(podRows) > timelineEndedNamespaces || len(setRows) > timelineEndedNamespaces {
		return
	}
	var cancel context.CancelFunc
	ctx, cancel = context.WithTimeout(ctx, timelineEndedWait)
	defer cancel()
	pods := map[string]map[string]bool{}
	for namespace := range podRows {
		names := map[string]bool{}
		err := eachPage(ctx, metav1.ListOptions{Limit: podListChunk}, func(lo metav1.ListOptions) (*corev1.PodList, error) {
			return s.clientsetCtx(ctx).CoreV1().Pods(namespace).List(ctx, lo)
		}, func(l *corev1.PodList) {
			for i := range l.Items {
				names[l.Items[i].Name] = true
			}
		})
		if err == nil {
			pods[namespace] = names
		}
	}
	sets := map[string]func(string) string{}
	for namespace := range setRows {
		if verdict, ok := s.replicaSetVerdicts(ctx, namespace); ok {
			sets[namespace] = verdict
		}
	}
	if ctx.Err() != nil || (len(pods) == 0 && len(sets) == 0) {
		return
	}
	events := slices.Clone(res.Events)
	for i, e := range events {
		object, _ := e["involved_object"].(map[string]interface{})
		namespace, name := mapStr(object, "namespace"), mapStr(object, "name")
		why := ""
		switch {
		case isPodObject(object):
			if names, ok := pods[namespace]; ok && !names[name] {
				if seen, err := time.Parse(time.RFC3339, mapStr(e, "timestamp")); err == nil && seen.Before(now.Add(-newObjectGrace)) {
					why = EndedGone
				}
			}
		case isReplicaSetObject(object):
			if verdict, ok := sets[namespace]; ok {
				why = verdict(name)
			}
		}
		if why == "" {
			continue
		}
		row := make(map[string]interface{}, len(e)+1)
		for k, v := range e {
			row[k] = v
		}
		row["ended_because"] = why
		events[i] = row
	}
	res.Events = events
}
