package main

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"slices"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	chimiddleware "github.com/go-chi/chi/v5/middleware"
	"github.com/go-chi/cors"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/redis/go-redis/v9"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alerts"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/anomaly"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/clustersync"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/drain"
	nodedrains "github.com/junginho0901/kubeast/services/k8s-service-go/internal/drains"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/hygiene"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logfiles"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/netflows"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/nfm"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/nodeshells"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/recording"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/routes"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sessioncheck"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/streamcap"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/tracing"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/ws"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
	"github.com/junginho0901/kubeast/services/pkg/dbsession"
	"github.com/junginho0901/kubeast/services/pkg/internalauth"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/limits"
	"github.com/junginho0901/kubeast/services/pkg/logger"
	"github.com/junginho0901/kubeast/services/pkg/memlimit"
	"github.com/junginho0901/kubeast/services/pkg/metrics"
	"github.com/junginho0901/kubeast/services/pkg/pglock"
	"github.com/junginho0901/kubeast/services/pkg/probe"
	"github.com/junginho0901/kubeast/services/pkg/turnlock"
)

// streamCloseWait is how long the drain waits, after the wait, for the cut terminals to say so and hang their shells up
// (shellHangup's keys and grace, the audit row).
const streamCloseWait = 5 * time.Second

// k8sMemoryLimitShare is the Go collector's share of the container's limit, the rest left for the kernel's memory for
// this server's sockets: at 90 %, 500 people at once took the pod to 509.9 MiB of 512 Mi with the Go side at 451.4.
const k8sMemoryLimitShare = 0.85

