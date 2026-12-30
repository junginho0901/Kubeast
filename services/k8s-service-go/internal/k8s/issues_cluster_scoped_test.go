package k8s

import (
	"context"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

func TestIssuesOfAClusterScopedKindAreOneRowWithAndWithoutANamespace(t *testing.T) {
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	event := func(namespace, reason string, ago time.Duration) map[string]interface{} {
		return map[string]interface{}{"type": "Warning", "reason": reason, "last_timestamp": now.Add(-ago).Format(time.RFC3339),
			"involved_object": map[string]interface{}{"kind": "NodeClaim", "api_version": "karpenter.sh/v1", "namespace": namespace, "name": "c1"}}
	}
	events := []map[string]interface{}{event("", "New", time.Minute), event("default", "Old", 2*time.Minute)}
	ctx := context.Background()
	s := &Service{}

	// no discovery held: as before
	if got := mergeEvents(nil, s.oneFormOfClusterScoped(ctx, events), now, time.Hour); len(got) != 2 {
		t.Fatalf("without discovery: %+v", got)
	}
	s.apiResourcesCache = map[cluster.ID][]metav1.APIResourceList{ctxClusterID(ctx): {{GroupVersion: "karpenter.sh/v1",
		APIResources: []metav1.APIResource{{Name: "nodeclaims", Kind: "NodeClaim"}}}}}
	got := mergeEvents(nil, s.oneFormOfClusterScoped(ctx, events), now, time.Hour)
	if len(got) != 1 || got[0].Namespace != "" || got[0].Reason != "New" {
		t.Fatalf("one row, the newest: %+v", got)
	}
	if ns := mapStr(mapMap(events[1], "involved_object"), "namespace"); ns != "default" {
		t.Fatalf("the rows given are not changed: %q", ns)
	}
	// one form only stays as it was, so an answer narrowed to its namespace keeps the row
	got = mergeEvents(nil, s.oneFormOfClusterScoped(ctx, events[1:]), now, time.Hour)
	if len(got) != 1 || got[0].Namespace != "default" {
		t.Fatalf("with a namespace only: %+v", got)
	}
}
