package handler

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// A node's events left unread for the cluster's turns answer 503 with their own reason.
func TestEventsNotReadInTimeAreUnavailable(t *testing.T) {
	w := httptest.NewRecorder()
	(&Handler{}).handleError(w, fmt.Errorf("get events for node n1: %w", k8s.ErrEventsNotRead))
	if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), "open this again in a moment") {
		t.Errorf("%d %s", w.Code, w.Body.String())
	}
}
