package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/pkg/internalauth"
)

// The owner check exists with alerting.mode c alone and answers only the internal token.
func TestOwnerGrantsRoute(t *testing.T) {
	ask := func(mode, token string) int {
		r := chi.NewRouter()
		h := handler.NewAuthHandler(nil, nil, config.Config{AlertingMode: mode}, nil)
		r.Route("/api/v1/auth", func(r chi.Router) {
			publicAuthRoutes(r, h, &handler.SetupHandler{}, "internal-token-for-tests")
		})
		req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/internal/owner-grants", strings.NewReader(`{"user_ids":[]}`))
		if token != "" {
			req.Header.Set(internalauth.Header, token)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w.Code
	}
	for _, c := range []struct {
		mode, token string
		want        int
	}{
		{"a", "internal-token-for-tests", http.StatusNotFound},
		{"b", "internal-token-for-tests", http.StatusNotFound},
		{"c", "", http.StatusUnauthorized},
		{"c", "wrong", http.StatusUnauthorized},
		// past the token, refused for naming nobody
		{"c", "internal-token-for-tests", http.StatusBadRequest},
	} {
		if got := ask(c.mode, c.token); got != c.want {
			t.Errorf("mode %s, token %q: %d, want %d", c.mode, c.token, got, c.want)
		}
	}
}