func main() {
	// Load configuration
	cfg := config.Load()

	// Setup structured logger
	logger.Setup(cfg.AppName, cfg.Debug)

	// One image, five roles (SERVER_ROLE): all (the default), api, stream, query, alert-engine. A value it does not
	// know stops it.
	role, roleErr := config.ParseRole(cfg.ServerRole)
	if roleErr != nil {
		slog.Error("invalid server role", "err", roleErr)
		os.Exit(1)
	}
	slog.Info("starting k8s-service-go", "port", cfg.Port, "debug", cfg.Debug, "role", role)
	memlimit.SetShare(k8sMemoryLimitShare, 0)

	// The /internal routes (kubeconfig for tool-server, validate/invalidate for
	// auth-service) need the shared service token; without one they answer 503
	// and, outside DEBUG, the service does not start at all. A query server
	// serves none of them and is given no token (the chart leaves it out).
	if role == config.RoleQuery {
		cfg.InternalAPIToken = ""
	} else if cfg.InternalAPIToken == "" {
		if !cfg.Debug {
			slog.Error("INTERNAL_API_TOKEN is not set; refusing to start outside DEBUG (the Helm chart generates one)")
			os.Exit(1)
		}
		slog.Warn("INTERNAL_API_TOKEN is not set; /internal routes will answer 503")
	}
	// One set, in DEBUG too, is 32 bytes or more.
	if err := internalauth.CheckSecretLength(internalauth.Env, cfg.InternalAPIToken); err != nil {
		slog.Error("invalid INTERNAL_API_TOKEN", "error", err)
		os.Exit(1)
	}

	// Init Redis cache. One whose Redis did not answer is in memory until Redis answers (asked every 5 s).
	redisCache := cache.NewWithUser(cfg.RedisHost, cfg.RedisPort, cfg.RedisDB, cfg.RedisUsername, cfg.RedisPassword)
	cacheCtx, cacheCancel := context.WithCancel(context.Background())
	defer cacheCancel()
	go redisCache.Reconnect(cacheCtx, 5*time.Second)

	// Shared Postgres pool: the audit log and the cluster registry.
	bootCtx, bootCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer bootCancel()
	sessionLimits := dbsession.FromEnv()
	pgCfg, pgErr := newPoolConfig(cfg.DatabaseURLForPgx(), sessionLimits)
	if pgErr != nil {
		slog.Error("failed to parse database URL", "error", pgErr)
		os.Exit(1)
	}
	slog.Info("database session limits", "statement_timeout", sessionLimits.StatementTimeout,
		"lock_timeout", sessionLimits.LockTimeout, "idle_in_transaction_session_timeout", sessionLimits.IdleInTransaction)
	pgPool, pgErr := pgxpool.NewWithConfig(bootCtx, pgCfg)
	if pgErr != nil {
		slog.Error("failed to create postgres pool", "error", pgErr)
		os.Exit(1)
	}
	defer pgPool.Close()

	// The audit database is a start-up requirement: wait for it (bounded by
	// AUDIT_DB_WAIT_SEC) and exit when it does not come — a restarting pod is
	// visible, a process writing audit rows to its log only is not. The schema
	// is owned by auth-service (services/pkg/dbmigrate); the audit table must be
	// at the version this build expects.
	bootWait := audit.BootWait()
	waitCtx, waitCancel := context.WithTimeout(context.Background(), bootWait)
	if err := audit.WaitReady(waitCtx, pgPool, 2*time.Second); err != nil {
		slog.Error("audit: database unavailable at boot, exiting", "waited", bootWait, "error", err)
		os.Exit(1)
	}
	if err := dbmigrate.WaitFor(waitCtx, pgPool, dbmigrate.Required, bootWait); err != nil {
		slog.Error("audit: database schema not ready, exiting", "waited", bootWait, "error", err)
		os.Exit(1)
	}
	waitCancel()
	pgStore := audit.NewPostgresStore(pgPool, audit.ServiceK8s)
	auditStore := audit.Guard(audit.WithStdout(pgStore, audit.StdoutEnabled()), pgStore, audit.FailClosedEnabled())
	slog.Info("audit: Postgres writer ready", "stdout", audit.StdoutEnabled(), "fail_closed", auditStore.FailClosed())

	// Cluster registry: per-cluster kubeconfigs are read at request time (no
	// rollout on registration). In k8s mode they live in Secrets read via the
	// in-cluster ServiceAccount; in docker mode they are files on disk.
	var secretStore cluster.SecretReader
	if cfg.DeploymentMode == "docker" {
		secretStore = cluster.NewFilesystemSecretStore(cfg.KubeconfigDir)
	} else if selfCfg, scErr := rest.InClusterConfig(); scErr == nil {
		if selfClient, scErr := kubernetes.NewForConfig(selfCfg); scErr == nil {
			secretStore = cluster.NewK8sSecretStore(selfClient, cfg.PodNamespace)
		} else {
			slog.Warn("cluster: self clientset for secret store failed", "err", scErr)
		}
	}
	registry := cluster.NewPostgresRegistry(pgPool, secretStore)

	// Before any cluster client is made: only this process may send the alert engine's identity, and nothing else.
	if role == config.RoleAlertEngine {
		if why := engineStartRefusal(cfg); why != "" {
			slog.Error(why)
			os.Exit(1)
		}
		auth.SetAlertEngineProcess(true)
	}

	shareLimits := sharedWatchLimits(cfg)
	// Init Kubernetes service (cluster-aware; starts even if unconfigured).
	startCtx, startCancel := context.WithTimeout(context.Background(), 10*time.Second)
	k8sSvc, err := k8s.NewService(startCtx, registry, cfg.KubeconfigWatch, redisCache, k8s.ServiceOptions{
		MaxClusters:        cfg.MaxClusters,
		Gitops:             cfg.Gitops,
		QueryCacheTTL:      time.Duration(cfg.QueryCacheTTLSec) * time.Second,
		RateLimitQPS:       cfg.RateLimitQPS,
		RateLimitBurst:     cfg.RateLimitBurst,
		ClientQPS:          cfg.ClientQPS,
		ClientBurst:        cfg.ClientBurst,
		ReviewQPS:          cfg.ReviewQPS,
		ReviewBurst:        cfg.ReviewBurst,
		BreakerFails:       cfg.BreakerConsecutiveFails,
		BreakerOpen:        time.Duration(cfg.BreakerOpenSec) * time.Second,
		ClusterHeaderWait:  time.Duration(cfg.ClusterHeaderWaitSec) * time.Second,
		Impersonation:      cfg.ImpersonationEnabled,
		ExecCommands:       cfg.KubeconfigExecCommands,
		InstallNamespace:   cfg.PodNamespace,
		NodeShellNamespace: cfg.NodeShellNamespace,
		NoInformers:        !role.ServesAPI(),

		SharedReadChecks:        cfg.SharedReadChecks,
		SharedReadChecksExclude: cfg.SharedReadChecksExclude,
		SharedNodeFeed:          shareLimits.Nodes && role.ServesAPI(),
		SharedNamespaceFeed:     shareLimits.ClusterScoped && role.ServesAPI(),
	})
	startCancel()
	if err != nil {
		slog.Error("failed to initialize k8s service", "err", err)
		os.Exit(1)
	}
	// A cluster changed in the registry is dropped on every replica (internal/clustersync): each reads the clusters'
	// config_version every 5 s, and with Redis the replica auth-service tells notifies the others at once.
	changes := clustersync.New(registry, clusterNotices(cfg))
	k8sSvc.SetChangeNotifier(changes)
	syncCtx, syncCancel := context.WithCancel(context.Background())
	defer syncCancel()
	go changes.Run(syncCtx, k8sSvc)
	if role == config.RoleAlertEngine {
		runAlertEngine(cfg, k8sSvc, registry, pgPool, auditStore)
		return
	}
	// Init JWT validator
	jwtValidator := auth.NewJWTValidator(auth.JWKSConfig{
		JWKSURL:         cfg.AuthJWKSURL,
		Issuer:          cfg.JWTIssuer,
		Audience:        cfg.JWTAudience,
		TokenVersionURL: cfg.AuthTokenVersionURL,
	})

	// Periodic cluster health checker (step 15): keeps in-memory reachability +
	// clusters.health_status fresh so fail-fast + the picker reflect down clusters.
	// A stream server leaves it to the API server: one writer of clusters.health_status.
	if role.ServesAPI() && cfg.HealthcheckIntervalSec > 0 {
		hcCtx, hcCancel := context.WithCancel(context.Background())
		defer hcCancel()
		hc := k8s.NewHealthChecker(k8sSvc, registry, time.Duration(cfg.HealthcheckIntervalSec)*time.Second)
		// Every replica probes for its own breaker; the one holding this lock writes the column.
		healthLock := pglock.New(pgPool, healthStatusLockKey)
		defer healthLock.Close()
		hc.WriteStatusWhen(healthLock)
		go hc.Run(hcCtx)
	}

	// Init handler
	h := handler.New(k8sSvc, cfg, auditStore)
	h.SetHygieneStore(hygiene.NewStore(pgPool))
	// Readiness: not from SIGTERM on, when open terminals, watches and followed logs are told to connect again. The
	// database stays out of it: lists and reads go on while the audit store is down (writes answer 503; while auth-service
	// cannot read it within 2 s, a request's token check waits up to 2 s and is judged on the pod's last answer until
	// that answer is 5 minutes old — audit-log-plan D4), and a shared database would take every replica out of the
	// Service at once.
	ready := probe.New()
	h.SetLeaving(ready)

	// Log files view (off unless LOG_FILES_ENABLED): a bad path pattern stops
	// the service instead of widening what can be read.
	if cfg.LogFilesEnabled {
		patterns, err := logfiles.Parse(cfg.LogFilesPaths)
		if err != nil {
			slog.Error("invalid log files configuration", "err", err)
			os.Exit(1)
		}
		h.SetLogFilePatterns(patterns)
		slog.Info("log files view enabled", "paths", patterns.List(), "namespaces", cfg.LogFilesNamespaces, "max_lines", cfg.LogFilesMaxLines)
	}

	// Trace links (off unless TRACING_ENABLED): a template that is not an
	// http(s) URL stops the service.
	trCfg := tracing.LoadConfig()
	if trCfg.Enabled {
		if err := trCfg.Validate(); err != nil {
			slog.Error("invalid tracing configuration", "err", err)
			os.Exit(1)
		}
		h.SetTracing(trCfg)
		slog.Info("trace links enabled", "trace_url", trCfg.TraceURL != "", "search_url", trCfg.SearchURL != "", "labels", trCfg.Labels)
	}

	// Log store search (off unless LOG_SEARCH_ENABLED): a configuration that
	// could not keep searches to one cluster stops the service.
	if lsCfg := logsearch.LoadConfig(); lsCfg.Enabled {
		if trCfg.Enabled {
			lsCfg.TraceID = trCfg.TraceID
			lsCfg.TraceLabels = trCfg.Labels
		}
		searcher, err := logsearch.New(lsCfg)
		if err != nil {
			slog.Error("invalid log search configuration", "err", err)
			os.Exit(1)
		}
		// A cluster may name its own store in its registration (before the
		// deployment-wide one).
		searcher.OwnStore = k8sSvc.LogStore
		searcher.OwnStoreClusters = k8sSvc.LogStoreClusters
		searcher.OwnStores = k8sSvc.LogStores
		searcher.Names = k8sSvc.LogNames
		searcher.NamesUnreadable = k8sSvc.NamesUnreadable
		searcher.StoresUnlisted = k8sSvc.StoresUnlisted
		k8sSvc.AttachSharedRefusal(searcher)
		// A store that is a Service in its cluster is read through that
		// cluster's API server as the person searching.
		searcher.ProxyClient = k8sSvc.LogStoreProxyClient
		searcher.ProxyAllowed = k8sSvc.MayProxyService
		// features.logSearch.service: a Loki Service in every cluster that names no store.
		searcher.Clusters = k8sSvc.LogStoreAllClusters
		h.SetLogSearch(searcher)
		slog.Info("log search enabled", "backend", lsCfg.Backend, "clusters", lsCfg.ClusterIDs(), "service", lsCfg.Service, "max_range", lsCfg.MaxRange.String(), "max_lines", lsCfg.MaxLines)
	}

	// Trace store reads for the AI's traces_* tools (off unless
	// TRACE_STORE_ENABLED): a configuration that could not keep reads to one
	// cluster stops the service.
	if tsCfg := traces.LoadConfig(); tsCfg.Enabled {
		store, err := traces.New(tsCfg)
		if err != nil {
			slog.Error("invalid trace store configuration", "err", err)
			os.Exit(1)
		}
		// A Jaeger query Service is read through its cluster's API server as
		// the person.
		store.ProxyClient = k8sSvc.LogStoreProxyClient
		store.ProxyAllowed = k8sSvc.MayProxyService
		// A cluster that registered a trace store of its own reads that one.
		store.OwnStore = k8sSvc.TraceStore
		store.OwnStoreClusters = k8sSvc.TraceStoreClusters
		store.OwnStores = k8sSvc.TraceStores
		store.StoresUnlisted = k8sSvc.StoresUnlisted
		store.Names = k8sSvc.TraceNames
		store.NamesUnreadable = k8sSvc.NamesUnreadable
		h.SetTraceStore(store)
		slog.Info("trace store reads enabled", "backend", tsCfg.Backend, "clusters", tsCfg.ClusterIDs(), "max_range", tsCfg.MaxRange.String())
	}

	// Profile store reads for the dashboards module (off unless PROFILE_STORE_ENABLED and the module is on): a
	// configuration that could not keep reads to one cluster stops the service.
	if pfCfg := profiles.LoadConfig(); pfCfg.Enabled {
		store, err := profiles.New(pfCfg)
		if err != nil {
			slog.Error("invalid profile store configuration", "err", err)
			os.Exit(1)
		}
		// A cluster that registered a profile store of its own reads that one.
		store.OwnStores = k8sSvc.ProfileStores
		store.Names = k8sSvc.ProfileNames
		store.NamesUnreadable = k8sSvc.NamesUnreadable
		store.OwnStoreClusters = k8sSvc.ProfileStoreClusters
		h.SetProfileStore(store)
		slog.Info("profile store reads enabled", "clusters", pfCfg.ClusterIDs(), "max_range", pfCfg.MaxRange.String())
	}

	// Network flows from each cluster's Hubble Relay (off unless NETWORK_FLOWS_ENABLED).
	if nfCfg := netflows.LoadConfig(); nfCfg.Enabled {
		if err := nfCfg.Validate(); err != nil {
			slog.Error("invalid network flows configuration", "err", err)
			os.Exit(1)
		}
		store, err := netflows.New(nfCfg)
		if err != nil {
			slog.Error("invalid network flows configuration", "err", err)
			os.Exit(1)
		}
		h.SetNetworkFlows(store)
		slog.Info("network flows enabled", "clusters", nfCfg.ClusterIDs(), "max_range", nfCfg.MaxRange.String(), "max_flows", nfCfg.MaxFlows)
	}

	// Top contributors of each cluster's Network Flow Monitor monitor (off unless NETWORK_FLOW_MONITOR_ENABLED).
	if nfmCfg := nfm.LoadConfig(); nfmCfg.Enabled {
		if err := nfmCfg.Validate(); err != nil {
			slog.Error("invalid network flow monitor configuration", "err", err)
			os.Exit(1)
		}
		store, err := nfm.New(nfmCfg)
		if err != nil {
			slog.Error("invalid network flow monitor configuration", "err", err)
			os.Exit(1)
		}
		h.SetNetworkFlowMonitor(store)
		slog.Info("network flow monitor enabled", "clusters", nfmCfg.ClusterIDs(), "region", nfmCfg.Region, "max_range", nfmCfg.MaxRange.String())
	}

	// Alert store reads for the AI's alerts_list (off unless ALERT_STORE_ENABLED).
	if asCfg := alerts.LoadConfig(); asCfg.Enabled {
		store, err := alerts.New(asCfg)
		if err != nil {
			slog.Error("invalid alert store configuration", "err", err)
			os.Exit(1)
		}
		h.SetAlertStore(store)
		slog.Info("alert store reads enabled", "clusters", asCfg.ClusterIDs(), "cluster_label", asCfg.ClusterLabel)
	}

	// Terminal session recording (off unless SESSION_RECORDING_ENABLED): the
	// output of pod exec / node shell as asciicast, uploaded in parts while
	// the session runs. A bad configuration stops the service.
	recCfg := recording.LoadConfig()
	recorder, err := recording.New(recCfg, pgPool)
	if err != nil {
		slog.Error("invalid session recording configuration", "err", err)
		os.Exit(1)
	}
	h.SetRecorder(recorder)

	// Node drains keep their progress in the shared database, so any replica
	// answers a drain's status and one whose server stopped reads as interrupted.
	// A node drain is an API route: a server without the API runs no tracker.
	var drainTracker *nodedrains.Tracker
	if role.ServesAPI() {
		drainTracker = nodedrains.NewTracker(nodedrains.PG{Pool: pgPool}, auditStore)
		h.SetDrains(drainTracker)
		drainCtx, drainCancel := context.WithCancel(context.Background())
		defer drainCancel()
		go drainTracker.Run(drainCtx)
	}
	// Node shells keep a row per open shell in the shared database, so the pod of a shell whose server was killed is
	// deleted by another server instead of running until its deadline. Node shell off: no heartbeat and no sweep.
	nodeShellPods := nodeshells.PodRemover(func(ctx context.Context) (kubernetes.Interface, error) {
		cs, err := k8sSvc.ClientsetFor(ctx)
		if err != nil {
			return nil, err
		}
		return cs, nil
	})
	shellStore := nodeshells.NewPG(pgPool)
	if shells := nodeShellTracker(cfg.NodeShellEnabled, role, shellStore, nodeShellPods, auditStore,
		time.Duration(cfg.NodeShellTimeoutSec)*time.Second); shells != nil {
		h.SetNodeShells(shells)
		shellCtx, shellCancel := context.WithCancel(context.Background())
		go shells.Run(shellCtx)
		// Deferred after pgPool.Close, so it runs before it: Close waits for every connection, the heartbeat's held one too.
		defer stopNodeShells(shellCancel, shellStore)
	}
	recCtx, recCancel := context.WithCancel(context.Background())
	defer recCancel()
	// Only a server that opens terminals runs the recorder: an API server holds no recording to keep alive, and a row
	// its recovery took from a stopped stream server would end interrupted, the spool volume being the stream server's.
	if recorder.Enabled() && role.ServesStreams() {
		slog.Info("session recording enabled", "storage", recCfg.Storage, "chunk_sec", recCfg.ChunkSeconds, "required", recCfg.Required)
		go recorder.Run(recCtx)
	}

	// Init WebSocket multiplexer
	wsMux := ws.NewMultiplexer(k8sSvc)
	wsMux.MaxSubscriptions = cfg.WSMaxSubscriptions
	wsMux.MaxSubscriptionsPerConn = cfg.WSMaxSubscriptionsPerConn
	wsMux.MaxWatchStarts = cfg.WSWatchStartConcurrency
	wsMux.MaxWatchOpenings = cfg.WSWatchOpeningConcurrency
	wsMux.WatchStreamWindow = cfg.WSWatchStreamWindowKiB << 10
	h.SetWatchLimits(wsMux)
	// Where people are asked as themselves, each cluster's RBAC is watched from the first answer kept about access, so a
	// grant taken away drops the answers kept about it at once, on the default screens and the shared reads alike, and the
	// live lists of those it names are asked again (internal/k8s grant_watch.go). This is the one place that turns it on.
	if cfg.ImpersonationEnabled {
		k8sSvc.EnableGrantWatch()
		k8sSvc.OnGrantsChanged(wsMux.GrantsChanged)
	}
	// The live node lists of a cluster share the overview informer's node watch when the chart turns it on
	// (features.sharedWatch, alpha), with clusterScoped the lists of each other kind of the cluster share one watch as
	// kubeast:cache (the namespaces the overview informer's), and with namespaced the lists of each namespaced kind one
	// per namespace (and one for every namespace): each person is asked as themselves whether they may list and watch
	// the kind there. Only a server that keeps informers serves the lists.
	if limits := shareLimits; limits.Nodes && role.ServesAPI() {
		if !cfg.ImpersonationEnabled {
			slog.Warn("shared live lists need auth.impersonation.enabled; every node list watches as before")
		}
		// What a global admin turns off while the servers run (one row of the shared database), read every 5 s give or
		// take a fifth and at once on another replica's Redis notice.
		store := sharedwatch.PGStore{Pool: pgPool}
		notices := sharedwatch.NewNotices(clusterNotices(cfg))
		reads := make(chan struct{}, 1)
		switches := sharedwatch.NewSync(store, limits, reads)
		switches.OnChange(func(_, _ *sharedwatch.Snapshot) { wsMux.KickSharedHubs() })
		switches.CountReads(ws.CountSwitchRead)
		switchCtx, switchCancel := context.WithCancel(context.Background())
		defer switchCancel()
		go notices.Listen(switchCtx, reads)
		go switches.Run(switchCtx)
		wsMux.Shared = &ws.Shared{Feeds: k8sSvc, Namespaces: k8sSvc, Upstream: k8sSvc, Checks: k8sSvc, Switch: switches, Audit: auditStore}
		h.SetSharedSwitch(sharedwatch.Switcher{Store: store, Sync: switches, Notices: notices})
		if limits.ListReads {
			h.SetSharedListReads(switches)
		}
		// A live list on a hub that asks for them gets its first rows over its socket from the one list read
		// (features.sharedWatch.firstRows, alpha); off, a REQUEST's rows is read as nothing.
		if limits.FirstRows {
			h.SetFirstRows()
			wsMux.Shared.Rows = h.FirstRows()
		}
		slog.Info("shared live lists: node lists share one watch per cluster", "cluster_scoped_kinds", limits.ClusterScoped,
			"namespaced_kinds", limits.Namespaced, "excluded_kinds", limits.ExcludeKinds, "excluded_clusters", limits.ExcludeClusters,
			"list_reads", limits.ListReads, "first_rows", limits.FirstRows, "first_rows_check", limits.FirstRowsCheck)
	}

	// Open terminals, watches and followed logs end when the session behind them stops standing.
	liveSessions := auth.NewLiveSessions(auth.LiveSessionConfig{
		Lookup:           sessioncheck.Lookup(pgPool),
		AbsoluteLifetime: time.Duration(cfg.SessionAbsoluteHours) * time.Hour,
	})
	wsMux.Sessions = liveSessions
	wsMux.Leaving = ready
	h.SetLiveSessions(liveSessions)

	// Open terminals and followed logs, held so a server being replaced ends them in order (STREAM_DRAIN_SECONDS).
	streams := drain.New()
	h.SetDrain(streams)
	if cfg.StreamDrainSeconds >= 0 {
		// The drain warns each terminal and closes it in order; probe.Leave leaves the terminals to it (merge plan S21).
		ready.HandOverTerminals()
	}

	// Console metrics (services/pkg/metrics): HTTP by route pattern, the audit
	// store's readiness and write failures, live watches, open terminals and followed logs, the
	// requests' wait for the client's rate to the clusters, the namespace rankings' checks.
	m := metrics.New("k8s")
	m.Route = metrics.ChiRoute
	if s, ok := any(auditStore).(audit.Statuser); ok {
		m.AuditStore(s)
	}
	m.DBPool(func() metrics.PoolStat { return pgPool.Stat() })
	m.Gauge("kubeast_ws_subscriptions", "Live watches counted against WS_MAX_SUBSCRIPTIONS: the live lists' WebSocket subscriptions across all connections and the Helm releases streams' Secret watches.",
		func() float64 { return float64(wsMux.SubscriptionCount()) })
	m.Registry.MustRegister(ws.WatchWaitCollectors()...)
	m.Registry.MustRegister(ws.OpeningCollectors(wsMux)...)
	m.Registry.MustRegister(ws.SharedCollectors(wsMux)...)
	m.Registry.MustRegister(k8s.ClientWaitCollectors()...)
	m.Registry.MustRegister(k8s.AccessReviewCollectors()...)
	m.Registry.MustRegister(k8s.BreakerCollectors(k8sSvc)...)
	m.Registry.MustRegister(cache.RefusalCollectors()...)
	if drainTracker != nil {
		m.Registry.MustRegister(nodedrains.Collectors(drainTracker)...)
	}
	m.Registry.MustRegister(prometheus.NewCounterFunc(prometheus.CounterOpts{
		Name: "kubeast_shared_writes_without_place_total", Help: "Node list, node box, Pods page, node map and shared read answers past 256 KiB whose waits for a write place reached a second in all, so the rest was written without one, since start-up.",
		ConstLabels: prometheus.Labels{"service": "k8s"},
	}, func() float64 { return float64(handler.BigWritesWithoutPlace()) }))
	m.Registry.MustRegister(handler.BigWriteWaitCollectors()...)
	m.Registry.MustRegister(handler.SharedListCollectors()...)
	m.Registry.MustRegister(anomaly.CheckCollectors()...)
	// the dashboards module's query pool: its refusals and cut answers, on its own servers only
	if role == config.RoleQuery {
		m.Registry.MustRegister(handler.QueryPoolCollectors()...)
	} else if role.ServesAPI() {
		m.Registry.MustRegister(handler.QueryOriginCollectors()...)
		m.Registry.MustRegister(handler.ConsoleReadCollectors()...)
	}
	if role.ServesStreams() {
		m.Gauge("kubeast_terminals_open", "Open terminals (pod exec, node shell).",
			func() float64 { terminals, _ := streams.Open(); return float64(terminals) })
		m.Gauge("kubeast_followed_logs_open", "Open followed logs (a container's output, a log file).",
			func() float64 { _, logs := streams.Open(); return float64(logs) })
		for kind, label := range map[streamcap.Kind]string{streamcap.Terminal: "terminal", streamcap.FollowedLog: "followed_log"} {
			m.Registry.MustRegister(prometheus.NewCounterFunc(prometheus.CounterOpts{
				Name: "kubeast_stream_cap_refusals_total", Help: "Terminals and followed logs refused at their account's cap (multicluster.maxTerminalsPerAccount, maxFollowedLogsPerAccount) since start-up.",
				ConstLabels: prometheus.Labels{"service": "k8s", "kind": label},
			}, func() float64 { return float64(h.StreamCaps().Refused(kind)) }))
			m.Registry.MustRegister(prometheus.NewCounterFunc(prometheus.CounterOpts{
				Name: "kubeast_stream_server_cap_refusals_total", Help: "Terminals and followed logs refused at the server's cap (multicluster.maxStreamsPerServer), which counts every account's together, since start-up.",
				ConstLabels: prometheus.Labels{"service": "k8s", "kind": label},
			}, func() float64 { return float64(h.StreamCaps().ServerRefused(kind)) }))
		}
	}
	if recorder.Enabled() && role.ServesStreams() {
		m.Gauge("kubeast_session_recording_pending_bytes", "Recorded terminal output not uploaded to the recording store yet.",
			func() float64 { return float64(recorder.PendingBytes()) })
		m.Gauge("kubeast_session_recording_last_upload_timestamp_seconds", "When a recording part was last uploaded (or when recording started).",
			func() float64 { return float64(recorder.LastSuccess()) })
		m.Registry.MustRegister(prometheus.NewCounterFunc(prometheus.CounterOpts{
			Name: "kubeast_session_recording_upload_failures_total", Help: "Failed recording part uploads since start-up.", ConstLabels: prometheus.Labels{"service": "k8s"},
		}, func() float64 { return float64(recorder.Failures()) }))
	}

	// Setup router
	r := chi.NewRouter()

	// Global middleware
	r.Use(chimiddleware.RequestID)
	r.Use(audit.RealIP) // gateway-set X-Real-IP only (not chi's: it also trusts client-settable headers)
	r.Use(chimiddleware.Recoverer)
	r.Use(limits.MaxBody(int64(cfg.MaxRequestBodyBytes)))
	r.Use(m.Middleware)
	// Note: no global timeout middleware - it kills WebSocket connections.
	// Individual handler timeouts are handled via context or http.Server settings.
	// CORS only for listed origins. With none listed the middleware is not
	// installed at all: go-chi/cors treats an empty list as "every origin",
	// and same-origin requests through the gateway need no CORS.
	if len(cfg.AllowedOrigins) > 0 {
		r.Use(cors.Handler(cors.Options{
			AllowedOrigins:   cfg.AllowedOrigins,
			AllowedMethods:   []string{"GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"},
			AllowedHeaders:   []string{"Accept", "Authorization", "Content-Type", "X-CSRF-Token"},
			ExposedHeaders:   []string{"Link"},
			AllowCredentials: true,
			MaxAge:           300,
		}))
	}

	// Public routes
	r.Get("/", h.HealthRoot)
	r.Get("/health", h.HealthCheck)
	r.Get("/livez", ready.Live)
	// /ready is the name the drain gave readiness first: the same answer as /readyz (merge plan S22).
	r.Get("/readyz", h.Ready)
	r.Get("/ready", h.Ready)
	r.Get("/metrics", m.Handler().ServeHTTP)

	// the dashboards' query pool of a query server, whose folded log read rows are written when it stops
	var queryPool *handler.QueryPool
	// Protected API routes — domain-specific registrations live in
	// internal/routes/. main.go retains middleware wiring only so it
	// stays small and stable across feature work.
	r.Group(func(r chi.Router) {
		r.Use(func(next http.Handler) http.Handler {
			return jwtValidator.MiddlewareWithCookie(cfg.AuthCookieName, next)
		})
		// The route's parameters as the path's words for everything below (a 400 for a name no object can have).
		r.Use(handler.PathParams)
		// Resolve the target cluster from ?cluster= for every protected route
		// (+ fail-fast for clusters the health checker has marked down).
		r.Use(h.ClusterMiddleware)
		// ?source= names one of the cluster's registered log stores for the reads under it.
		r.Use(handler.LogSourceFromQuery)
		r.Use(h.NamedStoreReadable)
		// A list or detail asks the role's read permission before anything else reads for it.
		r.Use(h.ReadGateMiddleware)
		// A namespace-scoped grant reaches only its namespaces (403 before any
		// cluster call); lists and the overview narrow inside the service.
		r.Use(h.NamespaceScopeMiddleware)
		// Fail-closed: a mutation is refused (503) while the audit store cannot
		// record it. POST /search is a read. Audited GET paths check inside.
		// The check and the export of an alert rule write nothing.
		r.Use(audit.RequireWritable(auditStore, "/api/v1/search", "/api/v1/alerting/rules/check", "/api/v1/alerting/rules/export"))
		// A write to an object an Argo CD Application manages is refused while
		// gitops.argocd.mode is "block" (the chart's default, "warn", only badges).
		if cfg.Gitops.Enabled {
			r.Use(h.GitopsGuard)
		}

		queryPool = routes.RegisterRole(r, h, wsMux, role)
		// The rule objects of the target cluster (alerting.mode b): behind the cluster middleware, as any object route.
		if role.ServesAPI() && cfg.AlertingMode == "b" {
			h.SetAlertingSettings(registry)
			routes.RegisterAlertingCR(r, h)
		}
	})

	// Session recordings span clusters: JWT only, no cluster middleware; the
	// handlers check admin.sessions.read (config is open to any signed-in user).
	// Reading them is the API's; a stream server only writes them.
	r.Group(func(r chi.Router) {
		if !role.ServesAPI() {
			return
		}
		r.Use(func(next http.Handler) http.Handler {
			return jwtValidator.MiddlewareWithCookie(cfg.AuthCookieName, next)
		})
		r.Use(handler.PathParams)
		r.Get("/api/v1/recordings/config", h.RecordingsConfig)
		r.Get("/api/v1/recordings", h.ListRecordings)
		r.Get("/api/v1/recordings/{id}", h.GetRecording)
		r.Get("/api/v1/recordings/{id}/cast", h.GetRecordingCast)
	})

	// The alert engine's rules, silences and state (alerting.mode c): no cluster middleware, since a list spans
	// clusters and a save may name several; each handler checks the caller's grant per cluster.
	engineAPI := role.ServesAPI() && cfg.AlertingMode == "c"
	if engineAPI {
		h.SetAlertEngine(alertrules.NewStore(pgPool))
		h.SetAlertContactSecrets(alertContactSecrets())
		h.SetAlertOwnerLocks(alertOwnerLocks(cfg.InternalAPIToken))
		r.Group(func(r chi.Router) {
			r.Use(func(next http.Handler) http.Handler {
				return jwtValidator.MiddlewareWithCookie(cfg.AuthCookieName, next)
			})
			r.Use(handler.PathParams)
			r.Use(audit.RequireWritable(auditStore, "/api/v1/alertengine/rules/preview"))
			routes.RegisterAlertEngine(r, h)
		})
	}

	// Internal-only (NOT routed via the gateway): tool-server fetches a cluster's
	// kubeconfig at runtime so its kubectl targets the selected cluster (step 14).
	// The caller must be a known service (X-Internal-Token) AND carry the user's
	// JWT: per-cluster access and the audit actor come from the user. No
	// ClusterMiddleware — the cluster id comes from the path.
	r.Group(func(r chi.Router) {
		if !role.ServesAPI() {
			return
		}
		r.Use(internalauth.Middleware(cfg.InternalAPIToken))
		r.Use(func(next http.Handler) http.Handler {
			return jwtValidator.MiddlewareWithCookie(cfg.AuthCookieName, next)
		})
		r.Use(handler.PathParams)
		r.Use(jsonbody.NoFieldsOutside(map[string]bool{"POST /internal/clusters/validate": true}))
		r.Get("/internal/clusters/{id}/kubeconfig", h.GetClusterKubeconfig)
		r.Post("/internal/clusters/{id}/invalidate", h.InvalidateCluster)
		// auth-service delegates connectivity probes here so a kubeconfig's
		// credential plugin (aws-iam-authenticator) runs where the pod's cloud
		// identity is.
		r.Post("/internal/clusters/validate", h.ValidateKubeconfig)
		r.Post("/internal/clusters/{id}/validate", h.ValidateCluster)
		r.Get("/internal/clusters/{id}/store-services", h.StoreServices)
		if engineAPI {
			r.Get("/internal/clusters/{id}/alert-rule-count", h.AlertRuleCount)
		}
	})

	srv := newHTTPServer(fmt.Sprintf(":%d", cfg.Port), r)

	// Graceful shutdown
	done := make(chan os.Signal, 1)
	signal.Notify(done, os.Interrupt, syscall.SIGINT, syscall.SIGTERM)

	go func() {
		slog.Info("server listening", "addr", srv.Addr)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			slog.Error("server error", "err", err)
			os.Exit(1)
		}
	}()

	<-done
	slog.Info("shutting down server...")

	// Not ready from here on, and the followed logs and live lists end with 1001 and connect again elsewhere
	// (probe.Leave). Where the drain is set the terminals are its own (HandOverTerminals): it tells each when it closes.
	leave(ready, srv)

	// net/http's Shutdown neither closes nor waits for the terminals' hijacked sockets and waits on an event stream
	// until its context ends: the drain ends both first, in order (internal/drain).
	if cfg.StreamDrainSeconds >= 0 {
		wait := time.Duration(cfg.StreamDrainSeconds) * time.Second
		terminals, logs := streams.Open()
		slog.Info("draining terminals and followed logs", "wait", wait, "terminals", terminals, "followed_logs", logs)
		recorder.UploadNow()
		res := streams.Run(wait, streamCloseWait)
		slog.Info("terminals and followed logs drained", "followed_logs_ended", res.Streams,
			"terminals_ended_in_time", res.TerminalsLeft, "terminals_cut", res.TerminalsCut, "not_released", res.Unreleased)
	}

	// The drains this process runs end with it: say so at once rather than when their heartbeat goes stale.
	// A drain asked for from here on answers 503 (the server still takes requests until srv.Shutdown).
	if drainTracker != nil {
		drainShutdown, drainShutdownCancel := context.WithTimeout(context.Background(), drainShutdownWait)
		drainTracker.Shutdown(drainShutdown)
		drainShutdownCancel()
	} else if queryPool != nil {
		// A query server runs no drains: their wait is the rows of the log reads its fold holds and no row has said.
		flush, flushCancel := context.WithTimeout(context.Background(), drainShutdownWait)
		queryPool.Flush(flush)
		flushCancel()
	}
	shutdown(srv, ready, recorder, serverShutdownWait, recorderShutdownWait)
	slog.Info("server stopped")
}

