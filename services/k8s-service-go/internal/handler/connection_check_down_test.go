package handler

import (
	"context"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/connectioncheck"
)

// A Prometheus kept although it does not answer is not "answers".
func TestConnectionCheck_APrometheusThatDoesNotAnswerIsNotOk(t *testing.T) {
	row := promDownRow(map[string]interface{}{"available": true, "unanswered": true, "endpoint": "monitoring/prometheus:9090"})
	if row.State != connectioncheck.Missing || row.Fix == nil || !row.Unanswered {
		t.Fatalf("row = %+v", row)
	}
}

// The check's Prometheus rows use that row.
func TestConnectionCheck_TheRowsUseThePrometheusThatDoesNotAnswer(t *testing.T) {
	h, _ := connectionCheckHandler(t, &fakeAPI{stores: true})
	c := &connCheck{h: h, ctx: context.Background()}
	rows := c.prometheusRowsOf(map[string]interface{}{"available": true, "unanswered": true, "endpoint": "monitoring/prometheus:9090"})
	if len(rows) != 1 || rows[0].State != connectioncheck.Missing || c.promOK {
		t.Fatalf("rows = %+v", rows)
	}
}
