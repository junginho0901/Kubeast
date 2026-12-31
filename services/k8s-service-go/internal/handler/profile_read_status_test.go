package handler

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
)

// Data that cannot make a flame chart is no fault of the gateway.
func TestProfileReadStatusOfDataNoFlameChartCanBeMadeOf(t *testing.T) {
	if got := profileReadStatus(fmt.Errorf("read: %w", profiles.ErrFlameMoment)); got != http.StatusUnprocessableEntity {
		t.Errorf("status %d, want 422", got)
	}
}
