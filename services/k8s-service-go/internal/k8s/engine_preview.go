package k8s

import (
	"context"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// PreviewWarningEvents is the newest Warning events the caller of ctx reads, at most max, and how many there are, by
// the read of GET /events.
func (s *Service) PreviewWarningEvents(ctx context.Context, max int) ([]corev1.Event, int, error) {
	events, counts, err := s.newestEventsSince(ctx, "", metav1.ListOptions{FieldSelector: "type=" + corev1.EventTypeWarning}, time.Time{}, max, "")
	if err != nil {
		return nil, 0, err
	}
	return events, counts.Total, nil
}
