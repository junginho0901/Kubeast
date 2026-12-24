package k8s

import (
	"context"

	batchv1 "k8s.io/api/batch/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// jobReplacedMessage is what a delete that names the creation time of the Job it was shown answers when the Job of that
// name is another one now: a 409, and nothing is deleted.
const jobReplacedMessage = "This Job was replaced after you chose it"

// jobChosen is nil when job is the one created at created (unix seconds), else the 409 that says it was replaced.
func jobChosen(job *batchv1.Job, created int64) error {
	if job.CreationTimestamp.Unix() == created {
		return nil
	}
	return conflict(jobReplacedMessage)
}

// DeleteJobChecked deletes a Job. With created (unix seconds; 0 = none) it reads the Job as the caller first, refuses with
// a 409 one made at another time (a Helm hook or Argo CD makes the same name again), and deletes on that Job's UID, so it
// cannot take a Job made between the read and the delete.
func (s *Service) DeleteJobChecked(ctx context.Context, namespace, name string, created int64) error {
	jobs := s.clientsetCtx(ctx).BatchV1().Jobs(namespace)
	propagation := metav1.DeletePropagationBackground
	opts := metav1.DeleteOptions{PropagationPolicy: &propagation}
	if created > 0 {
		job, err := jobs.Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return err
		}
		if err := jobChosen(job, created); err != nil {
			return err
		}
		uid := job.UID
		opts.Preconditions = &metav1.Preconditions{UID: &uid}
	}
	return jobs.Delete(ctx, name, opts)
}
