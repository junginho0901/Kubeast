package routes

import (
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
)

// Every console route that reads a log, trace, profile or metrics store's answer is behind the console's room
// (handler.ConsoleReadRoom).
func TestTheConsoleStoreRoutesAreBehindTheReadRoom(t *testing.T) {
	h := &handler.Handler{}
	h.SetModulesOn("dashboards")
	r := chi.NewRouter()
	RegisterPods(r, h)
	RegisterGPU(r, h)
	room := reflect.ValueOf(h.ConsoleReadRoom).Pointer()
	walked := 0
	err := chi.Walk(r, func(method, route string, _ http.Handler, mws ...func(http.Handler) http.Handler) error {
		store := method == http.MethodGet &&
			(strings.Contains(route, "/logsearch") || strings.Contains(route, "/traces/") || strings.Contains(route, "/profiles/") || strings.Contains(route, "/prometheus/")) &&
			// health and size answers of a few numbers
			!strings.HasSuffix(route, "/status") && !strings.HasSuffix(route, "/estimate") ||
			// a save reads the store's rules answer back
			method == http.MethodPut && route == "/api/v1/alerting/rules/{namespace}/{name}"
		behind := slices.ContainsFunc(mws, func(mw func(http.Handler) http.Handler) bool { return reflect.ValueOf(mw).Pointer() == room })
		if store != behind {
			t.Errorf("%s %s: behind the read room %v, want %v", method, route, behind, store)
		}
		if store {
			walked++
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if walked < 30 {
		t.Errorf("only %d store routes walked", walked)
	}
}
