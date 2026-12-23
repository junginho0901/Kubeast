package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/podrow"
)

// GetPods lists pods in a namespace with optional label selector, a page at a time: only the rows stay, not the
// pods (a namespace of 50 000 pods as one list took k8s-service past 512 Mi).
func (s *Service) GetPods(ctx context.Context, namespace string, labelSelector string) ([]map[string]interface{}, error) {
	rows := make([]map[string]interface{}, 0)
	if err := s.EachPodRow(ctx, namespace, labelSelector, func(row map[string]interface{}) { rows = append(rows, row) }); err != nil {
		return nil, err
	}
	return rows, nil
}

// EachPodRow gives fn GetPods' rows one at a time and keeps none, for a caller that keeps less than the rows: those of
// 50 000 pods take about 300 MiB.
func (s *Service) EachPodRow(ctx context.Context, namespace, labelSelector string, fn func(map[string]interface{})) error {
	opts := metav1.ListOptions{}
	if labelSelector != "" {
		opts.LabelSelector = labelSelector
	}
	if err := s.eachPodRow(ctx, namespace, opts, func(row map[string]interface{}) error { fn(row); return nil }); err != nil {
		return fmt.Errorf("list pods: %w", err)
	}
	return nil
}

// GetPodsJSON is GetPods' rows as response.JSON writes them, each row kept as its JSON: rows held as maps took 8.3 times the answer.
func (s *Service) GetPodsJSON(ctx context.Context, namespace string, labelSelector string) ([]byte, error) {
	opts := metav1.ListOptions{}
	if labelSelector != "" {
		opts.LabelSelector = labelSelector
	}
	out := []byte{'['}
	err := s.eachPodRow(ctx, namespace, opts, func(r map[string]interface{}) error {
		row, err := json.Marshal(r)
		if err != nil {
			return err
		}
		if len(out) > 1 {
			out = append(out, ',')
		}
		out = append(out, row...)
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("list pods: %w", err)
	}
	return append(out, ']', '\n'), nil
}

// GetAllPods lists pods across all namespaces, a page at a time as GetPods.
func (s *Service) GetAllPods(ctx context.Context) ([]map[string]interface{}, error) {
	return s.listAcrossNamespaces(ctx, func(ns string) ([]map[string]interface{}, error) {
		rows := make([]map[string]interface{}, 0)
		if err := s.eachPodRow(ctx, ns, metav1.ListOptions{}, func(row map[string]interface{}) error { rows = append(rows, row); return nil }); err != nil {
			return nil, fmt.Errorf("list all pods: %w", err)
		}
		return rows, nil
	})
}

// eachPodRow gives fn the row (podrow.Info) of every pod of namespace ("" for all) that opts selects, read as eachPod
// reads them, podListChunk at a time with the same big read place after the first page, each page as JSON one pod at a
// time and only what the row reads of it (listJSON, podrow.RowOfJSON); an error of fn stops the read.
func (s *Service) eachPodRow(ctx context.Context, namespace string, opts metav1.ListOptions, fn func(map[string]interface{}) error) error {
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return errNotLoaded
	}
	if opts.Limit == 0 {
		opts.Limit = podListChunk
	}
	rc := cs.CoreV1().RESTClient()
	return eachPage(ctx, opts, func(o metav1.ListOptions) (*metav1.ListMeta, error) {
		meta, err := listJSON(ctx, rc, namespace, "pods", o, func(raw []byte) error {
			row, err := podrow.RowOfJSON(raw)
			if err != nil {
				return err
			}
			return fn(row)
		})
		return &meta, err
	}, func(*metav1.ListMeta) {})
}

// DeletePod deletes a pod with optional force deletion.
func (s *Service) DeletePod(ctx context.Context, namespace, name string, force bool) error {
	return s.DeletePodChecked(ctx, namespace, name, force, 0)
}

// podForceMessage is what a forced delete of a pod that is not being deleted answers.
const podForceMessage = "Force delete is only for a pod that is Terminating: the API server forgets it at once while its containers may still run"

func conflict(message string) error {
	return &apierrors.StatusError{ErrStatus: metav1.Status{
		Status: metav1.StatusFailure, Code: http.StatusConflict, Reason: metav1.StatusReasonConflict, Message: message,
	}}
}

// podDeletable is nil when the delete asked for may go on for pod: a forced one only for a pod that is already being
// deleted (Terminating), and one that names a creation time (created, unix seconds; 0 = none) only for that pod.
func podDeletable(pod *corev1.Pod, force bool, created int64) error {
	if created > 0 {
		if err := podChosen(pod, created); err != nil {
			return err
		}
	}
	if force && pod.DeletionTimestamp == nil {
		return conflict(podForceMessage)
	}
	return nil
}

// podReplacedMessage is what a delete that names the creation time of the pod it was shown answers when the pod of that
// name is another one now: a 409, and nothing is deleted.
const podReplacedMessage = "This pod was replaced after you chose it"

// podChosen is nil when pod is the one created at created (unix seconds), else the 409 that says it was replaced.
func podChosen(pod *corev1.Pod, created int64) error {
	if pod.CreationTimestamp.Unix() == created {
		return nil
	}
	return conflict(podReplacedMessage)
}

// DeletePodChecked reads the pod as the caller when the delete is forced or names a creation time, refuses (409, nothing
// deleted) what podDeletable refuses, and deletes on that pod's UID, so it cannot take a pod made between the read and
// the delete. A plain delete with no creation time is sent as it was, with no read.
func (s *Service) DeletePodChecked(ctx context.Context, namespace, name string, force bool, created int64) error {
	pods := s.clientsetCtx(ctx).CoreV1().Pods(namespace)
	opts := metav1.DeleteOptions{}
	if force || created > 0 {
		pod, err := pods.Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return err
		}
		if err := podDeletable(pod, force, created); err != nil {
			return err
		}
		uid := pod.UID
		opts.Preconditions = &metav1.Preconditions{UID: &uid}
	}
	if force {
		grace := int64(0)
		opts.GracePeriodSeconds = &grace
	}
	return pods.Delete(ctx, name, opts)
}
