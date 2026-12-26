package handler

import (
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/connectioncheck"
)

// A Prometheus kept although it does not answer is not "answers".
func TestConnectionCheck_APrometheusThatDoesNotAnswerIsNotOk(t *testing.T) {
	row := promDownRow(map[string]interface{}{"available": true, "unanswered": true, "endpoint": "monitoring/prometheus:9090"})
	if row.State != connectioncheck.Missing || row.Fix == nil {
		t.Fatalf("row = %+v", row)
	}
}
