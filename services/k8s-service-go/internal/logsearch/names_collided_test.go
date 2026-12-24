package logsearch

import (
	"context"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// The warning for names that are not used is one per cluster and names, not one per rebuilt bundle: the names a bundle
// gives hold a pointer (PodInMetadata), whose address is new each time and is not part of what is warned about.
func TestNames_ACollisionIsWarnedOnceWhateverTheBundleRebuilds(t *testing.T) {
	cur := func() *cluster.LogNames {
		v := true
		return &cluster.LogNames{Kind: "loki", Namespace: "k8s_pod_name", PodInMetadata: &v}
	}
	s := namesSearcher(t, "http://loki.invalid", nil, func(string) *cluster.LogNames { return cur() })
	for i := 0; i < 3; i++ {
		_ = s.namesFor(context.Background(), "self", "loki")
	}
	n := 0
	s.collided.Range(func(_, _ interface{}) bool { n++; return true })
	if n != 1 {
		t.Fatalf("%d warnings kept for one set of names", n)
	}
}
