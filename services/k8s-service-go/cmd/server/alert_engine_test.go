package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/pkg/metrics"
	"github.com/junginho0901/kubeast/services/pkg/probe"
)

func TestTheAlertEngineStartsOnlyWithModeCAndImpersonation(t *testing.T) {
	if why := engineStartRefusal(config.Config{AlertingMode: "c", ImpersonationEnabled: true}); why != "" {
		t.Errorf("refused: %s", why)
	}
	for _, cfg := range []config.Config{
		{AlertingMode: "b", ImpersonationEnabled: true},
		{ImpersonationEnabled: true},
		{AlertingMode: "c"},
	} {
		if engineStartRefusal(cfg) == "" {
			t.Errorf("mode %q, impersonation %v started", cfg.AlertingMode, cfg.ImpersonationEnabled)
		}
	}
}

// Without the mark every read of the engine is refused, and nothing else would say so.
func TestTheAlertEnginesProcessIsMarked(t *testing.T) {
	src, err := os.ReadFile("main.go")
	if err != nil {
		t.Fatal(err)
	}
	role := strings.Index(string(src), "if role == config.RoleAlertEngine {")
	mark, client := strings.Index(string(src), "auth.SetAlertEngineProcess(true)"), strings.Index(string(src), "k8s.NewService(")
	if role < 0 || mark < role || client < mark {
		t.Fatalf("role at %d, mark at %d, the first cluster client at %d", role, mark, client)
	}
}

// S40: the engine's process serves its probes and its metrics, and nothing of the API.
func TestTheAlertEngineServesProbesAndMetricsOnly(t *testing.T) {
	router := engineRouter(probe.New(), metrics.New("k8s"))
	status := func(method, path string) int {
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest(method, path, nil))
		return w.Code
	}
	for _, path := range []string{"/health", "/livez", "/readyz", "/metrics"} {
		if got := status(http.MethodGet, path); got != http.StatusOK {
			t.Errorf("GET %s = %d", path, got)
		}
	}
	for _, path := range []string{"/", "/api/v1/pods", "/api/v1/alerts", "/api/v1/namespaces/default/pods/a/exec", "/internal/alerts"} {
		for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodDelete} {
			if got := status(method, path); got != http.StatusNotFound {
				t.Errorf("%s %s = %d", method, path, got)
			}
		}
	}
	if got := status(http.MethodPost, "/metrics"); got != http.StatusMethodNotAllowed {
		t.Errorf("POST /metrics = %d", got)
	}
}

func TestTheAlertEnginesSettingsComeFromTheEnvironment(t *testing.T) {
	c, err := engineConfig("token")
	if err != nil || c.InternalToken != "token" || c.AuthURL != "http://auth-service:8004" || c.EvalDelay != nil || c.QueriesPerSecond != 0 {
		t.Fatalf("nothing set: %+v, %v", c, err)
	}
	t.Setenv("AUTH_SERVICE_URL", "http://auth:1/")
	t.Setenv("ALERT_ENGINE_MAX_QUERIES_PER_SECOND", "3")
	t.Setenv("ALERT_ENGINE_MAX_QUERIES_PER_STORE", "4")
	t.Setenv("ALERT_ENGINE_MAX_ACTIVE_INSTANCES", "5")
	t.Setenv("ALERT_ENGINE_EVAL_DELAY_SEC", "0")
	t.Setenv("RETENTION_ALERT_HISTORY_DAYS", "7")
	c, err = engineConfig("token")
	if c.HistoryKeep != 7*24*time.Hour {
		t.Fatalf("the history is kept %v", c.HistoryKeep)
	}
	if err != nil || c.AuthURL != "http://auth:1" || c.QueriesPerSecond != 3 || c.MaxPerStore != 4 || c.MaxInstances != 5 {
		t.Fatalf("set: %+v, %v", c, err)
	}
	if c.EvalDelay == nil || *c.EvalDelay != time.Duration(0) {
		t.Fatalf("a delay of 0 is a delay: %v", c.EvalDelay)
	}
	for _, name := range []string{"ALERT_ENGINE_MAX_QUERIES_PER_SECOND", "ALERT_ENGINE_EVAL_DELAY_SEC"} {
		for _, bad := range []string{"-1", "a", "1.5"} {
			t.Setenv(name, bad)
			if _, err := engineConfig("token"); err == nil {
				t.Errorf("%s=%q was taken", name, bad)
			}
		}
		t.Setenv(name, "1")
	}
}

// The chart sets the inbox's address while alerts are investigated; without it nothing is handed there.
func TestTheAlertEnginesInboxAddressComesFromTheEnvironment(t *testing.T) {
	for set, want := range map[string]string{"": "", " http://ai-service:8001 ": "http://ai-service:8001"} {
		t.Setenv("ALERT_ENGINE_INBOX_URL", set)
		c, err := engineConfig("token")
		if err != nil || c.InboxURL != want {
			t.Errorf("%q: %q %v", set, c.InboxURL, err)
		}
	}
}
