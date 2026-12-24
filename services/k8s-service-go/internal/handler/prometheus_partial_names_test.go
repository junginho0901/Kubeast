package handler

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The label names, label values and metric names of an answer VictoriaMetrics made from part of its data say so.
func TestNamesFromAPartialAnswerWarn(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_SERVICE", "monitoring/prometheus:9090")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	for _, partial := range []string{"true", "false"} {
		api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"status":"success","isPartial":`+partial+`,"data":["up"]}`)
		}))
		h := metricsHandler(t, api.URL)
		for path, read := range map[string]http.HandlerFunc{
			"/api/v1/prometheus/labels":          h.prometheusLabels,
			"/api/v1/prometheus/labels?label=a":  h.prometheusLabels,
			"/api/v1/prometheus/metrics?limit=5": h.prometheusMetrics,
		} {
			w := httptest.NewRecorder()
			read(w, logSearchRequestAs(path, "c1", "", poolReader))
			if warned := strings.Contains(w.Body.String(), `"warnings"`); w.Code != http.StatusOK || warned != (partial == "true") {
				t.Errorf("partial %s, %s: %d %s", partial, path, w.Code, w.Body.String())
			}
		}
		api.Close()
	}
}
