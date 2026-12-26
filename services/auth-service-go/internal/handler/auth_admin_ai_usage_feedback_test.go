package handler

import (
	"errors"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
)

// Marks that could not be read are said to be unread; no marks and a read that failed are not the same answer.
func TestAddAIFeedback(t *testing.T) {
	answer := map[string]interface{}{}
	addAIFeedback(answer, nil, errors.New("dial tcp 10.0.0.1:5432"))
	if answer["feedback_failed"] != true || answer["feedback"] != nil || len(answer) != 1 {
		t.Fatalf("a failed read: %v", answer)
	}

	answer = map[string]interface{}{}
	addAIFeedback(answer, nil, nil)
	if len(answer) != 0 {
		t.Fatalf("no marks: %v", answer)
	}

	answer = map[string]interface{}{}
	addAIFeedback(answer, []repository.AIFeedbackRow{{Model: "m", Up: 1}}, nil)
	if answer["feedback"] == nil || answer["feedback_failed"] != nil {
		t.Fatalf("marks: %v", answer)
	}
}
