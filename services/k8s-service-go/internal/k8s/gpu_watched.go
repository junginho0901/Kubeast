package k8s

import (
	"cmp"
	"context"
	"slices"

	authorizationv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/pkg/accesstrail"
)

// gpuCounts are the GPUs a pod asks for of each company, in the order of gpuVendors.
type gpuCounts [3]int32

// gpuCountsOf is getPodGPURequests for a watched pod's row; a pod that names no GPU is not summed.
func gpuCountsOf(p *corev1.Pod) gpuCounts {
	var out gpuCounts
	if !namesGPU(p) {
		return out
	}
	byVendor := getPodGPURequests(p)
	for i, vendor := range gpuVendors {
		out[i] = int32(min(byVendor[vendor], 1<<30))
	}
	return out
}

func namesGPU(p *corev1.Pod) bool {
	named := func(list corev1.ResourceList) bool {
		for name := range list {
			if isGPUResource(name) {
				return true
			}
		}
		return false
	}
	for _, list := range [][]corev1.Container{p.Spec.InitContainers, p.Spec.Containers} {
		for i := range list {
			if named(list[i].Resources.Requests) {
				return true
			}
		}
	}
	return named(p.Spec.Overhead) || p.Spec.Resources != nil && named(p.Spec.Resources.Requests)
}

func (c gpuCounts) byVendor() map[string]int {
	out := map[string]int{}
	for i, n := range c {
		if n > 0 {
			out[gpuVendors[i]] = int(n)
		}
	}
	return out
}

// watchedGPUPods is the rows of the pods that ask for a GPU, in the order the cluster lists pods, for a caller the
// cluster says now may list every namespace's pods. ok is false where the pods are to be listed as the caller: a grant of
// namespaces, no rows that a watch is keeping up now (it starts none, nor keeps one from stopping when idle), or no
// answer to the question.
func (s *Service) watchedGPUPods(ctx context.Context) (rows []*podRow, ok bool, err error) {
	if len(scopeFromCtx(ctx)) > 0 {
		return nil, false, nil
	}
	b := s.bundleForCtx(ctx)
	if b == nil || b.authz == nil {
		return nil, false, nil
	}
	ci := b.syncedInformers()
	if ci == nil || !ci.podWatch.current() {
		return nil, false, nil
	}
	allowed, err := s.mayListPodsNow(ctx, b, "")
	if err != nil {
		return nil, false, nil
	}
	if !allowed {
		return nil, false, errPodsForbidden
	}
	release, err := takePodRowSlot(ctx)
	if err != nil {
		return nil, false, err
	}
	defer release()
	accesstrail.Cached(ctx, "pod rows (watched as "+overviewCacheUser+")")
	for _, o := range ci.pods.List() {
		if r, is := o.(*podRow); is && r.common().gpus != (gpuCounts{}) {
			rows = append(rows, r)
		}
	}
	// by namespace/name as one string: "ml-b/x" is before "ml/x", as the cluster's keys are
	slices.SortFunc(rows, func(a, b *podRow) int { return cmp.Compare(a.namespace+"/"+a.name, b.namespace+"/"+b.name) })
	return rows, true, nil
}

// mayListPodsNow asks the cluster, as the caller, whether it may list the pods of namespace ("" = every one): never a
// kept answer, nor another request's.
func (s *Service) mayListPodsNow(ctx context.Context, b *clientBundle, namespace string) (bool, error) {
	_, attrs := listCheck("", "pods", namespace)
	accessReviews.asPerson.Inc()
	review, err := b.authz.SelfSubjectAccessReviews().Create(ctx, &authorizationv1.SelfSubjectAccessReview{
		Spec: authorizationv1.SelfSubjectAccessReviewSpec{ResourceAttributes: &attrs},
	}, metav1.CreateOptions{})
	noteNoAnswer(ctx, b.id, err)
	if err != nil {
		return false, err
	}
	return review.Status.Allowed, nil
}
