package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

// The names route reads ?parts= (names that hold every part in order, besides those that hold the pattern) and
// ?unlisted=1 (the count of names a cut list leaves out, by first word).
func TestPrometheusMetrics_PartsAndUnlisted(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_SERVICE", "monitoring/prometheus:9090")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/api/v1/namespaces/monitoring/services/prometheus:9090/proxy/api/v1/label/__name__/values" {
			_, _ = w.Write([]byte(`{"status":"success","data":["a_duration_bucket","up","y_duration_x_bucket","z_duration_x_bucket"]}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`))
	}))
	t.Cleanup(api.Close)
	h := metricsHandler(t, api.URL)
	q := url.Values{"pattern": {"duration_bucket"}, "parts": {"duration,bucket"}, "limit": {"1"}, "unlisted": {"1"}}
	rec := consoleGet(h, h.PrometheusMetrics, "/api/v1/prometheus/metrics?"+q.Encode())
	var got struct {
		Total     int                      `json:"total"`
		Truncated bool                     `json:"truncated"`
		Metrics   []map[string]interface{} `json:"metrics"`
		Unlisted  struct {
			Count    int `json:"count"`
			ByPrefix []struct {
				Prefix string `json:"prefix"`
				Count  int    `json:"count"`
			} `json:"by_prefix"`
		} `json:"unlisted"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err, rec.Body.String())
	}
	// the name that holds the pattern first, then the two that hold the parts; one listed, two left out under y and z
	if rec.Code != 200 || got.Total != 3 || !got.Truncated || len(got.Metrics) != 1 || got.Metrics[0]["name"] != "a_duration_bucket" ||
		got.Unlisted.Count != 2 || len(got.Unlisted.ByPrefix) != 2 || got.Unlisted.ByPrefix[0].Prefix != "y" || got.Unlisted.ByPrefix[1].Prefix != "z" {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
}

// ?namespace= orders the list by Kubernetes names alone: what would not be one is left out and never reaches a selector,
// and the names are answered either way.
func TestPrometheusMetrics_NamespaceTakesNamesAlone(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_SERVICE", "monitoring/prometheus:9090")
	var asked []string
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.Query()["match[]"]...)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"success","data":["up"]}`))
	}))
	t.Cleanup(api.Close)
	h := metricsHandler(t, api.URL)
	for _, v := range []string{"shop", "shop,billing", `shop"}`, "a.*", "Shop", "a, b", "*", "a,b,c,d,e,f,g"} {
		if rec := consoleGet(h, h.PrometheusMetrics, "/api/v1/prometheus/metrics?"+url.Values{"namespace": {v}}.Encode()); rec.Code != 200 {
			t.Errorf("%q: %d %s", v, rec.Code, rec.Body.String())
		}
	}
	for _, match := range asked {
		for _, not := range []string{`shop\"}`, ".*", "Shop", " b", "f"} {
			if strings.Contains(match, not) {
				t.Errorf("selector %s", match)
			}
		}
	}
}
