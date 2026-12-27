package handler

import (
	"context"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// features.logSearch.clustersUnread is there only when the registry was not read for the clusters list.
func TestLogSearchFeatureSaysTheClusterListWasNotRead(t *testing.T) {
	f := newLogSearchFixture(t, lokiAnswers("x"))
	f.h.logSearch.OwnStoreClusters = func(context.Context) []string { return nil }
	if v, ok := f.h.logSearchFeature(context.Background())["clustersUnread"]; ok {
		t.Fatalf("a read list carries clustersUnread %v", v)
	}
	f.h.logSearch.OwnStoreClusters = func(ctx context.Context) []string {
		k8s.MarkListFailed(ctx)
		return nil
	}
	if got := f.h.logSearchFeature(context.Background())["clustersUnread"]; got != true {
		t.Fatalf("clustersUnread %v, want true", got)
	}
}
