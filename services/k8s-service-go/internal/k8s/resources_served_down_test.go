package k8s

import (
	"context"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A group that is registered and does not answer is not "not installed".
func TestAGroupThatDoesNotAnswerIsServed(t *testing.T) {
	id := cluster.ID("default")
	s := &Service{
		apiResourcesCache:  map[cluster.ID][]metav1.APIResourceList{id: {{GroupVersion: "v1"}}},
		apiResourcesAt:     map[cluster.ID]time.Time{id: time.Now()},
		apiResourcesRead:   map[cluster.ID]time.Time{id: time.Now()},
		apiResourcesFailed: map[cluster.ID][]string{id: {"wgpolicyk8s.io"}},
	}
	if !s.PolicyReportsInstalled(context.Background()) {
		t.Error("a PolicyReport API that does not answer reads as not installed")
	}
	if s.ResourceServed(context.Background(), "resource.k8s.io", "deviceclasses") {
		t.Error("a group no read names reads as served")
	}
}
