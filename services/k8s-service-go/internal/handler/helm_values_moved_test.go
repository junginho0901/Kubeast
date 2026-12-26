package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/helm"
)

// The handler passes the previewed revision on, with and without reveal, and answers a moved release with 409 and its code.
func TestHelmUpgradeOfAMovedReleaseIsA409(t *testing.T) {
	for name, perms := range map[string][]string{
		"reveal": append(helmEditorPerms(), "resource.secret.reveal"),
		"masked": helmEditorPerms(),
	} {
		t.Run(name, func(t *testing.T) {
			r := newHelmValuesRig(t, helmValuesChart(), perms...)
			save := func(from int) *httptest.ResponseRecorder {
				body, err := json.Marshal(helm.UpgradeValuesRequest{Values: "replicaCount: 5\n", FromRevision: from})
				if err != nil {
					t.Fatal(err)
				}
				w := httptest.NewRecorder()
				r.h.UpgradeHelmValues(w, r.request(http.MethodPut, "/api/v1/helm/releases/team-a/app/values", body, map[string]string{"namespace": "team-a", "name": "app"}))
				return w
			}
			w := save(7)
			if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), `"code":"release_moved"`) {
				t.Fatalf("status %d: %s", w.Code, w.Body)
			}
			if _, ok := r.stored(2); ok {
				t.Fatal("a refused save made a revision")
			}
			if w := save(1); w.Code != http.StatusOK {
				t.Fatalf("a save of the latest: %d %s", w.Code, w.Body)
			}
		})
	}
}