// leave marks the server as leaving and ends the connections a gateway keeps open to it for its next requests: those
// idle now close at once, and each answer from here on closes its own. nginx keeps such connections to a Service by
// default (since 1.29.7), so without this a request sent again after a leaving server refused it (a followed log's
// reconnect, a terminal's Reconnect) went back to that server on a kept connection until srv.Shutdown, after the
// drain's wait, instead of through the Service to a server that stays.
func leave(ready interface{ Leave() }, srv interface{ SetKeepAlivesEnabled(bool) }) {
	ready.Leave()
	srv.SetKeepAlivesEnabled(false)
}

// stopNodeShells ends the node shells' tracker and gives the heartbeat's connection back to the pool at once: a beat
// under way ends with the cancelled context (pgx closes its connection), and one that starts after finds no context to
// take a connection with. It waits for nothing, so the shutdown waits stay as they are.
func stopNodeShells(cancel context.CancelFunc, store interface{ Idle() }) {
	cancel()
	store.Idle()
}

// nodeShellTracker is the tracker of the node shells this server opens: none when node shell is off or the server
// opens no terminals (role api), so such a server neither beats nor sweeps.
func nodeShellTracker(enabled bool, role config.Role, store nodeshells.Store, remove nodeshells.Remover, w audit.Writer, shellTimeout time.Duration) *nodeshells.Tracker {
	if !enabled || !role.ServesStreams() {
		return nil
	}
	return nodeshells.NewTracker(store, remove, w, shellTimeout)
}

