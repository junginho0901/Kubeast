package k8s

import (
	"net/http"
	"strings"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// A Rollout put into a table of several people is listed by its name, also when read as the caller, who may not get it;
// without such a table it is got.
func TestAppSharedRolloutOwnerIsListed(t *testing.T) {
	const item = `{"apiVersion":"argoproj.io/v1alpha1","kind":"Rollout","metadata":{"namespace":"shop","name":"web"}}`
	a := &appShare{}
	a.answer = func(w http.ResponseWriter, r *http.Request) bool {
		if !strings.Contains(r.URL.Path, "/rollouts") {
			return false
		}
		if strings.HasSuffix(r.URL.Path, "/rollouts/web") {
			writeStatus(w, http.StatusForbidden, "Forbidden", "no get")
			return true
		}
		if r.URL.Query().Get("fieldSelector") != "metadata.name=web" {
			t.Errorf("listed with %q", r.URL.RawQuery)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"apiVersion":"argoproj.io/v1alpha1","kind":"RolloutList","metadata":{},"items":[` + item + `]}`))
		return true
	}
	s, b := a.service(t)
	s.apiResourcesCache["default"] = []metav1.APIResourceList{{GroupVersion: "v1"},
		{GroupVersion: "argoproj.io/v1alpha1", APIResources: []metav1.APIResource{{Name: "rollouts", Kind: "Rollout", Namespaced: true}}}}
	ctx := wideCaller("a@x")
	owner := gitops.Owner{Group: "argoproj.io", Kind: "Rollout", Namespace: "shop", Name: "web"}
	by := &appView{s: s, cb: b, targets: []string{""}, may: map[string]map[string]bool{"Rollout": {"": true}}, own: map[string]bool{"Rollout": true}}
	if _, err := s.ownerByName(ctx, s.clientsetCtx(ctx), by, owner); err != nil {
		t.Error("in a table of several:", err)
	}
	if _, err := s.ownerByName(ctx, s.clientsetCtx(ctx), nil, owner); err == nil {
		t.Error("without one it is got, which is refused")
	}
}
