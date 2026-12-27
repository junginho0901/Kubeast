package handler

import (
	"net/http"
	"strings"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// What a refused rule write passes on of a body that is no Kubernetes Status reads as a store's answer does.
func TestARefusedRuleWriteReadsATextBodyAsAnAnswer(t *testing.T) {
	err := apierrors.NewGenericServerResponse(http.StatusBadGateway, "create", schema.GroupResource{}, "", "x\n10.1.2.3 gone", 0, true)
	if _, detail := clusterRefusal(err, true, "rule"); strings.Contains(detail, "10.1.2.3") {
		t.Errorf("%q", detail)
	}
}
