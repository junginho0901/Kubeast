package cluster

import (
	"net/http"
	"strings"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

// A service that uses this package reads a body that was no Kubernetes Status as a store's answer.
func TestABodyThatIsNoStatusReadsAsAnAnswer(t *testing.T) {
	err := apierrors.NewGenericServerResponse(http.StatusBadGateway, "get", schema.GroupResource{}, "", "<html>\n10.1.2.3:6443 gone</html>", 0, true)
	if got := response.Public(err); strings.Contains(got, "10.1.2.3") {
		t.Errorf("%q", got)
	}
}
