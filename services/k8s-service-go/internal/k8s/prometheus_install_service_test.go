package k8s

import (
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A cluster that registers a cluster value or a tenant and is read through the install's Service is marked as one that
// registers the Service itself: the value is not applied there either.
func TestTheInstallsServiceWithAClusterValueIsMarked(t *testing.T) {
	t.Setenv("PROMETHEUS_URL", "")
	t.Setenv("PROMETHEUS_SERVICE", "monitoring/prometheus:9090")
	for name, c := range map[string]struct {
		info   cluster.Info
		marked bool
	}{
		"no value":      {cluster.Info{ID: "a"}, false},
		"cluster value": {cluster.Info{ID: "a", PrometheusClusterLabel: "alpha"}, true},
		"tenant":        {cluster.Info{ID: "a", PrometheusTenant: "t"}, true},
	} {
		_, svc := promSourceFromInfo(c.info)
		if svc == nil || svc.valueNotApplied != c.marked {
			t.Errorf("%s: %+v, want marked %v", name, svc, c.marked)
		}
	}
}
