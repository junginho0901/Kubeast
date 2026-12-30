package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"
	"github.com/go-chi/cors"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/accessrequests"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/auditchain"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/auditsink"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/dormant"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/googlegroups"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/registercode"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/retention"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/signins"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
	"github.com/junginho0901/kubeast/services/pkg/dbsession"
	"github.com/junginho0901/kubeast/services/pkg/limits"
	pkglogger "github.com/junginho0901/kubeast/services/pkg/logger"
	"github.com/junginho0901/kubeast/services/pkg/memlimit"
	"github.com/junginho0901/kubeast/services/pkg/metrics"
	"github.com/junginho0901/kubeast/services/pkg/probe"
)

// Boot waits, inside the chart's 180 s startup probe (kubeast.startupProbe): the database, then the schema.
const (
	dbBootWait     = 60 * time.Second
	schemaBootWait = 60 * time.Second
)

// waitForDatabase pings until the database answers, for up to wait or until ctx ends (SIGTERM). audit.WaitReady gives
// each ping 5 s, as the pool gives a connection attempt (dbsession.ConnectTimeout, unless the URL sets connect_timeout).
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

// storesReconcileAgain is how long after the start the default stores follow the old columns once more: until the
// rollout ends a 0.8.4 pod may still answer a cluster edit, which writes the old columns alone.
var storesReconcileAgain = 5 * time.Minute

// startClusterStores sets how many stores one signal of a cluster may have and lets each cluster's default stores follow
// the old columns, at the start and once more later: a 0.8.4 pod still running in the rollout writes the old columns
// after the migration.
func startClusterStores(ctx context.Context, registry *cluster.PostgresRegistry, maxPerSignal int) {
	registry.SetMaxStoresPerSignal(maxPerSignal)
	reconcileClusterStores(ctx, registry)
	go runAfter(ctx, storesReconcileAgain, func() { reconcileClusterStores(ctx, registry) })
}

// runAfter calls run once wait has passed, and not at all when ctx ends first.
func runAfter(ctx context.Context, wait time.Duration, run func()) {
	select {
	case <-ctx.Done():
	case <-time.After(wait):
		run()
	}
}

func reconcileClusterStores(ctx context.Context, registry *cluster.PostgresRegistry) {
	if n, err := registry.ReconcileAllStores(ctx); err != nil {
		slog.Warn("cluster: reconciling the default stores with the old columns failed", "error", err)
	} else if n > 0 {
		slog.Info("cluster: default stores reconciled with the old columns", "clusters", n)
	}
}

