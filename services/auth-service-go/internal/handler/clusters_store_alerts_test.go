package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// The store row's rule count never stops the change: no answer reads "unknown", and without the engine there is none.
func TestAlertRulesOfStore(t *testing.T) {
	answer := http.StatusOK
	k8s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/clusters/a/alert-rule-count" || r.URL.Query().Get("store") != "main" || r.URL.Query().Get("default") != "true" {
			t.Errorf("asked %s", r.URL)
		}
		w.WriteHeader(answer)
		_, _ = w.Write([]byte(`{"alert_rules":3}`))
	}))
	defer k8s.Close()
	store := cluster.Store{Signal: cluster.SignalMetrics, Name: "main", IsDefault: true}
	ask := func(mode, base string, s cluster.Store) any {
		h := &ClustersHandler{cfg: config.Config{AlertingMode: mode, K8sServiceURL: base}}
		return h.alertRulesOfStore(httptest.NewRequest(http.MethodPatch, "/", nil), "a", s)
	}
	if got := ask("c", k8s.URL, store); got != 3 {
		t.Errorf("the count: %v", got)
	}
	if got := ask("a", k8s.URL, store); got != nil {
		t.Errorf("without the engine: %v", got)
	}
	if got := ask("c", k8s.URL, cluster.Store{Signal: cluster.SignalLogs, Name: "main"}); got != nil {
		t.Errorf("a log store: %v", got)
	}
	answer = http.StatusInternalServerError
	if got := ask("c", k8s.URL, store); got != unknownAlertRules {
		t.Errorf("a failed answer: %v", got)
	}
	gone := httptest.NewServer(http.NotFoundHandler())
	gone.Close()
	if got := ask("c", gone.URL, store); got != unknownAlertRules {
		t.Errorf("no answer: %v", got)
	}
}
