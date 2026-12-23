package k8s

import (
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// A bulk delete names the creation time of the pod it was shown: a pod of the same name made since is a 409 and nothing
// is deleted; the pod that was shown passes.
func TestPodChosen_APodMadeSinceIsNotTheOneShown(t *testing.T) {
	shown := time.Date(2026, 12, 20, 3, 0, 0, 0, time.UTC)
	pod := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "db-0", CreationTimestamp: metav1.NewTime(shown)}}
	if err := podChosen(pod, shown.Unix()); err != nil {
		t.Fatalf("the pod that was shown: %v", err)
	}
	err := podChosen(pod, shown.Add(-time.Hour).Unix())
	if !apierrors.IsConflict(err) {
		t.Fatalf("another pod of the same name: want a 409, got %v", err)
	}
	if err.Error() != "This pod was replaced after you chose it" {
		t.Errorf("the 409 says %q", err.Error())
	}
}

// A forced delete is for a pod that is already being deleted; for any other the server says 409 whatever the screen sent.
func TestPodDeletable_ForceIsForATerminatingPodOnly(t *testing.T) {
	at := metav1.NewTime(time.Date(2026, 12, 20, 3, 0, 0, 0, time.UTC))
	running := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "web-1", CreationTimestamp: at}}
	terminating := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "web-1", CreationTimestamp: at, DeletionTimestamp: &at}}

	if err := podDeletable(running, false, 0); err != nil {
		t.Errorf("a plain delete of a running pod: %v", err)
	}
	if err := podDeletable(terminating, false, 0); err != nil {
		t.Errorf("a plain delete of a Terminating pod: %v", err)
	}
	if err := podDeletable(terminating, true, 0); err != nil {
		t.Errorf("a forced delete of a Terminating pod: %v", err)
	}
	err := podDeletable(running, true, 0)
	if !apierrors.IsConflict(err) {
		t.Fatalf("a forced delete of a running pod: want a 409, got %v", err)
	}
	if err.Error() != podForceMessage {
		t.Errorf("the 409 says %q", err.Error())
	}
	// the creation time is held too, forced or not
	if err := podDeletable(terminating, true, at.Unix()-5); !apierrors.IsConflict(err) || err.Error() != podReplacedMessage {
		t.Errorf("another pod of the name: %v", err)
	}
	if err := podDeletable(terminating, true, at.Unix()); err != nil {
		t.Errorf("the pod that was shown, forced: %v", err)
	}
}
