package main

import (
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/pathparams"
)

// A parameter a browser escaped otherwise than Go would reaches the handler as the path's words, as on k8s-service: the
// token version of a subject named "a b(1)", asked as encodeURIComponent writes it, is that subject's, not another
// user's.
func TestARouteParameterReachesTheHandlerUnescaped(t *testing.T) {
	api := newAuthAPI(t, pendingRequest{owner: "requester"})
	tok, err := api.mgr.CreateToken("a b(1)", "ab@example.com", "Member", auth.PermissionMatrix{}, nil, nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	if w := api.call(tok, http.MethodGet, "/internal/token-version/a%20b(1)", ""); w.Code != http.StatusOK {
		t.Fatalf("%d %s, want the subject's own version", w.Code, w.Body)
	}
}

// Every route with a parameter takes pathparams.Unescape in its own inline chain, where the route is matched before
// it runs (a router-level Use runs before the match and would unescape nothing).
func TestEveryRouteWithAParameterUnescapesIt(t *testing.T) {
	api := newAuthAPI(t, pendingRequest{owner: "requester"})
	unescape := reflect.ValueOf(pathparams.Unescape).Pointer()
	checked := 0
	var walk func(routes chi.Routes, prefix string)
	walk = func(routes chi.Routes, prefix string) {
		for _, route := range routes.Routes() {
			if route.SubRoutes != nil {
				walk(route.SubRoutes, prefix+strings.TrimSuffix(route.Pattern, "/*"))
				continue
			}
			if !strings.Contains(route.Pattern, "{") {
				continue
			}
			for method, h := range route.Handlers {
				checked++
				if chain, ok := h.(*chi.ChainHandler); ok && slices.ContainsFunc(chain.Middlewares, func(mw func(http.Handler) http.Handler) bool {
					return reflect.ValueOf(mw).Pointer() == unescape
				}) {
					continue
				}
				t.Errorf("%s %s%s does not unescape its parameters", method, prefix, route.Pattern)
			}
		}
	}
	walk(api.router.(chi.Routes), "")
	want := 0
	if err := chi.Walk(api.router.(chi.Routes), func(_, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if strings.Contains(route, "{") {
			want++
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if checked != want || want < 20 {
		t.Fatalf("%d routes with a parameter checked, chi.Walk finds %d: the walk lost some", checked, want)
	}
}
