package handler

import (
	"context"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// mergedPod is what a merged log keeps of a pod it listed, by podID: the same name made again is another pod. It is read
// by one reader at a time.
type mergedPod struct {
	name      string
	following bool
	starting  bool      // its container had not started when its reader gave up: nothing of it was read
	run       int32     // the restart count of the followed container's run that was read last, -1 when it could not be told
	restarts  int32     // the pod's restarts when its reader began, for a person who may list pods and not read one
	until     time.Time // how long a pod that ended is looked for again
	gone      bool      // it ended and has been missing from the list once
	ends      int       // how often a reader of it ended: what a look found before an end is not true after it
	judged    podVerdict
	seen      *mergedSeen
}

// podVerdict is what one look says of a pod that ended.
type podVerdict struct {
	rv      string // the state of the pod that was judged, "" for none: one that did not change is not read again
	ready   bool   // the followed container runs, or ran, again: read it
	waits   bool   // it may run again, or could not be judged: look again
	leaving bool   // the pod is being deleted: the one that replaces it is waited for
	run     int32  // the restart count of the run there is, -1 when it was not told
}

// runOf is the restart count of the container in the pod, -1 when the pod says nothing of it.
func runOf(pod *corev1.Pod, container string) int32 {
	if cs := containerStatus(pod, container); cs != nil {
		return cs.RestartCount
	}
	return -1
}

// hasNextRun is whether the followed container has a log that was not read: of a container that had not started, any run
// (one that crashed already too); of one that ended, a run after it. Readiness says nothing here: a program that runs
// and fails its readiness probe is the one whose log is wanted.
func hasNextRun(pod *corev1.Pod, container string, starting bool, run int32) bool {
	cs := containerStatus(pod, container)
	if cs == nil {
		return false
	}
	if starting {
		return cs.State.Running != nil || cs.State.Terminated != nil || cs.LastTerminationState.Terminated != nil
	}
	return run >= 0 && cs.RestartCount > run
}

// mayRunAgain is whether the container that ended, or has not started, may start in this pod: not in a pod that is over or
// being deleted, nor one its restart policy leaves ended.
func mayRunAgain(pod *corev1.Pod, container string) bool {
	if pod.DeletionTimestamp != nil || pod.Status.Phase == corev1.PodSucceeded || pod.Status.Phase == corev1.PodFailed {
		return false
	}
	cs := containerStatus(pod, container)
	if cs == nil || cs.State.Running != nil {
		return cs == nil
	}
	over := cs.State.Terminated
	if over == nil {
		return true // it waits: to start, or to start again
	}
	policy := pod.Spec.RestartPolicy
	for i := range pod.Spec.InitContainers {
		if pod.Spec.InitContainers[i].Name == container && policy != corev1.RestartPolicyNever {
			policy = corev1.RestartPolicyOnFailure // an init container runs until it succeeds
		}
	}
	for _, c := range append(append([]corev1.Container{}, pod.Spec.InitContainers...), pod.Spec.Containers...) {
		if c.Name == container && len(c.RestartPolicyRules) > 0 {
			return true
		}
		if c.Name == container && c.RestartPolicy != nil {
			policy = corev1.RestartPolicy(*c.RestartPolicy)
		}
	}
	return policy != corev1.RestartPolicyNever && (policy != corev1.RestartPolicyOnFailure || over.ExitCode != 0)
}

// podReplaced is whether the pod of this name is not the one made at born any more. A log is opened by the pod's name: one
// opened again may be another pod's.
func (h *Handler) podReplaced(ctx context.Context, namespace, pod string, born int64) bool {
	cs, err := h.svc.ClientsetFor(ctx)
	if err != nil || born == 0 {
		return false
	}
	readCtx, stop := context.WithTimeout(ctx, podLogEndReadTimeout)
	defer stop()
	now, err := cs.CoreV1().Pods(namespace).Get(readCtx, pod, metav1.GetOptions{})
	return apierrors.IsNotFound(err) || (err == nil && now.CreationTimestamp.Unix() != born)
}

// mergedLook is one look at the workload's pods: the list, and by podID what it says of those that ended.
type mergedLook struct {
	pods     []k8s.WorkloadLogPod
	err      error
	verdicts map[string]podVerdict
}

// lookAgain lists the workload's pods and judges, as the person, those of ended that changed since they were last judged,
// read side by side and within podLogEndReadTimeout in all. A pod that did not change costs nothing. ended is a copy, so
// the stream goes on writing the other pods' lines meanwhile.
func (h *Handler) lookAgain(ctx context.Context, namespace, kind, name, container string, ended map[string]mergedPod) mergedLook {
	look := mergedLook{verdicts: map[string]podVerdict{}}
	if look.pods, look.err = h.svc.WorkloadLogPods(ctx, namespace, kind, name); look.err != nil {
		return look
	}
	var mu sync.Mutex
	var reads sync.WaitGroup
	readCtx, stop := context.WithTimeout(ctx, podLogEndReadTimeout)
	defer stop()
	cs, csErr := h.svc.ClientsetFor(ctx)
	for _, row := range look.pods {
		key := podID(row)
		p, ok := ended[key]
		if !ok || !time.Now().Before(p.until) {
			continue
		}
		unread := podVerdict{waits: true, leaving: row.Deleting, run: -1}
		switch {
		case row.RV != "" && row.RV == p.judged.rv:
			look.verdicts[key] = p.judged
			continue
		case csErr != nil:
			look.verdicts[key] = unread
			continue
		}
		reads.Add(1)
		go func() {
			defer reads.Done()
			pod, err := cs.CoreV1().Pods(namespace).Get(readCtx, row.Name, metav1.GetOptions{})
			v := podVerdict{rv: row.RV}
			switch {
			case apierrors.IsForbidden(err) || apierrors.IsUnauthorized(err):
				// the list is all this person may read: its counts are the whole pod's
				v.run, v.waits, v.leaving = -1, row.Waiting, row.Deleting
				v.ready = (!p.starting && row.Restarts > p.restarts) || (p.starting && !row.Waiting && !row.Over)
			case err != nil || pod.CreationTimestamp.Unix() != row.Created:
				v = unread // or the list is behind the pod
			default:
				v.run, v.waits, v.leaving = runOf(pod, container), mayRunAgain(pod, container), pod.DeletionTimestamp != nil
				v.ready = hasNextRun(pod, container, p.starting, p.run)
			}
			mu.Lock()
			defer mu.Unlock()
			look.verdicts[key] = v
		}()
	}
	reads.Wait()
	return look
}
