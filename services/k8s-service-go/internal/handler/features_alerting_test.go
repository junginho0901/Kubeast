package handler_test

import (
	"context"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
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

type featureSettings struct {
	got cluster.Alerting
	err error
}

func (s featureSettings) GetAlerting(context.Context, cluster.ID) (cluster.Alerting, error) {
	return s.got, s.err
}

// Mode b names the requested cluster's targets and saved defaults, and no other cluster; settings that cannot be read
// leave the key out.
func TestClusterFeaturesNameTheRequestedClustersAlertingTargets(t *testing.T) {
	saved := cluster.Alerting{WriteTarget: "direct", AMTarget: "none", RuleNamespace: "obs", RuleLabelKey: "release", RuleLabelValue: "kps"}
	for name, c := range map[string]struct {
		mode     string
		settings featureSettings
		want     string
	}{
		"b":            {"b", featureSettings{got: saved}, `"alerting":{"clusters":{"east":{"amTarget":"none","prAvailable":false,"ruleDefaults":{"labelKey":"release","labelValue":"kps","namespace":"obs"},"writeTarget":"direct"}},"mode":"b"}`},
		"b unreadable": {"b", featureSettings{err: errors.New("db")}, `"alerting":{"mode":"b"}`},
		"c":            {"c", featureSettings{got: saved}, `"alerting":{"mode":"c"}`},
	} {
		rig := newProtectedRig(t, writeOnCluster(), false)
		h := handler.New(rig.svc, config.Config{AlertingMode: c.mode}, &auditRows{})
		h.SetAlertingSettings(c.settings)
		r := httptest.NewRequest("GET", "/api/v1/cluster/features?cluster=east", nil)
		w := httptest.NewRecorder()
		h.GetClusterFeatures(w, r.WithContext(cluster.WithID(r.Context(), "east")))
		if body := w.Body.String(); !strings.Contains(body, c.want) {
			t.Errorf("%s: status %d: %s", name, w.Code, body)
		}
	}
}
