package routes

import (
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/ws"
)

// The rule object routes are there with alerting.mode b alone: the server's own set holds none of them.
func TestAlertingRulesAreRegisteredInModeBOnly(t *testing.T) {
	r := chi.NewRouter()
	Register(r, moduleOnHandler(), ws.NewMultiplexer(nil))
	RegisterAlertEngine(r, moduleOnHandler())
	for _, c := range []struct{ method, path string }{
		{http.MethodGet, "/api/v1/alerting/rules"},
		{http.MethodPost, "/api/v1/alerting/rules/check"},
		{http.MethodPost, "/api/v1/alerting/rules/export"},
		{http.MethodGet, "/api/v1/alerting/rules/shop/r"},
		{http.MethodPut, "/api/v1/alerting/rules/shop/r"},
		{http.MethodDelete, "/api/v1/alerting/rules/shop/r"},
	} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(c.method, c.path, nil))
		if w.Code != http.StatusNotFound {
			t.Errorf("%s %s: %d without the mode", c.method, c.path, w.Code)
		}
	}
	source, err := os.ReadFile("../../cmd/server/main.go")
	if err != nil {
		t.Fatal(err)
	}
	src := string(source)
	gate, call := strings.Index(src, `if role.ServesAPI() && cfg.AlertingMode == "b" {`), strings.Index(src, "routes.RegisterAlertingCR(r, h)")
	if gate < 0 || call < gate || call-gate > 200 || strings.Count(src, "RegisterAlertingCR") != 1 {
		t.Fatalf("main.go registers the routes at %d, the switch is at %d", call, gate)
	}
}