func main() {
	// `server reset-admin`: get the admin account back (reset_admin.go), then exit.
	if len(os.Args) > 1 && os.Args[1] == "reset-admin" {
		os.Exit(runResetAdmin(os.Args[2:], os.Stdout))
	}
	cfg := config.Load()
	pkglogger.Setup("auth-service", cfg.Debug)
	slog.Info("starting auth-service", "port", cfg.Port)
	memlimit.Set(0)
	if err := cfg.Validate(); err != nil {
		slog.Error("invalid configuration", "error", err)
		os.Exit(1)
	}
	if problem := cfg.DisableUnusableTeamSync(); problem != "" {
		slog.Error("teams from sign-in groups are off: "+problem, "setting", "auth.oidc.teamSync")
	}

	// The signing key comes before the database, so a start it stops has changed nothing there and its reason is in the
	// first lines of the log. A run of the migrations alone signs nothing and has no key mounted.
	var jwtMgr *security.JWTManager
	if !cfg.MigrateOnly {
		var err error
		if jwtMgr, err = security.NewJWTManager(cfg.KeyDir, cfg.JWTIssuer, cfg.JWTAudience, cfg.JWTExpiresMinutes, cfg.CookieSecure); err != nil {
			slog.Error("failed to initialize JWT manager", "error", err)
			os.Exit(1)
		}
		slog.Info("JWT keys loaded")
	}

	// Database
	dbURL := cfg.DatabaseURLForPgx()
	sessionLimits := dbsession.FromEnv()
	poolCfg, err := newPoolConfig(dbURL, sessionLimits)
	if err != nil {
		slog.Error("failed to parse database URL", "error", err)
		os.Exit(1)
	}
	slog.Info("database session limits", "statement_timeout", sessionLimits.StatementTimeout,
		"lock_timeout", sessionLimits.LockTimeout, "idle_in_transaction_session_timeout", sessionLimits.IdleInTransaction)

	// SIGINT/SIGTERM cancels ctx: the background workers stop and give back their connections (the audit sinks
	// hold one for their leader lock; a retention run's lock has a connection of its own, closed within 5 s), so
	// pool.Close returns instead of waiting out the pod's grace period.
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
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

	// Schema: auth-service owns the migrations (services/pkg/dbmigrate).
	// MIGRATE_ONLY=true runs them and exits (the chart's hook Job). Otherwise
	// MIGRATIONS_MODE=startup applies pending migrations here, and =job only
	// waits for the version this build needs because a Job already ran them.
	if cfg.MigrateOnly {
		v, err := migrate(ctx, dbURL, sessionLimits)
		if err != nil {
			slog.Error("migrations failed", "error", err)
			os.Exit(1)
		}
		slog.Info("migrations applied", "version", v)
		return
	}
	if cfg.MigrationsMode == "job" {
		if err := waitForSchema(ctx, pool, schemaBootWait); err != nil {
			slog.Error("database schema not ready", "error", err)
			os.Exit(1)
		}
	} else {
		v, err := migrate(ctx, dbURL, sessionLimits)
		if err != nil {
			slog.Error("migrations failed", "error", err)
			os.Exit(1)
		}
		slog.Info("database schema at version", "version", v)
	}

	repo := repository.New(pool)
	// Shared audit store; its table comes from the migrations above.
	pgAudit := audit.NewPostgresStore(pool, audit.ServiceAuth)
	auditStore := audit.Guard(audit.WithStdout(pgAudit, audit.StdoutEnabled()), pgAudit, audit.FailClosedEnabled())
	slog.Info("audit writer ready", "stdout", audit.StdoutEnabled(), "fail_closed", audit.FailClosedEnabled())

	// Audit sinks: copies of the audit rows to S3 / webhooks / mail / a file,
	// sent by one replica (advisory lock) from each sink's cursor. A bad sinks
	// file stops the service — a silently missing archive is worse.
	sinksCfg, err := auditsink.LoadFile(cfg.AuditSinksFile, cfg.AuditSinkSecretsDir)
	if err != nil {
		slog.Error("invalid audit sinks configuration", "error", err)
		os.Exit(1)
	}
	sinkStore := auditsink.PG{Pool: pool}
	sinks, err := auditsink.New(sinksCfg, sinkStore, sinkStore)
	if err != nil {
		slog.Error("audit sinks", "error", err)
		os.Exit(1)
	}
	if names := sinks.Names(); len(names) > 0 {
		slog.Info("audit sinks configured", "sinks", names)
		go sinks.Run(ctx)
	}

	// Data retention: delete rows past their window, once now and then daily, one
	// replica at a time (advisory lock); every run is audited as
	// admin.retention.purge. With all three windows 0 nothing runs; by default
	// only the audit window is 0. session-service purges the AI chats
	// (RETENTION_CHAT_DAYS).
	retentionCfg := retention.Config{AuditDays: cfg.RetentionAuditDays, ReviewDays: cfg.RetentionReviewDays, InvestigationDays: cfg.RetentionInvestigationDays}
	if err := retentionCfg.Validate(); err != nil {
		slog.Error("invalid retention configuration", "error", err)
		os.Exit(1)
	}
	retentionStopped := make(chan struct{})
	if !retentionCfg.Enabled() {
		close(retentionStopped)
	} else {
		slog.Info("retention enabled", "audit_days", retentionCfg.AuditDays,
			"review_days", retentionCfg.ReviewDays, "investigation_days", retentionCfg.InvestigationDays)
		purger := retention.Purger{Pool: pool, Cfg: retentionCfg, Audit: auditStore}
		if names := sinks.Names(); len(names) > 0 {
			purger.AuditFloor = func(ctx context.Context) (int64, error) { return auditsink.Floor(ctx, pool, names) }
		}
		go func() {
			defer close(retentionStopped)
			retention.Run(ctx, purger, retention.PGLock{Pool: pool}, 24*time.Hour)
		}()
	}

	// Temporary grants from approved access requests end on time: restore the
	// previous role, close the request, revoke the tokens, audit as system.
	// Runs whether or not requests are enabled so earlier grants still end.
	sweepEvery := time.Duration(cfg.AccessRequests.SweepSec) * time.Second
	if sweepEvery <= 0 {
		sweepEvery = time.Minute
	}
	go accessrequests.Run(ctx, accessrequests.Sweeper{Store: repo, Audit: auditStore}, sweepEvery)
	if cfg.AccessRequests.Enabled {
		slog.Info("access requests enabled", "max_hours", cfg.AccessRequests.MaxHours, "roles", cfg.AccessRequests.Roles)
	}
	if cfg.AccessReview.Enabled {
		slog.Info("access review enabled", "dormant_days", cfg.AccessReview.DormantDays, "interval_days", cfg.AccessReview.IntervalDays)
	}
	// Signed-out sign-ins stop mattering once every token of them has expired.
	go signins.Run(ctx, signins.Cleaner{Store: repo, Keep: signins.KeepFor(time.Duration(cfg.JWTExpiresMinutes) * time.Minute),
		CountKeep: signins.KeepCountsFor(time.Duration(cfg.SessionAbsoluteHours)*time.Hour, time.Duration(cfg.JWTExpiresMinutes)*time.Minute)}, 10*time.Minute)
	// Dormant accounts: lock accounts with no activity for Days, every
	// SweepHours. The handler's "sweep now" uses the same sweeper.
	dormantSweeper := dormant.Sweeper{Store: repo, Audit: auditStore, Days: cfg.DormantAccounts.Days, ExemptAdmins: cfg.DormantAccounts.ExemptAdmins}
	if cfg.DormantAccounts.Enabled {
		slog.Info("dormant accounts enabled", "days", cfg.DormantAccounts.Days, "sweep_hours", cfg.DormantAccounts.SweepHours, "exempt_admins", cfg.DormantAccounts.ExemptAdmins)
		go dormant.Run(ctx, dormantSweeper, time.Duration(cfg.DormantAccounts.SweepHours)*time.Hour)
	}

	// Audit log integrity: seal new audit rows into the hash chain every
	// SealSeconds and, with an anchor sink, write the chain head there every
	// AnchorHours. The handler's status / verify / "anchor now" share the store.
	if err := cfg.AuditIntegrity.Validate(); err != nil {
		slog.Error("invalid audit integrity configuration", "error", err)
		os.Exit(1)
	}
	var auditChain *handler.AuditChain
	var chainSealer *auditchain.Sealer
	var chainAnchorer *auditchain.Anchorer
	if cfg.AuditIntegrity.Enabled {
		chainStore := auditchain.PG{Pool: pool}
		chainSealer = &auditchain.Sealer{Store: chainStore}
		auditChain = &handler.AuditChain{Store: chainStore, Verifier: auditchain.Verifier{Store: chainStore}}
		if name := cfg.AuditIntegrity.AnchorSink; name != "" {
			objects, ok := sinks.ObjectStore(name)
			if !ok {
				slog.Error("audit integrity: the anchor sink is not an s3 sink in the sinks file", "sink", name)
				os.Exit(1)
			}
			chainAnchorer = &auditchain.Anchorer{Store: chainStore, Objects: objects, Sink: name, Audit: auditStore}
			auditChain.Verifier.Objects = objects
			auditChain.Anchorer = chainAnchorer
			go chainAnchorer.Run(ctx, time.Duration(cfg.AuditIntegrity.AnchorHours)*time.Hour)
		}
		go chainSealer.Run(ctx, time.Duration(cfg.AuditIntegrity.SealSeconds)*time.Second)
		slog.Info("audit integrity enabled", "seal_seconds", cfg.AuditIntegrity.SealSeconds, "anchor_sink", cfg.AuditIntegrity.AnchorSink, "anchor_hours", cfg.AuditIntegrity.AnchorHours)
	}

	// Seed system roles and migrate auth_users.role → role_id
	if err := repo.SeedSystemRoles(ctx); err != nil {
		slog.Error("failed to seed system roles", "error", err)
		os.Exit(1)
	}
	slog.Info("system roles seeded")
	removed, err := repo.RemoveRenamedToolPermissions(ctx)
	if err != nil {
		slog.Error("failed to remove renamed tool permissions", "error", err)
		os.Exit(1)
	}
	if len(removed) > 0 {
		slog.Info("removed renamed tool permissions from roles", "roles", removed)
	}
	warnRoleSettings(ctx, repo, cfg)
	warnAddonClusters(ctx, repo, cfg)

	// Bootstrap default users
	bootstrapUsers(ctx, repo, auditStore, cfg)
	if cfg.BootstrapDemoUsers {
		if ids, err := repo.ListClusterIDs(ctx); err != nil {
			slog.Warn("demo accounts: list clusters", "error", err)
		} else {
			grantDemoClusterRoles(ctx, repo, cfg, ids)
		}
	}

	// The built-in admin turned off: end what it holds and watch that another admin can get in (admin_switch.go).
	if rule := handler.AdminRule(cfg); rule != nil {
		watch := &adminOffWatch{store: repo, rule: *rule, log: slog.Default(), passwordOff: cfg.PasswordLogin == "off"}
		if err := watch.start(ctx); err != nil {
			slog.Error("admin.enabled is false and the built-in admin's tokens could not be ended", "error", err)
			os.Exit(1)
		}
		go watch.run(ctx, adminOffEvery)
	}

	// Auth middleware (validates tokens using local public key, no JWKS fetch needed)
	// A sign-in token that holds none of its grants (auth.GrantsByLookupClaim) is granted what the handler reads for it;
	// the handler is made below.
	var handlerGrants security.GrantsLookup
	signInGrants := security.CachedGrants(func(ctx context.Context, userID, akid string, tv int) (auth.TokenGrants, error) {
		return handlerGrants(ctx, userID, akid, tv)
	}, security.GrantsCacheTTL)
	authMiddleware := security.AuthMiddleware(jwtMgr, repo.SessionStateFor, cfg.AuthCookieName, signInGrants)
	clusterListAuth := security.InvestigatorReadMiddleware(jwtMgr, repo.SessionStateFor, cfg.AuthCookieName, cfg.AlertInvestigationEnabled, signInGrants)

	// Cluster registry: per-cluster kubeconfigs are stored as Secrets (k8s) or
	// files (docker) and read at request time, so registering a cluster never
	// requires a rollout (00-COMMON §2-4). The store is both reader (registry
	// Get) and writer (cluster CRUD / Setup).
	var secretStore cluster.SecretStore
	if cfg.DeploymentMode == "docker" {
		secretStore = cluster.NewFilesystemSecretStore(cfg.KubeconfigDir)
	} else if selfCfg, scErr := rest.InClusterConfig(); scErr == nil {
		if selfClient, scErr := kubernetes.NewForConfig(selfCfg); scErr == nil {
			secretStore = cluster.NewK8sSecretStore(selfClient, cfg.PodNamespace)
		} else {
			slog.Warn("cluster: self clientset for secret store failed", "err", scErr)
		}
	} else {
		slog.Warn("cluster: not in-cluster, kubeconfig secret store disabled (registration unavailable)", "err", scErr)
	}
	registry := cluster.NewPostgresRegistry(pool, secretStore)
	startClusterStores(ctx, registry, cfg.ClusterStoresMaxPerSignal)

	// Handlers
	authHandler := handler.NewAuthHandler(repo, jwtMgr, cfg, auditStore)
	handlerGrants = func(ctx context.Context, userID, akid string, _ int) (auth.TokenGrants, error) {
		return authHandler.TokenGrants(ctx, userID, akid)
	}
	if cfg.OAuth.Enabled {
		authHandler.SetOAuth(handler.OAuthServiceFor(repo, cfg.OAuth.Issuer, cfg.OAuth.WriteTools))
		go authHandler.RunOAuthSweep(ctx)
	}
	authHandler.SetDormantSweeper(&dormantSweeper)
	authHandler.SetAuditChain(auditChain)
	if gg := cfg.OIDC.GoogleGroups; cfg.OIDC.Enabled && gg.Enabled {
		lookup, err := googlegroups.New(gg.CredentialsFile, gg.Domain)
		if err != nil {
			slog.Error("google group lookup", "error", err)
			os.Exit(1)
		}
		authHandler.SetGoogleGroups(lookup)
		slog.Info("google group lookup on", "domain", gg.Domain)
	}
	roleHandler := handler.NewRoleHandler(repo, auditStore, cfg.ImpersonationCustomRoles)
	roleHandler.SetSignInSettings(cfg)
	setupHandler := handler.NewSetupHandler(cfg, registry, secretStore, auditStore)
	clustersHandler := handler.NewClustersHandler(registry, secretStore, auditStore, cfg)
	setupHandler.SetRegisterCodesReady(clustersHandler.RegisterCodesReady)
	if err := cfg.ClusterRegisterCodes.Validate(); err != nil {
		slog.Error("invalid configuration", "error", err)
		os.Exit(1)
	}
	clustersHandler.Stopping = ctx
	// The codes of the command-line registration (auth.clusterRegisterCodes). The sweep of the kubeconfig secrets of
	// expired codes runs whatever the switch says, so a switch turned off leaves none behind; it takes no lock.
	codeStore := registercode.PG{DB: pool}
	if cfg.ClusterRegisterCodes.Enabled {
		clustersHandler.SetRegisterCodes(codeStore)
		slog.Info("cluster register codes on", "ttl_minutes", cfg.ClusterRegisterCodes.TTLMinutes)
	}
	if secretStore != nil {
		go retention.RunRegisterCodes(ctx, retention.RegisterCodeSweep{Store: codeStore, Secrets: secretStore}, retention.RegisterCodeEvery)
	}
	if cfg.BootstrapDemoUsers {
		clustersHandler.OnRegistered = func(ctx context.Context, id string) { grantDemoClusterRoles(ctx, repo, cfg, []string{id}) }
	}
	healthHandler := handler.NewHealthHandler(pool)
	// Readiness: from serving until SIGTERM. The database stays out of it (a shared database down would take every
	// replica out at once); /health says whether it answers.
	ready := probe.New()

	// Router
	r := chi.NewRouter()
	r.Use(chimw.RequestID)
	r.Use(audit.RealIP) // gateway-set X-Real-IP only (not chi's: it also trusts client-settable headers)
	r.Use(chimw.Recoverer)
	r.Use(chimw.Timeout(30 * time.Second))
	r.Use(limits.MaxBody(int64(cfg.MaxRequestBodyBytes)))
	// Console metrics (services/pkg/metrics): request count / duration /
	// in-flight by route pattern, served at /metrics on this port.
	m := metrics.New("auth")
	m.Route = metrics.ChiRoute
	m.DBPool(func() metrics.PoolStat { return pool.Stat() })
	m.Registry.MustRegister(sinks.Collector())
	if chainSealer != nil {
		m.Registry.MustRegister(auditchain.Collector(chainSealer, chainAnchorer))
	}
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

	// Health (no auth)
	if authHandler.OAuthEnabled() {
		r.Get("/.well-known/oauth-authorization-server", authHandler.OAuthMetadata)
	}
	r.Get("/", healthHandler.Root)
	r.Get("/health", healthHandler.Health)
	r.Get("/livez", ready.Live)
	r.Get("/readyz", ready.Ready)
	r.Get("/metrics", m.Handler().ServeHTTP)

	// Auth API
	r.Route("/api/v1/auth", func(r chi.Router) {
		publicAuthRoutes(r, authHandler, setupHandler, cfg.InternalAPIToken)

		// Protected endpoints
		r.Group(func(r chi.Router) {
			r.Use(authMiddleware)
			r.Use(handler.AdminWritesGate(auditStore))
			protectedAuthRoutes(r, authHandler, roleHandler, setupHandler, auditStore)
		})
	})

	topLevelRoutes(r, authMiddleware, clusterListAuth, authHandler, clustersHandler, setupHandler, auditStore)

	// Server
	addr := fmt.Sprintf("0.0.0.0:%d", cfg.Port)
	srv := &http.Server{
		Addr:         addr,
		Handler:      r,
		ReadTimeout:  15 * time.Second,
		WriteTimeout: 30 * time.Second,
		IdleTimeout:  60 * time.Second,
	}

	go func() {
		slog.Info("server listening", "addr", addr)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			slog.Error("server error", "error", err)
			os.Exit(1)
		}
	}()

	<-ctx.Done()

	slog.Info("shutting down server...")
	ready.Leave()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), serverShutdownWait)
	defer cancel()
	srv.Shutdown(shutdownCtx)
	// A retention run the signal stopped part way writes its row before the pool closes.
	select {
	case <-retentionStopped:
	case <-shutdownCtx.Done():
	}
	slog.Info("server stopped")
}

