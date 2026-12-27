package handler_test

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
)

// The features answer lists the metrics stores' scrape intervals with the dashboards module on, and has no key otherwise.
func TestClusterFeaturesListTheScrapeIntervals(t *testing.T) {
	for name, c := range map[string]struct {
		every   string
		modules []string
		want    bool
	}{
		"set":        {"1m", []string{"dashboards"}, true},
		"none set":   {"", []string{"dashboards"}, false},
		"module off": {"1m", nil, false},
	} {
		t.Setenv("PROMETHEUS_SCRAPE_INTERVAL", c.every)
		rig := newProtectedRig(t, writeOnCluster(), false)
		h := handler.New(rig.svc, config.Config{ModulesOn: c.modules}, &auditRows{})
		w := httptest.NewRecorder()
		h.GetClusterFeatures(w, httptest.NewRequest("GET", "/api/v1/cluster/features", nil))
		body := w.Body.String()
		if got := strings.Contains(body, `"scrapeIntervals":{"":"1m","install":"1m"}`); got != c.want || !c.want && strings.Contains(body, "scrapeIntervals") {
			t.Errorf("%s: status %d: %s", name, w.Code, body)
		}
	}
}
