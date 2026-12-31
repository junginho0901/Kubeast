// Command server is the dashboards module's service (docs/core-and-modules.md): the dashboards and their versions
// (internal/api, internal/store), behind the sign-in check of services/pkg/auth, with the kubelet's probes and its
// metrics. The chart runs it only with modules.dashboards.enabled.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/api"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/importer/grafanacom"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/provision"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/temporary"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/clusterids"
	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
	"github.com/junginho0901/kubeast/services/pkg/dbsession"
	pkglogger "github.com/junginho0901/kubeast/services/pkg/logger"
	"github.com/junginho0901/kubeast/services/pkg/memlimit"
	"github.com/junginho0901/kubeast/services/pkg/metrics"
	"github.com/junginho0901/kubeast/services/pkg/probe"
	"github.com/junginho0901/kubeast/services/pkg/turnlock"
)

// Boot waits, inside the chart's 180 s startup probe (kubeast.startupProbe): the database, then the schema.
const (
	dbBootWait     = 60 * time.Second
	schemaBootWait = 60 * time.Second
)

// serverShutdownWait lets the requests in flight finish inside the 30 s the chart's grace period leaves after its
// preStop wait, with room for the pool to close after it.
const serverShutdownWait = 20 * time.Second

func main() {
	cfg := loadConfig()
	pkglogger.Setup("dashboards-service", cfg.Debug)
	slog.Info("starting dashboards-service", "port", cfg.Port)
	// 75 % of the limit: a document of many values is one allocation of tens of MB, which passes a higher soft limit
	// before the collector answers.
	memlimit.SetShare(0.75, 0)

	sessionLimits := dbsession.FromEnv()
	poolCfg, err := newPoolConfig(cfg.databaseURLForPgx(), sessionLimits)
	if err != nil {
		slog.Error("failed to parse database URL", "error", err)
		os.Exit(1)
	}
	ctx := context.Background()
	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		slog.Error("failed to connect to database", "error", err)
		os.Exit(1)
	}
	defer pool.Close()

	// Postgres may still be starting in the same rollout: wait instead of exiting into CrashLoopBackOff.
	waitCtx, cancelWait := context.WithTimeout(ctx, dbBootWait)
	err = audit.WaitReady(waitCtx, pool, 2*time.Second)
	cancelWait()
	if err != nil {
		slog.Error("failed to ping database", "error", err)
		os.Exit(1)
	}
	// The schema is owned by auth-service (services/pkg/dbmigrate): wait for the version this build needs.
	schemaCtx, cancelSchema := context.WithTimeout(ctx, schemaBootWait+5*time.Second)
	err = dbmigrate.WaitFor(schemaCtx, pool, dbmigrate.Required, schemaBootWait)
	cancelSchema()
	if err != nil {
		slog.Error("database schema not ready", "error", err)
		os.Exit(1)
	}

	m := metrics.New("dashboards")
	m.Route = metrics.ChiRoute
	m.DBPool(func() metrics.PoolStat { return pool.Stat() })
	jwt := auth.NewJWTValidator(auth.JWKSConfig{
		JWKSURL:         cfg.AuthJWKSURL,
		Issuer:          cfg.JWTIssuer,
		Audience:        cfg.JWTAudience,
		TokenVersionURL: cfg.AuthTokenVersionURL,
		CookieName:      cfg.AuthCookieName,
	})
	// The writes' audit rows: the same table and fail-closed rule as the other services.
	pgAudit := audit.NewPostgresStore(pool, audit.ServiceDashboards)
	auditStore := audit.Guard(audit.WithStdout(pgAudit, audit.StdoutEnabled()), pgAudit, audit.FailClosedEnabled())
	m.AuditStore(auditStore)
	keep := cfg.retention()
	slog.Info("dashboard versions kept", "newest", keep.Keep, "max_age", keep.MaxAge)
	pg := store.PG{Pool: pool, TeamSync: cfg.TeamSync}
	dashboards := &api.API{Store: pg, Library: pg, LibraryVariables: pg, Annotations: pg, Grants: pg, Admin: pg, Folders: pg, Teams: pg, SavedViews: pg, Marks: pg, Trash: pg, Temporary: cfg.temporary(), Playlists: pg, AIFeedback: pg, AIFeedbackKeepDays: cfg.AIFeedbackKeepDays, TrashKeepDays: cfg.TrashKeepDays, Audit: auditStore, Keep: keep, NewID: uuid.NewString, ListLimit: api.DefaultListLimit}
	if cfg.GrafanaComImport {
		dashboards.GrafanaCom = grafanacom.New()
		slog.Info("import by grafana.com number is on", "host", grafanacom.Host)
	}
	go dashboards.PruneAIFeedbackAtStart(ctx)
	// The temporary dashboards that have ended are marked deleted by one pod at a time (advisory lock); the sweep runs
	// while they are on, and while off if some made earlier is still stored.
	sweepCtx, stopSweep := context.WithCancel(ctx)
	defer stopSweep()
	if temporary.Wanted(ctx, cfg.TemporaryEnabled, pg.AnyTemporary) {
		sweeper := temporary.Sweeper{Store: pg, Lock: turnlock.PG{Pool: pool, Key: temporary.LockKey, Job: "dashboards temporary sweep"},
			Audit: auditStore, Ready: auditStore.Ready}
		go sweeper.Run(sweepCtx, cfg.sweepEvery())
		slog.Info("temporary dashboards swept", "on", cfg.TemporaryEnabled, "sweep_every", cfg.sweepEvery())
	}
	// The dashboards kept from files: every pod reads its own mounted folders, apart from the readiness of the server.
	filesCtx, stopFiles := context.WithCancel(ctx)
	defer stopFiles()
	sources, every, err := cfg.provisioning()
	if err != nil {
		slog.Error("the settings of the dashboard files are wrong", "error", err)
		os.Exit(1)
	}
	if len(sources) > 0 {
		dashboards.Sources = provision.Names(sources)
		runner := &provision.Runner{Dir: provision.Root, Sources: sources, Every: every, Ready: auditStore.Ready,
			NoWatch: cfg.ProvisioningWatch == "off", Ping: pool.Ping,
			Applier: &api.Provisioner{API: dashboards, Store: pg, Clusters: func(ctx context.Context) (map[string]bool, error) {
				return clusterids.Registered(ctx, pool)
			}}}
		dashboards.Provisioning = runner
		go runner.Run(filesCtx)
		slog.Info("dashboards from files", "sources", dashboards.Sources, "reconcile_every", every)
	}
	ready := probe.New()
	s := server{ready: ready, metrics: m, signIn: jwt.Middleware, ping: pool.Ping, dashboards: dashboards,
		writable: audit.RequireWritable(auditStore)}

	addr := fmt.Sprintf("0.0.0.0:%d", cfg.Port)
	srv := &http.Server{
		Addr:              addr,
		Handler:           s.handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	go func() {
		slog.Info("server listening", "addr", addr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("server error", "error", err)
			os.Exit(1)
		}
	}()

	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit
	slog.Info("shutting down server...")
	ready.Leave()
	stopSweep()
	stopFiles()
	shutdownCtx, cancel := context.WithTimeout(ctx, serverShutdownWait)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		slog.Error("server shutdown error", "error", err)
	}
	slog.Info("server stopped")
}
