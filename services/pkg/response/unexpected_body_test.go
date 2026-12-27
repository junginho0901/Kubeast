package response

import (
	"net/http"
	"strings"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// A body that is no Kubernetes Status reads as a store's answer does.
func TestPublicReadsAnUnexpectedBodyAsAnAnswer(t *testing.T) {
	err := apierrors.NewGenericServerResponse(http.StatusBadGateway, "get", schema.GroupResource{}, "", "<html>upstream 10.1.2.3:6443 gone</html>", 0, true)
	got := Public(err)
	if strings.Contains(got, "10.1.2.3") {
		t.Errorf("%q", got)
	}
	// the API server's own words stay
	own := apierrors.NewForbidden(schema.GroupResource{Resource: "pods"}, "x", nil)
	if Public(own) != own.Error() {
		t.Errorf("%q", Public(own))
	}
	invalid := apierrors.NewBadRequest("cidr 10.0.0.0/8 and 10.1.2.3 are wrong")
	if Public(invalid) != invalid.Error() {
		t.Errorf("%q", Public(invalid))
	}
}