// sharedWatchLimits are the chart's features.sharedWatch: the node lists share only with both switches on, the lists of
// the cluster's other kinds only with the node lists on too, the lists of the namespaced kinds only with those on too,
// and never a kind the switch does not know (the chart refuses one), which is left out with a line in the log; the list
// reads share only with the cluster's other kinds on, each kind's only while its lists share a watch; the first rows go
// only with the list reads on, and their compare mode only with them.
func sharedWatchLimits(cfg config.Config) sharedwatch.Limits {
	nodes := cfg.SharedWatch && cfg.SharedWatchNodes
	exclude := cfg.SharedWatchExcludeKinds
	if unknown := sharedwatch.UnknownKinds(exclude); len(unknown) > 0 {
		slog.Warn("shared live lists: excluded kinds the switch does not know are left out", "kinds", unknown)
		exclude = slices.DeleteFunc(slices.Clone(exclude), func(k string) bool { return slices.Contains(unknown, k) })
	}
	clusterScoped := nodes && cfg.SharedWatchClusterScoped
	listReads := clusterScoped && cfg.SharedWatchListReads
	firstRows := listReads && cfg.SharedWatchFirstRows
	return sharedwatch.Limits{
		Enabled: cfg.SharedWatch, Nodes: nodes, ClusterScoped: clusterScoped, Namespaced: clusterScoped && cfg.SharedWatchNamespaced,
		ExcludeKinds: exclude, ExcludeClusters: cfg.SharedWatchExcludeClusters,
		ListReads: listReads, FirstRows: firstRows, FirstRowsCheck: firstRows && cfg.SharedWatchFirstRowsCheck,
	}
}

