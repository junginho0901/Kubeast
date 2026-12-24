package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alerts"
)

// A store that answers its status with no configuration is said as that, once: not as "the API is not served", which
// it is, and not with the words of two layers run together.
func TestAlertStoreRouting_AStatusWithNoConfigurationSaysSo(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v2/status" {
			_, _ = w.Write([]byte(`{"config":{"original":""}}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	t.Cleanup(srv.Close)
	s, err := alerts.New(alerts.Config{Enabled: true, URL: srv.URL, ClusterLabel: "cluster", Clusters: map[string]string{"self": "kubeast"}, MaxAlerts: 100, Timeout: time.Second, PerUserPerMinute: 30})
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{}
	h.SetAlertStore(s)
	w := httptest.NewRecorder()
	h.AlertStoreRouting(w, logSearchRequestAs("/api/v1/alertstore/routing", "self", "", podReader))
	body := w.Body.String()
	if w.Code != http.StatusNotFound || !strings.Contains(body, "the alert store answered its status without a configuration (config.original is empty)") {
		t.Fatalf("%d %s", w.Code, body)
	}
	if strings.Contains(body, "not served") || strings.Count(body, "alert store") != 1 {
		t.Fatalf("the reason is run together: %s", body)
	}
}
