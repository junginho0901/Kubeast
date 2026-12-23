package main

import (
	"context"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/api"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/limits"
	"github.com/junginho0901/kubeast/services/pkg/metrics"
	"github.com/junginho0901/kubeast/services/pkg/probe"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// apiPrefix is the module's API, the prefix of its contract's gateway location (helm/kubeast/files/modules/dashboards.yaml).
const apiPrefix = "/api/v1/dashboards"

// server holds what the routes answer from.
type server struct {
	// ready answers /livez and /readyz (services/pkg/probe): ready from serving until SIGTERM, the database left out.
	ready *probe.Probe
	// metrics counts and times every request but the probes and serves /metrics (services/pkg/metrics).
	metrics *metrics.Metrics
	// signIn is the JWT check of services/pkg/auth (JWTValidator.Middleware): the bearer token or the session cookie,
	// its signature against auth-service's JWKS and its token version.
	signIn func(http.Handler) http.Handler
	// ping asks the database, for /health only.
	ping func(ctx context.Context) error
	// dashboards answers the module's routes (internal/api); nil serves none, a JSON 404 past the sign-in check.
	dashboards *api.API
	// writable refuses a write while the audit store takes no row (audit.RequireWritable on it).
	writable func(http.Handler) http.Handler
}

// handler is the server's router. Every path under apiPrefix goes through signIn before the module's own router, so
// a route added there is never served to a request without a valid token, and a signed-in request for no route gets a
// JSON 404.
func (s server) handler() http.Handler {
	r := chi.NewRouter()
	r.Use(chimw.RequestID)
	r.Use(audit.RealIP) // gateway-set X-Real-IP only (not chi's: it also trusts client-settable headers)
	r.Use(chimw.Recoverer)
	r.Use(chimw.Timeout(30 * time.Second))
	r.Use(limits.MaxBody(limits.DefaultMaxBody))
	r.Use(s.metrics.Middleware)
	r.NotFound(notFound)
	r.MethodNotAllowed(notFound)

	r.Get("/health", s.health)
	r.Get("/livez", s.ready.Live)
	r.Get("/readyz", s.ready.Ready)
	r.Get("/metrics", s.metrics.Handler().ServeHTTP)

	r.Mount(apiPrefix, s.signIn(s.moduleRouter()))
	return r
}

// moduleRouter is the module's own router, under apiPrefix and behind signIn.
func (s server) moduleRouter() http.Handler {
	r := chi.NewRouter()
	r.NotFound(notFound)
	r.MethodNotAllowed(methodNotAllowed)
	if s.dashboards != nil {
		s.dashboards.Routes(r, s.writable)
	}
	return r
}

func notFound(w http.ResponseWriter, _ *http.Request) {
	response.Error(w, http.StatusNotFound, "Not found: no API has this path")
}

func methodNotAllowed(w http.ResponseWriter, _ *http.Request) {
	response.Error(w, http.StatusMethodNotAllowed, "This path does not take this method")
}

// health says whether the database answers, always with 200: the startup probe waits on it once the boot waits are
// over, and a database down is no reason to restart the pod. The error itself is left out, since it can name the
// database's address.
func (s server) health(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	status, db := "healthy", "connected"
	if err := s.ping(ctx); err != nil {
		status, db = "degraded", "disconnected"
	}
	response.JSON(w, http.StatusOK, map[string]string{"service": "dashboards-service", "status": status, "database": db})
}