// clusterNotices is clustersync's Redis client, signed in as the cache is (REDIS_USERNAME, the chart's redis.acl);
// nil without Redis.
func clusterNotices(cfg config.Config) *redis.Client {
	if cfg.RedisHost == "" {
		return nil
	}
	return cache.CountRefusals(redis.NewClient(cache.Options(cfg.RedisHost, cfg.RedisPort, cfg.RedisDB, cfg.RedisUsername, cfg.RedisPassword)))
}

// The waits run one after another from SIGTERM: where STREAM_DRAIN_SECONDS is set, the drain's wait and
// streamCloseWait first, then these three, which add up to 25 s. The chart's grace period (kubeast.graceSeconds) is
// the preStop wait + the drain's wait + streamCloseWait + 25 s + 5 s to spare. The drains' 3 s (marking and their
// audit rows) came out of the server's wait, which was 15 s.
const (
	drainShutdownWait    = 3 * time.Second
	serverShutdownWait   = 12 * time.Second
	recorderShutdownWait = 10 * time.Second
	// shutdownWaitsMax is the grace period the chart gives after the preStop wait and the drain's wait:
	// streamCloseWait, these three and 5 s.
	shutdownWaitsMax = 35 * time.Second
)

// healthStatusLockKey is the advisory lock of the replica that writes
// clusters.health_status (services/pkg/turnlock).
const healthStatusLockKey = turnlock.HealthStatus

// shutdown stops the server, waits within the same time for the connections it
// leaves alone (WebSockets, which Leave closed with 1001 and whose shells hang
// up), then gives the recorder a wait of its own: an open event stream that is
// not held keeps srv.Shutdown waiting until its context ends, and the recorder's
// last parts and rows would get a spent one. The recorder takes its turn
// whatever srv.Shutdown returned.
func shutdown(srv interface{ Shutdown(context.Context) error }, held interface{ Wait(context.Context) bool }, recorder interface{ Shutdown(context.Context) }, serverWait, recorderWait time.Duration) {
	ctx, cancel := context.WithTimeout(context.Background(), serverWait)
	if err := srv.Shutdown(ctx); err != nil {
		slog.Error("server shutdown error", "err", err)
	}
	held.Wait(ctx)
	cancel()
	// End live recordings and upload what is left before the process goes.
	ctx, cancel = context.WithTimeout(context.Background(), recorderWait)
	defer cancel()
	recorder.Shutdown(ctx)
}
