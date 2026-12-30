package k8s

import (
	"context"
	"fmt"
	"sync"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	rsrow "github.com/junginho0901/kubeast/services/k8s-service-go/internal/replicaset"
)

// ========== ReplicaSets ==========

// GetReplicaSets lists replicasets in a namespace.
func (s *Service) GetReplicaSets(ctx context.Context, namespace string) ([]map[string]interface{}, error) {
	list, err := s.clientsetCtx(ctx).AppsV1().ReplicaSets(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, fmt.Errorf("list replicasets: %w", err)
	}
	return formatReplicaSetList(list.Items), nil
}

// GetAllReplicaSets lists replicasets across all namespaces.
func (s *Service) GetAllReplicaSets(ctx context.Context) ([]map[string]interface{}, error) {
	return s.listAcrossNamespaces(ctx, func(ns string) ([]map[string]interface{}, error) {
		list, err := s.clientsetCtx(ctx).AppsV1().ReplicaSets(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return nil, fmt.Errorf("list all replicasets: %w", err)
		}
		return formatReplicaSetList(list.Items), nil
	})
}

// DescribeReplicaSet returns detailed info about a replicaset.
func (s *Service) DescribeReplicaSet(ctx context.Context, namespace, name string) (map[string]interface{}, error) {
	var wg sync.WaitGroup
	var rs *appsv1.ReplicaSet
	var events *corev1.EventList
	var ownedPods []map[string]interface{}
	var rsErr, eventsErr, ownedErr error

	wg.Add(2)
	go func() {
		defer wg.Done()
		rs, rsErr = s.clientsetCtx(ctx).AppsV1().ReplicaSets(namespace).Get(ctx, name, metav1.GetOptions{})
		// the pods follow the object, beside the events: neither waits for the other
		if rsErr == nil {
			ownedPods, ownedErr = s.listOwnedPods(ctx, namespace, "ReplicaSet", name, rs.Spec.Selector)
		}
	}()
	go func() {
		defer wg.Done()
		events, eventsErr = s.objectEvents(ctx, namespace, "ReplicaSet", name)
	}()
	wg.Wait()

	if rsErr != nil {
		return nil, fmt.Errorf("get replicaset %s/%s: %w", namespace, name, rsErr)
	}

	result := rsrow.Info(rs)

	// Additional metadata
	result["uid"] = string(rs.UID)
	result["resource_version"] = rs.ResourceVersion
	result["generation"] = rs.Generation
	result["labels"] = rs.Labels
	result["annotations"] = rs.Annotations

	// ReplicaSet-specific settings
	if rs.Spec.MinReadySeconds > 0 {
		result["min_ready_seconds"] = rs.Spec.MinReadySeconds
	}
	result["fully_labeled_replicas"] = rs.Status.FullyLabeledReplicas
	result["replicas_status"] = map[string]interface{}{
		"desired":   result["replicas"],
		"current":   rs.Status.Replicas,
		"ready":     rs.Status.ReadyReplicas,
		"available": rs.Status.AvailableReplicas,
	}

	// The owner is the list's: the row's owner_references (with `controller`), which the page reads with
	// replicaSetOwner.

	// Revision from annotations
	if rev, ok := rs.Annotations["deployment.kubernetes.io/revision"]; ok {
		result["revision"] = rev
	}

	// Selector as map
	if rs.Spec.Selector != nil && rs.Spec.Selector.MatchLabels != nil {
		result["selector"] = rs.Spec.Selector.MatchLabels
	}
	setSelectorExpressions(result, rs.Spec.Selector)

	// Pod template
	result["pod_template"] = formatPodTemplate(rs.Spec.Template)

	// Events
	setEvents(result, events, eventsErr, about(rs.UID))

	// Conditions
	conditions := make([]map[string]interface{}, 0, len(rs.Status.Conditions))
	for _, c := range rs.Status.Conditions {
		conditions = append(conditions, map[string]interface{}{
			"type":                 string(c.Type),
			"status":               string(c.Status),
			"reason":               c.Reason,
			"message":              c.Message,
			"last_transition_time": toISO(&c.LastTransitionTime),
		})
	}
	result["conditions"] = conditions

	// Owned pods (Pods whose ownerReferences include this ReplicaSet)
	if ownedErr == nil {
		result["owned_pods"] = ownedPods
	}

	return result, nil
}

// DeleteReplicaSet deletes a replicaset.
func (s *Service) DeleteReplicaSet(ctx context.Context, namespace, name string) error {
	return s.clientsetCtx(ctx).AppsV1().ReplicaSets(namespace).Delete(ctx, name, metav1.DeleteOptions{})
}
