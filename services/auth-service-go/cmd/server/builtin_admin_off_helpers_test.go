package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

func newJSONRequest(method, path, body string) *http.Request {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	return req
}

func serve(a *authAPI, req *http.Request) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	a.router.ServeHTTP(w, req)
	return w
}

func postOAuthForm(h http.HandlerFunc, form string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oauth/token", strings.NewReader(form))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	w := httptest.NewRecorder()
	h(w, req)
	return w
}

// serveRole calls a role handler made with its own sign-in settings, as a global admin.
func serveRole(h *handler.RoleHandler, method, id, body string) *httptest.ResponseRecorder {
	route := chi.NewRouteContext()
	route.URLParams.Add("id", id)
	req := newJSONRequest(method, "/api/v1/auth/admin/roles/"+id, body)
	ctx := auth.WithPayload(context.WithValue(req.Context(), chi.RouteCtxKey, route),
		auth.TokenPayload{UserID: "actor", Email: "actor@example.com", Perms: globalAdmin})
	w := httptest.NewRecorder()
	if method == http.MethodDelete {
		h.DeleteRole(w, req.WithContext(ctx))
	} else {
		h.UpdateRole(w, req.WithContext(ctx))
	}
	return w
}
