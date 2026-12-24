package k8s

import (
	"testing"
	"time"

	batchv1 "k8s.io/api/batch/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// A bulk delete names the creation time of the Job it was shown: a Job of the same name made since (a Helm hook, Argo CD)
// is a 409 and nothing is deleted; the Job that was shown passes.
func TestJobChosen_AJobMadeSinceIsNotTheOneShown(t *testing.T) {
	shown := time.Date(2026, 12, 20, 3, 0, 0, 0, time.UTC)
	job := &batchv1.Job{ObjectMeta: metav1.ObjectMeta{Name: "migrate", CreationTimestamp: metav1.NewTime(shown)}}
	if err := jobChosen(job, shown.Unix()); err != nil {
		t.Fatalf("the Job that was shown: %v", err)
	}
	err := jobChosen(job, shown.Add(-time.Hour).Unix())
	if !apierrors.IsConflict(err) {
		t.Fatalf("another Job of the same name: want a 409, got %v", err)
	}
	if err.Error() != "This Job was replaced after you chose it" {
		t.Errorf("the 409 says %q", err.Error())
	}
}
