package anomaly

import (
	"strings"
	"testing"
	"time"
)

// The owner of a pod is read from the series that says it controls the pod, so a second owner of the same pod cannot
// make two series for one pod on the right of the join.
func TestPeakQueriesReadOnlyTheControllingOwner(t *testing.T) {
	for _, q := range QueriesPeaks("shop", nil, time.Hour) {
		for _, metric := range []string{"kube_pod_owner{", "kube_replicaset_owner{"} {
			for rest := q.Expr; ; {
				i := strings.Index(rest, metric)
				if i < 0 {
					break
				}
				rest = rest[i:]
				end := strings.Index(rest, "}")
				if !strings.Contains(rest[:end], `owner_is_controller="true"`) {
					t.Fatalf("%s selector without owner_is_controller: %s", metric, rest[:end])
				}
				rest = rest[end:]
			}
		}
	}
}
