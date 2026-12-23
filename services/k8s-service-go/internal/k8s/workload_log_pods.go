package k8s

import (
	"context"
	"slices"
	"strings"

	corev1 "k8s.io/api/core/v1"
)

// WorkloadLogPod is one pod a workload's merged log may follow.
type WorkloadLogPod struct {
	Name    string
	Ready   bool
	Created int64 // unix seconds
	RV      string
	// how often its containers restarted, as the Pods list counts them
	Restarts int32
	// a container of it is not up and the pod is not over: one whose log ended may write again. Read from the phase, not
	// from the status: between a crash and its backoff the status says Error or Completed
	Waiting bool
	// Failed or Succeeded: none of its containers runs again
	Over bool
	// it is being deleted: a pod that replaces it may follow
	Deleting bool
}

// WorkloadLogPods are the pods of a workload in namespace that the caller may list, the ones to follow first at the
// front: those not Ready, then the newest. A pod belongs when its direct owner is the workload, or when the workload
// the pod set names is (a Deployment's ReplicaSet pods, a CronJob's Job pods). The rows are read as the caller, so a
// refusal or a namespace outside the caller's grant is the error, never an empty list.
func (s *Service) WorkloadLogPods(ctx context.Context, namespace, kind, name string) ([]WorkloadLogPod, error) {
	set, err := s.callerPodRows(ctx, namespace, "", false)
	if err != nil {
		return nil, err
	}
	defer set.done()
	return workloadLogPodsOf(set.rows, namespace, kind, name), nil
}

func workloadLogPodsOf(rows []*podRow, namespace, kind, name string) []WorkloadLogPod {
	var out []WorkloadLogPod
	for _, r := range rows {
		if r.namespace != namespace {
			continue
		}
		sh := r.common()
		owned := r.ownerKind == kind && r.ownerName == name
		named := sh.workloadKind == kind && sh.workloadName == name
		if !owned && !named {
			continue
		}
		ready := r.phase == "Running" && r.containers > 0 && r.ready == r.containers && r.deleted == 0
		over := r.phase == string(corev1.PodSucceeded) || r.phase == string(corev1.PodFailed)
		out = append(out, WorkloadLogPod{Name: r.name, Ready: ready, Created: r.created, RV: r.rv, Restarts: r.restarts,
			Waiting: !over && r.deleted == 0 && r.ready < r.containers, Over: over, Deleting: r.deleted != 0})
	}
	slices.SortFunc(out, func(a, b WorkloadLogPod) int {
		if a.Ready != b.Ready {
			if !a.Ready {
				return -1
			}
			return 1
		}
		if a.Created != b.Created {
			if a.Created > b.Created {
				return -1
			}
			return 1
		}
		return strings.Compare(a.Name, b.Name)
	})
	return out
}