// serverShutdownWait lets the requests in flight finish inside the 30 s the chart's grace period leaves after its
// preStop wait, with room for the pool to close after it.
const serverShutdownWait = 20 * time.Second

// bootstrapNameError refuses a start-up account whose address cannot be a Kubernetes user name; it names the setting
// that holds it (name is "admin", "read" or "write"). An account that exists keeps its name and is not asked.
func bootstrapNameError(name, email string) error {
	if err := handler.CheckAccountName(email); err != nil {
		return fmt.Errorf("DEFAULT_%s_EMAIL: %w", strings.ToUpper(name), err)
	}
	return nil
}

// bootstrapUsers creates the built-in admin account, and the demo accounts with BOOTSTRAP_DEMO_USERS, when missing;
// an account already there is left as it is. The admin account made here gets a temporary password when
// DEFAULT_ADMIN_CHANGE_AT_FIRST_SIGN_IN is on and a user.account.provision row as system; the demo accounts, for local
// development only, get neither.
func bootstrapUsers(ctx context.Context, repo *repository.Repository, auditStore audit.Writer, cfg config.Config) {
	if cfg.DefaultAdminPassword == "change-me-do-not-use-in-prod" {
		// Outside DEBUG the service does not start with a guessable admin
		// password: the Helm chart generates one and install-docker.sh writes
		// one into .env, so hitting this means the value was lost or removed.
		if !cfg.Debug {
			slog.Error("DEFAULT_ADMIN_PASSWORD is the built-in placeholder; refusing to start outside DEBUG — set a strong value (the Helm chart generates one)")
			os.Exit(1)
		}
		slog.Warn("DEFAULT_ADMIN_PASSWORD is the built-in placeholder; set a strong value (the Helm chart generates one)")
	}
	users := []struct {
		email, password, roleName, name string
	}{
		{cfg.DefaultAdminEmail, cfg.DefaultAdminPassword, "Admin", "admin"},
	}
	// Demo read/write accounts exist only for local development.
	if cfg.BootstrapDemoUsers {
		users = append(users,
			// Member accounts: access is per cluster (grantDemoClusterRoles) — a global
			// Read/Write is folded into Member at boot (SeedSystemRoles) and grants nothing.
			struct{ email, password, roleName, name string }{cfg.DefaultReadEmail, cfg.DefaultReadPassword, "Member", "read"},
			struct{ email, password, roleName, name string }{cfg.DefaultWriteEmail, cfg.DefaultWritePassword, "Member", "write"},
		)
	}

	for _, u := range users {
		existing, _ := repo.GetUserByEmail(ctx, u.email)
		if u.email == cfg.DefaultAdminEmail {
			warnWeakAdminPassword(slog.Default(), cfg, existing)
		}
		if existing != nil {
			continue
		}
		if err := bootstrapNameError(u.name, u.email); err != nil {
			slog.Error("refusing to start: "+err.Error(), "email", u.email)
			os.Exit(1)
		}

		role, err := repo.GetRoleByName(ctx, u.roleName)
		if err != nil || role == nil {
			slog.Error("failed to find role for bootstrap user", "email", u.email, "role", u.roleName)
			continue
		}

		hash, err := security.HashPassword(u.password, cfg.PasswordHashIterations)
		if err != nil {
			slog.Error("failed to hash bootstrap password", "email", u.email, "error", err)
			continue
		}

		now := time.Now().UTC()
		user := &model.User{
			ID:           uuid.New().String(),
			Name:         u.name,
			Email:        u.email,
			RoleID:       role.ID,
			RoleName:     role.Name,
			PasswordHash: hash,
			CreatedAt:    now,
			UpdatedAt:    now,
		}
		builtin := u.email == cfg.DefaultAdminEmail
		if builtin && cfg.ChangeAtFirstSignIn() {
			user.SetTemporary(now)
		}

		err = repo.CreateUser(ctx, user)
		// Two pods of a first install both try: the one that lost made nothing and records nothing.
		var taken *pgconn.PgError
		if builtin && !(errors.As(err, &taken) && taken.Code == "23505") {
			recordBootstrapAdmin(ctx, auditStore, user, err)
		}
		if err != nil {
			slog.Error("failed to create bootstrap user", "email", u.email, "error", err)
		} else {
			slog.Info("bootstrap user created", "email", u.email, "role", u.roleName)
		}
	}
}

