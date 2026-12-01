package k8s

import (
	"context"
	"encoding/json"
	"fmt"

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
	opts := metav1.DeleteOptions{}
	if force {
		grace := int64(0)
		opts.GracePeriodSeconds = &grace
	}
	return s.clientsetCtx(ctx).CoreV1().Pods(namespace).Delete(ctx, name, opts)
}
