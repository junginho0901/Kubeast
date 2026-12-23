package handler

import (
	"context"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// podLogEndReadTimeout bounds the one read of the pod made when a followed log ends.
const podLogEndReadTimeout = 3 * time.Second

// podEndState is what one read of the pod says of the program that wrote a followed log that ended.
type podEndState int

const (
	podRunning podEndState = iota // it runs (or is being created): only the connection ended
	podOver                       // its container is over: the log is over
	podUnread                     // the person may not read the pod: nothing is said of the program
)

// containerState says from the pod whether the program that wrote a followed log is over. A stream also ends when the
// kubelet or the runtime restarts, or the connection to the API server breaks, with the program running, and the log is
// then not over: it is read again.
//   - the pod is gone, or its container terminated: over;
//   - the container waits to start again after a crash (CrashLoopBackOff): over, because the run that wrote this log is
//     over. A stream opened again would only be refused as "waiting to start" every few seconds and leave a row each time;
//     the next run is read when the log is followed again;
//   - it runs, or is being created: running;
//   - the pod could not be read: unread when the person may not read it, else as running, since a failure (the API server
//     going away cuts the log and this read alike) passes.
func containerState(pod *corev1.Pod, readErr error, container string) podEndState {
	if readErr != nil {
		if apierrors.IsNotFound(readErr) {
			return podOver
		}
		if apierrors.IsForbidden(readErr) || apierrors.IsUnauthorized(readErr) {
			return podUnread
		}
		return podRunning
	}
	if pod == nil {
		return podRunning
	}
	if cs := containerStatus(pod, container); cs != nil && (cs.State.Terminated != nil || (cs.State.Waiting != nil && cs.LastTerminationState.Terminated != nil)) {
		return podOver
	}
	return podRunning
}

// containerStatus is what the pod says of one of its containers, init containers too; nil when it says nothing.
func containerStatus(pod *corev1.Pod, container string) *corev1.ContainerStatus {
	for _, statuses := range [][]corev1.ContainerStatus{pod.Status.InitContainerStatuses, pod.Status.ContainerStatuses} {
		for i := range statuses {
			if statuses[i].Name == container {
				return &statuses[i]
			}
		}
	}
	return nil
}

// podLogState reads the pod once, as the person, and says what became of the program of a followed log that ended, and the
// restart count of the run it read of (runOf), -1 when the pod could not be read. born is when the pod that was read was
// made (unix seconds, 0 = not known): the same name made again is another pod, and the one that was read is gone.
func (h *Handler) podLogState(ctx context.Context, namespace, pod, container string, born int64) (podEndState, int32) {
	cs, err := h.svc.ClientsetFor(ctx)
	if err != nil {
		return podRunning, -1
	}
	readCtx, stop := context.WithTimeout(context.WithoutCancel(ctx), podLogEndReadTimeout)
	defer stop()
	now, readErr := cs.CoreV1().Pods(namespace).Get(readCtx, pod, metav1.GetOptions{})
	if readErr != nil {
		return containerState(nil, readErr, container), -1
	}
	if born != 0 && now.CreationTimestamp.Unix() != born {
		return podOver, -1
	}
	return containerState(now, nil, container), runOf(now, container)
}

// slowRetryMs is the reconnection time a followed log gets when the person may not read its pod: a person who may read logs and
// not pods would otherwise cost a log read every few seconds for as long as the view is open.
const slowRetryMs = 60000