// recordBootstrapAdmin writes the first start's row for the built-in admin account. Best-effort: the start goes on
// without it.
func recordBootstrapAdmin(ctx context.Context, auditStore audit.Writer, user *model.User, createErr error) {
	rec := audit.Record{Service: audit.ServiceAuth, Action: "user.account.provision", ActorUserID: "system", ActorEmail: "bootstrap",
		TargetType: "user", TargetID: user.ID, TargetEmail: user.Email, Result: audit.ResultSuccess}
	rec.After, _ = json.Marshal(map[string]any{"method": "bootstrap", "role": user.RoleName, "must_change": user.TemporaryPassword()})
	if createErr != nil {
		rec.Result, rec.Error = audit.ResultFailure, createErr.Error()
	}
	if _, err := auditStore.Write(ctx, rec); err != nil {
		slog.Warn("bootstrap admin: the audit row was not written", "email", user.Email, "error", err)
	}
}

// grantDemoClusterRoles gives the dev demo accounts their role on each cluster
// (read → Read, write → Write) where they have none yet; an admin's change is
// left alone. Runs at boot for the clusters already registered and after each
// registration (BOOTSTRAP_DEMO_USERS only).
func grantDemoClusterRoles(ctx context.Context, repo *repository.Repository, cfg config.Config, clusterIDs []string) {
	for _, d := range []struct{ email, role string }{{cfg.DefaultReadEmail, "Read"}, {cfg.DefaultWriteEmail, "Write"}} {
		user, err := repo.GetUserByEmail(ctx, d.email)
		if err != nil || user == nil {
			continue
		}
		role, err := repo.GetRoleByName(ctx, d.role)
		if err != nil || role == nil {
			continue
		}
		have, err := repo.ListUserClusterRoleNames(ctx, user.ID)
		if err != nil {
			slog.Warn("demo accounts: read grants", "email", d.email, "error", err)
			continue
		}
		for _, id := range clusterIDs {
			if _, ok := have[id]; ok {
				continue
			}
			if _, err := repo.SetUserClusterRole(ctx, user.ID, id, role.ID, nil); err != nil {
				slog.Warn("demo accounts: grant", "email", d.email, "cluster", id, "error", err)
				continue
			}
			slog.Info("demo accounts: granted", "email", d.email, "cluster", id, "role", d.role)
		}
	}
}
