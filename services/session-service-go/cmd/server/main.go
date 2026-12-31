package main

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"
	"github.com/go-chi/cors"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
	"github.com/junginho0901/kubeast/services/pkg/dbsession"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/limits"
	pkglogger "github.com/junginho0901/kubeast/services/pkg/logger"
	"github.com/junginho0901/kubeast/services/pkg/memlimit"
	"github.com/junginho0901/kubeast/services/pkg/metrics"
	"github.com/junginho0901/kubeast/services/pkg/pathparams"
	"github.com/junginho0901/kubeast/services/pkg/probe"
	"github.com/junginho0901/kubeast/services/session-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/session-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/session-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/session-service-go/internal/retention"
)

// Boot waits, inside the chart's 180 s startup probe (kubeast.startupProbe): the database, then the schema.
const (
	dbBootWait     = 60 * time.Second
	schemaBootWait = 60 * time.Second
)

// waitForDatabase pings until the database answers, for up to wait or until ctx ends. audit.WaitReady gives each ping
// 5 s, as the pool gives a connection attempt (dbsession.ConnectTimeout, unless the URL sets connect_timeout).
func waitForDatabase(ctx context.Context, db audit.Pinger, wait time.Duration) error {
	ctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	return audit.WaitReady(ctx, db, 2*time.Second)
}

// waitForSchema waits up to wait for the schema version this build needs. ctx also cuts a version read that hangs,
// a few seconds past wait so dbmigrate's own "behind" error comes first.
func waitForSchema(ctx context.Context, pool *pgxpool.Pool, wait time.Duration) error {
	ctx, cancel := context.WithTimeout(ctx, wait+5*time.Second)
	defer cancel()
	return dbmigrate.WaitFor(ctx, pool, dbmigrate.Required, wait)
}

