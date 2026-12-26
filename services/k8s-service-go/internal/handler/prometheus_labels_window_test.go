package handler

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

// A screen on a past range asks label values of that range (start and end), not of the same length back from now.
func TestLabelValuesOfAPastRange(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_SERVICE", "monitoring/prometheus:9090")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	var asked url.Values
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = r.URL.Query()
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"status":"success","data":["a"]}`)
	}))
	t.Cleanup(api.Close)
	h := metricsHandler(t, api.URL)
	get := func(query string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.prometheusLabels(w, logSearchRequestAs("/api/v1/prometheus/labels?label=pod&"+query, "c1", "", poolReader))
		return w
	}
	if w := get("start=1764140000&end=1764143600"); w.Code != http.StatusOK || asked.Get("start") != "1764140000" || asked.Get("end") != "1764143600" || !strings.Contains(w.Body.String(), `"since":"1h0m0s"`) {
		t.Errorf("past range: %d %s, store asked %v", w.Code, w.Body.String(), asked)
	}
	// a range longer than the window the route reads keeps its end
	if w := get("start=1700000000&end=1764143600"); w.Code != http.StatusOK || asked.Get("start") != "1763538800" || asked.Get("end") != "1764143600" {
		t.Errorf("long range: %d %s, store asked %v", w.Code, w.Body.String(), asked)
	}
	for _, bad := range []string{"start=1764140000", "end=1764140000", "start=x&end=1764140000", "start=1764140000&end=1764140000"} {
		if w := get(bad); w.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s, want 400", bad, w.Code, w.Body.String())
		}
	}
}
