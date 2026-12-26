package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/ws"
)

// The routes the dashboards module added to the console's service are served only while the module is on, so with it
// off the service answers as it did before the module: these paths are not found.
var dashboardsOnlyRoutes = []string{"/api/v1/prometheus/query_exemplars", "/api/v1/traces/trace",
	"/api/v1/profiles/status", "/api/v1/profiles/types", "/api/v1/profiles/labels", "/api/v1/profiles/render", "/api/v1/profiles/series", "/api/v1/profiles/top", "/api/v1/profiles/flamechart",
	"/api/v1/namespaces/{namespace}/route-check"}

func routerWith(t *testing.T, modulesOn []string) chi.Router {
	t.Helper()
	svc, err := k8s.NewService(context.Background(), unreachableCluster{}, false, cache.New("", 0, 0, ""), k8s.ServiceOptions{NoInformers: true})
	if err != nil {
		t.Fatal(err)
	}
	h := handler.New(svc, config.Config{ModulesOn: modulesOn}, nil)
	r := chi.NewRouter()
	RegisterRole(r, h, ws.NewMultiplexer(nil), config.RoleAll)
	return r
}

func registered(t *testing.T, r chi.Router) []string {
	t.Helper()
	var found []string
	if err := chi.Walk(r, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if method == http.MethodGet {
			found = append(found, route)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return found
}

func TestTheDashboardsModulesRoutesAreServedOnlyWhileItIsOn(t *testing.T) {
	off := registered(t, routerWith(t, nil))
	on := registered(t, routerWith(t, []string{"dashboards"}))
	for _, path := range dashboardsOnlyRoutes {
		if slices.Contains(off, path) {
			t.Errorf("%s is served with the module off", path)
		}
		if !slices.Contains(on, path) {
			t.Errorf("%s is not served with the module on", path)
		}
	}
	// the module off leaves every other route as it is: what the module on adds is those paths alone
	var added []string
	for _, route := range on {
		if !slices.Contains(off, route) {
			added = append(added, route)
		}
	}
	slices.Sort(added)
	want := slices.Clone(dashboardsOnlyRoutes)
	slices.Sort(want)
	if !slices.Equal(added, want) {
		t.Errorf("the module on adds %v, want %v", added, want)
	}
}

func TestAPathTheModuleAddsIsNotFoundWithTheModuleOff(t *testing.T) {
	r := routerWith(t, nil)
	for _, path := range dashboardsOnlyRoutes {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path+"?query=up&id=x", nil))
		if w.Code != http.StatusNotFound {
			t.Errorf("%s with the module off: %d, want 404", path, w.Code)
		}
	}
}
