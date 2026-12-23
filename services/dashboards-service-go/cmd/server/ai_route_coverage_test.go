package main

import (
	"encoding/json"
	"net/http"
	"os"
	"sort"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/api"
	"github.com/junginho0901/kubeast/services/pkg/metrics"
	"github.com/junginho0901/kubeast/services/pkg/probe"
)

// What a screen reads, the AI reads too: every GET here names the tool that reads the same data or why none does. The
// module's tools are ai-service's (the aiTools of helm/kubeast/files/modules/dashboards.yaml, called through the
// gateway), so each such row says its module; ai-service's test holds the model able to make the row's call.
const aiRouteCoverageFile = "../../../ai-service/tests/fixtures/ai_route_coverage.json"

const shortestReason = 40

type aiRouteCoverage struct {
	Tool     string         `json:"tool"`
	Module   string         `json:"module"`
	Args     map[string]any `json:"args"`
	Excluded string         `json:"excluded"`
}

// dashboardsGETRoutes walks the server's router and, under the sign-in check, the module's.
func dashboardsGETRoutes(t *testing.T) map[string]bool {
	t.Helper()
	pass := func(next http.Handler) http.Handler { return next }
	m := metrics.New("dashboards")
	m.Route = metrics.ChiRoute
	s := server{ready: probe.New(), metrics: m, signIn: pass, ping: pingOK, dashboards: &api.API{Temporary: &api.Temporary{MaxHours: 1}}, writable: pass}
	got := map[string]bool{}
	walk := func(prefix string, routes chi.Routes) {
		err := chi.Walk(routes, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
			if method == http.MethodGet && !strings.HasSuffix(route, "/*") {
				got[prefix+route] = true
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	walk("", s.handler().(chi.Routes))
	walk(apiPrefix, s.moduleRouter().(chi.Routes))
	return got
}

func TestEveryGETRouteIsReadByAToolOrExcludedWithAReason(t *testing.T) {
	raw, err := os.ReadFile(aiRouteCoverageFile)
	if err != nil {
		t.Fatal(err)
	}
	var table map[string]map[string]aiRouteCoverage
	if err := json.Unmarshal(raw, &table); err != nil {
		t.Fatal(err)
	}
	rows := table["dashboards-service"]
	routes := dashboardsGETRoutes(t)
	if len(routes) < 8 {
		t.Fatalf("only %d GET routes were found: the walk lost some: %v", len(routes), routes)
	}
	names := make([]string, 0, len(routes))
	for route := range routes {
		names = append(names, route)
	}
	sort.Strings(names)
	for _, route := range names {
		row, listed := rows[route]
		switch {
		case !listed:
			t.Errorf("GET %s: no tool reads it and no reason says why not; add it to %s", route, aiRouteCoverageFile)
		case (row.Tool == "") == (row.Excluded == ""):
			t.Errorf("GET %s: its row needs a tool or a reason, one of them: %+v", route, row)
		case row.Tool == "" && len(row.Excluded) < shortestReason:
			t.Errorf("GET %s: %q does not say why", route, row.Excluded)
		case row.Tool != "" && (row.Module != "dashboards" || !strings.HasPrefix(row.Tool, "dashboards_")):
			t.Errorf("GET %s: %s is not one of the module's tools (module %q)", route, row.Tool, row.Module)
		}
	}
	for route := range rows {
		if !routes[route] {
			t.Errorf("GET %s is in %s and not on the router", route, aiRouteCoverageFile)
		}
	}
}
