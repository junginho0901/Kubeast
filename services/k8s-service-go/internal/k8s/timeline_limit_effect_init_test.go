package k8s

import (
	"strings"
	"testing"
	"time"
)

// kube-state-metrics names an init container's series kube_pod_init_container_* (a sidecar's too), so a change of an init
// container's resources is read from both names: asked for by the regular one alone, its OOM kills were a zero.
func TestLimitEffect_AnInitContainersSeriesAreReadToo(t *testing.T) {
	q := limitQueries("shop", "web-2", []string{"app", "migrate"}, time.Hour)
	for _, c := range []struct {
		query, metric string
		times         int
	}{
		{q[1], "resource_limits", 1},
		{q[2], "status_restarts_total", 2}, // the sum and the zero it falls back on
		{q[2], "status_last_terminated_reason", 1},
	} {
		for _, prefix := range []string{"kube_pod_container_", "kube_pod_init_container_"} {
			if got := strings.Count(c.query, prefix+c.metric+"{"); got != c.times {
				t.Errorf("%s%s is asked %d times, want %d: %s", prefix, c.metric, got, c.times, c.query)
			}
		}
	}
}
