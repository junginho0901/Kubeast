package handler

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/helm"
)

type failedAction struct{ error }

func (failedAction) Is(target error) bool { return target == helm.ErrActionFailed }

// The screen reads these codes, and only a missing release is a 404.
func TestHelmWriteAnswers(t *testing.T) {
	gone := errors.New(`pre-upgrade hooks failed: namespaces "batch" not found`)
	for name, c := range map[string]struct {
		err    error
		status int
		body   string
	}{
		"hook timeout":        {fmt.Errorf("x: %w", helm.ErrHookTimeout), http.StatusGatewayTimeout, `"code":"hook_timeout"`},
		"deleted with errors": {fmt.Errorf("%w: %w", helm.ErrDeletedWithErrors, helm.ErrHookTimeout), http.StatusInternalServerError, `"code":"deleted_with_errors"`},
		"removes resources": {fmt.Errorf("post render: %w", &helm.RemovalsError{Removes: []helm.RemovedResource{{Kind: "Service", Name: "added"}}}),
			http.StatusConflict, `"code":"removes_resources"`},
		"something the action needed": {failedAction{gone}, http.StatusInternalServerError, `namespaces \"batch\" not found`},
		"no release":                  {helm.ErrNotFound, http.StatusNotFound, "release not found"},
	} {
		w := httptest.NewRecorder()
		(&Handler{}).handleHelmError(w, c.err)
		if w.Code != c.status || !strings.Contains(w.Body.String(), c.body) {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
	}
}
