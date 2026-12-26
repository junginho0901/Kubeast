package k8s

import (
	"context"
	"errors"
	"testing"

	corev1 "k8s.io/api/core/v1"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A store that does not answer leaves the optimization table with metrics-server's numbers, saying so.
func TestOptimizationWithAStoreThatDoesNotAnswer(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	api := &listAPI{pods: []corev1.Pod{allocPod("ns", "p", "n1", corev1.PodRunning, allocBox("app", resourceList("cpu", "100m"), nil))}}
	s := api.serve(t)
	bundle := s.defaultBundle.Load()
	bundle.promExt, bundle.promSvc = promSourceFromInfo(cluster.Info{ID: bundle.id, PrometheusURL: "http://127.0.0.1:1"})
	bundle.prom, s.promQ = &promCache{}, newPromQueryCache(0)
	res, err := s.CollectOptimization(context.Background(), "ns", 24)
	if err != nil {
		t.Fatal(errors.Unwrap(err), err)
	}
	if !res.StoreFailed || res.Source == sourcePrometheus || len(res.Rows) != 1 {
		t.Errorf("failed %v source %q rows %d", res.StoreFailed, res.Source, len(res.Rows))
	}
}
