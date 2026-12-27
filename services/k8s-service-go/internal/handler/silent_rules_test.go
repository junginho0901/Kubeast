package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A store whose rules could not be read for the same name says so beside the save; one that lists no rules says nothing.
func TestSameNameInStoreSaysWhenItCouldNotLook(t *testing.T) {
	for name, c := range map[string]struct {
		err  error
		want []string
	}{
		"read":          {nil, nil},
		"failed":        {errors.New("boom"), []string{"same_name_unchecked"}},
		"no rules list": {k8s.ErrPrometheusNotServed, nil},
	} {
		if got := sameNameWarnings(nil, c.err); !slices.Equal(got, c.want) {
			t.Errorf("%s: %v, want %v", name, got, c.want)
		}
	}
}

// Namespace labels that could not be read leave it unknown whether a Prometheus picks the object up.
func TestRuleCheckWithoutNamespaceLabelsSaysUnknown(t *testing.T) {
	prom := unstructured.Unstructured{Object: map[string]interface{}{"metadata": map[string]interface{}{"name": "k8s", "namespace": "monitoring"},
		"spec": map[string]interface{}{"ruleSelector": map[string]interface{}{}, "ruleNamespaceSelector": map[string]interface{}{"matchLabels": map[string]interface{}{"team": "shop"}}}}}
	fake := &ruleTargetFake{proms: []unstructured.Unstructured{prom}, labelsErr: errors.New("boom")}
	h := &Handler{auditStore: &ruleAudit{}, alertingSettings: ruleSettings("export"), alertingTarget: fake}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/alerting/rules/check", strings.NewReader(ruleBody))
	who := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"c": {permAlertRuleWrite, permAlertEngineRead}}}
	r = r.WithContext(cluster.WithID(auth.WithPayload(r.Context(), who), "c"))
	w := httptest.NewRecorder()
	h.CheckClusterAlertRule(w, r)
	var answer struct {
		Warnings []ruleWarning `json:"warnings"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &answer); err != nil || w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	var codes []string
	for _, x := range answer.Warnings {
		codes = append(codes, x.Code)
	}
	if !slices.Contains(codes, "selector_unknown") || slices.Contains(codes, "namespace_not_watched") {
		t.Errorf("warnings %v", codes)
	}
}
