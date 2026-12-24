package k8s

import (
	"context"
	"fmt"
	"io"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// podLogOptions is what one log read asks the kubelet for: the container (the pod's only one when empty), the last
// tailLines lines (all when 0) and, with previous, the container that ran before its last restart.
func podLogOptions(container string, tailLines int64, previous bool) *corev1.PodLogOptions {
	opts := &corev1.PodLogOptions{Previous: previous}
	if container != "" {
		opts.Container = container
	}
	if tailLines > 0 {
		opts.TailLines = &tailLines
	}
	return opts
}

// PodLogRead is how far back a one-time log read goes and what it puts before each line: only the lines of the last
// SinceSeconds (0 = all of them), and with Timestamps the kubelet's time before each line.
type PodLogRead struct {
	SinceSeconds int64
	Timestamps   bool
}

// GetPodLogs returns logs for a pod container; with previous, those of the container before its last restart.
func (s *Service) GetPodLogs(ctx context.Context, namespace, name, container string, tailLines int64, previous bool) (string, error) {
	return s.GetPodLogsRead(ctx, namespace, name, container, tailLines, previous, PodLogRead{})
}

// GetPodLogsRead is GetPodLogs with a period and the lines' times.
func (s *Service) GetPodLogsRead(ctx context.Context, namespace, name, container string, tailLines int64, previous bool, read PodLogRead) (string, error) {
	opts := podLogOptions(container, tailLines, previous)
	if read.SinceSeconds > 0 {
		since := read.SinceSeconds
		opts.SinceSeconds = &since
	}
	opts.Timestamps = read.Timestamps

	req := s.clientsetCtx(ctx).CoreV1().Pods(namespace).GetLogs(name, opts)
	stream, err := req.Stream(ctx)
	if err != nil {
		return "", fmt.Errorf("get pod logs %s/%s: %w", namespace, name, err)
	}
	defer stream.Close()

	data, err := io.ReadAll(stream)
	if err != nil {
		return "", fmt.Errorf("read pod logs: %w", err)
	}
	return string(data), nil
}

// StreamPodLogs returns a streaming io.ReadCloser for follow-mode pod logs.
// A non-zero since reads every line from that second on (the kubelet takes whole seconds).
func (s *Service) StreamPodLogs(ctx context.Context, namespace, name, container string, tailLines int64, since time.Time) (io.ReadCloser, error) {
	opts := &corev1.PodLogOptions{
		Follow:     true,
		Timestamps: true,
	}
	if container != "" {
		opts.Container = container
	}
	if tailLines > 0 {
		opts.TailLines = &tailLines
	}
	if !since.IsZero() {
		t := metav1.NewTime(since)
		opts.SinceTime = &t
	}

	req := s.clientsetCtx(ctx).CoreV1().Pods(namespace).GetLogs(name, opts)
	stream, err := req.Stream(ctx)
	if err != nil {
		return nil, fmt.Errorf("stream pod logs %s/%s: %w", namespace, name, err)
	}
	return stream, nil
}