func main() {
	// Load config
	cfg := config.Load()

	// Setup logger
	pkglogger.Setup("session-service", cfg.Debug)
	slog.Info("starting session-service", "port", cfg.Port)
	memlimit.Set(0)

	// Connect to database
	dbURL := cfg.DatabaseURLForPgx()
	sessionLimits := dbsession.FromEnv()
	poolCfg, err := newPoolConfig(dbURL, sessionLimits)
	if err != nil {
		slog.Error("failed to parse database URL", "error", err)
		os.Exit(1)
	}
	slog.Info("database session limits", "statement_timeout", sessionLimits.StatementTimeout,
		"lock_timeout", sessionLimits.LockTimeout, "idle_in_transaction_session_timeout", sessionLimits.IdleInTransaction)

	ctx := context.Background()
	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		slog.Error("failed to connect to database", "error", err)
		os.Exit(1)
	}
	defer pool.Close()

	// Postgres may still be starting in the same rollout: wait instead of exiting into CrashLoopBackOff.
	if err := waitForDatabase(ctx, pool, dbBootWait); err != nil {
		slog.Error("failed to ping database", "error", err)
		os.Exit(1)
	}
	slog.Info("connected to database")

	// The schema is owned by auth-service (services/pkg/dbmigrate); wait for the
	// version this build needs instead of running DDL here.
	if err := waitForSchema(ctx, pool, schemaBootWait); err != nil {
		slog.Error("database schema not ready", "error", err)
		os.Exit(1)
	}
	repo := repository.New(pool)

	// Setup JWT validator
	jwtValidator := auth.NewJWTValidator(auth.JWKSConfig{
		JWKSURL:         cfg.AuthJWKSURL,
		Issuer:          cfg.JWTIssuer,
		Audience:        cfg.JWTAudience,
		TokenVersionURL: cfg.AuthTokenVersionURL,
		CookieName:      cfg.AuthCookieName,
	})

	// Setup handlers
	// Audit rows for renaming and deleting a conversation; the same table and fail-closed rule as the other services.
	pgAudit := audit.NewPostgresStore(pool, audit.ServiceAI)
	auditStore := audit.Guard(audit.WithStdout(pgAudit, audit.StdoutEnabled()), pgAudit, audit.FailClosedEnabled())
	sessionHandler := handler.NewSessionHandler(repo, auditStore)
	healthHandler := handler.NewHealthHandler(pool)

	// Chat retention: delete the AI chats past RETENTION_CHAT_DAYS, once now and then daily, one replica at a time
	// (an advisory lock on a connection of its own); every run is audited as admin.retention.purge. Off unless the
	// window is set; auth-service purges the other windows. SIGTERM stops a run under way at its next statement.
	retentionCfg := retention.Config{ChatDays: cfg.RetentionChatDays}
	if err := retentionCfg.Validate(); err != nil {
		slog.Error("invalid retention configuration", "error", err)
		os.Exit(1)
	}
	retentionCtx, stopRetention := context.WithCancel(ctx)
	defer stopRetention()
	if retentionCfg.Enabled() {
		slog.Info("chat retention enabled", "chat_days", retentionCfg.ChatDays)
		go retention.Run(retentionCtx, retention.Purger{Pool: pool, Cfg: retentionCfg, Audit: auditStore}, retention.PGLock{Pool: pool}, 24*time.Hour)
	}
	// Readiness: from serving until SIGTERM. The database stays out of it (a shared database down would take every
	// replica out at once); /health says whether it answers.
	ready := probe.New()

	// Setup router
	r := chi.NewRouter()

	// Global middleware
	r.Use(chimw.RequestID)
	r.Use(audit.RealIP) // gateway-set X-Real-IP only (not chi's: it also trusts client-settable headers)
	r.Use(chimw.Recoverer)
	r.Use(chimw.Timeout(30 * time.Second))
	r.Use(limits.MaxBody(limits.DefaultMaxBody))
	// Console metrics (services/pkg/metrics), served at /metrics on this port.
	m := metrics.New("session")
	m.Route = metrics.ChiRoute
	m.DBPool(func() metrics.PoolStat { return pool.Stat() })
	r.Use(m.Middleware)

	// CORS only for listed origins. With none listed the middleware is not
	// installed at all: go-chi/cors treats an empty list as "every origin",
	// and same-origin requests through the gateway need no CORS.
	if len(cfg.AllowedOrigins) > 0 {
		hasWildcard := false
		for _, o := range cfg.AllowedOrigins {
			if o == "*" {
				hasWildcard = true
				break
			}
		}
		r.Use(cors.Handler(cors.Options{
			AllowedOrigins:   cfg.AllowedOrigins,
			AllowedMethods:   []string{"GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"},
			AllowedHeaders:   []string{"*"},
			AllowCredentials: !hasWildcard,
			MaxAge:           300,
		}))
	}

	// Health endpoints (no auth)
	r.Get("/", healthHandler.Root)
	r.Get("/health", healthHandler.Health)
	r.Get("/livez", ready.Live)
	r.Get("/readyz", ready.Ready)
	r.Get("/metrics", m.Handler().ServeHTTP)

	// API routes (with auth)
	r.Route("/api/v1", func(r chi.Router) {
		r.Use(jwtValidator.Middleware)
		// an inline group, where the route is matched before its parameters are unescaped
		r.Group(func(r chi.Router) {
			r.Use(pathparams.Unescape)
			r.Get("/sessions", sessionHandler.ListSessions)
			r.Post("/sessions", sessionHandler.CreateSession)
			r.Get("/sessions/{session_id}", sessionHandler.GetSession)
			// Renaming and deleting are recorded, so they wait for the audit store (deleting erases chat history).
			r.With(audit.RequireWritable(auditStore)).Patch("/sessions/{session_id}", sessionHandler.UpdateSession)
			r.Get("/sessions/{session_id}/messages", sessionHandler.GetEarlierMessages)
			r.Post("/sessions/{session_id}/messages", sessionHandler.SaveMessages)
			r.With(audit.RequireWritable(auditStore), jsonbody.NoFields).Delete("/sessions/{session_id}", sessionHandler.DeleteSession)
		})
	})

	// Start server
	addr := fmt.Sprintf("0.0.0.0:%d", cfg.Port)
	srv := &http.Server{
		Addr:         addr,
		Handler:      r,
		ReadTimeout:  15 * time.Second,
		WriteTimeout: 30 * time.Second,
		IdleTimeout:  60 * time.Second,
	}

	// Graceful shutdown
	go func() {
		slog.Info("server listening", "addr", addr)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			slog.Error("server error", "error", err)
			os.Exit(1)
		}
	}()

	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit

	slog.Info("shutting down server...")
	stopRetention()
	ready.Leave()
	shutdownCtx, cancel := context.WithTimeout(ctx, serverShutdownWait)
	defer cancel()

	if err := srv.Shutdown(shutdownCtx); err != nil {
		slog.Error("server shutdown error", "error", err)
	}
	slog.Info("server stopped")
}

// serverShutdownWait lets the requests in flight finish inside the 30 s the chart's grace period leaves after its
// preStop wait, with room for the pool to close after it.
const serverShutdownWait = 20 * time.Second
