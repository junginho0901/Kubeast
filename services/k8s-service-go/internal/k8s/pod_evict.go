package k8s

import (
	"context"

	policyv1 "k8s.io/api/policy/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// EvictPod removes a pod through the eviction API, which keeps to PodDisruptionBudgets: the API server refuses with 429
// (cause DisruptionBudget) while a budget does not allow it. It asks as the caller, so the caller's own right to create
// pods/eviction decides. created (unix seconds; 0 = none) names the pod the caller was shown: the pod is read as the caller,
// a pod of that name made since is refused (409, nothing evicted), and the eviction goes on that pod's UID, so it cannot
// take one made between the read and the eviction.
func (s *Service) EvictPod(ctx context.Context, namespace, name string, created int64) error {
	eviction := &policyv1.Eviction{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: namespace}}
	if created > 0 {
		pod, err := s.clientsetCtx(ctx).CoreV1().Pods(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return err
		}
		if err := podChosen(pod, created); err != nil {
			return err
		}
		uid := pod.UID
		eviction.DeleteOptions = &metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &uid}}
	}
	return s.clientsetCtx(ctx).PolicyV1().Evictions(namespace).Evict(ctx, eviction)
}
