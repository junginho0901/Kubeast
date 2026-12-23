package handler

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// A Helm screen says a refusal without Helm's "cluster unreachable" in front of it.
func TestAHelmRefusalIsNotSaidToBeUnreachable(t *testing.T) {
	refused := apierrors.NewForbidden(schema.GroupResource{Resource: "groups"}, "sre", errors.New("no"))
	w := httptest.NewRecorder()
	(&Handler{}).handleHelmError(w, fmt.Errorf("Kubernetes cluster unreachable: %w", refused))
	if w.Code != http.StatusForbidden || strings.Contains(w.Body.String(), "unreachable") || !strings.Contains(w.Body.String(), "forbidden") {
		t.Fatalf("got %d %s", w.Code, w.Body.String())
	}
}
