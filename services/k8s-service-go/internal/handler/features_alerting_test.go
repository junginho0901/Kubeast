package handler_test

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
)

// Mode a answers as before alerting.mode: no key. b and c name the mode.
func TestClusterFeaturesSayTheAlertingMode(t *testing.T) {
	for mode, want := range map[string]string{"": "", "a": "", "b": `"alerting":{"mode":"b"}`, "c": `"alerting":{"mode":"c"}`} {
		rig := newProtectedRig(t, writeOnCluster(), false)
		h := handler.New(rig.svc, config.Config{AlertingMode: mode}, &auditRows{})
		w := httptest.NewRecorder()
		h.GetClusterFeatures(w, httptest.NewRequest("GET", "/api/v1/cluster/features", nil))
		body := w.Body.String()
		if want == "" && strings.Contains(body, `"alerting":`) || want != "" && !strings.Contains(body, want) {
			t.Errorf("mode %q: status %d: %s", mode, w.Code, body)
		}
	}
}
