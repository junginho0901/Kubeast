package config

import (
	"regexp"
	"slices"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
	"github.com/junginho0901/kubeast/services/pkg/gitops"
	"github.com/junginho0901/kubeast/services/pkg/internalauth"
)

type Config struct {
	Port    int
	Debug   bool
	AppName string
	// ServerRole is SERVER_ROLE as set; ParseRole reads it (role.go).
	ServerRole string

	// Kubernetes
	InCluster       bool
	KubeconfigWatch bool

	// Multi-cluster
	DeploymentMode string // "k8s" | "docker" — selects the kubeconfig Secret store
	PodNamespace   string // namespace holding per-cluster kubeconfig Secrets (k8s mode)

	// Argo CD guard (chart gitops.argocd)
	Gitops        gitops.Config
	KubeconfigDir string // directory holding per-cluster kubeconfig files (docker mode)

	// Dashboard quick actions (chart features.issues / features.optimization):
	// how many minutes of Warning events "Check issues" reads, and how many
	// hours of usage "Optimization" sizes requests from.
	IssuesEventWindowMinutes int
	OptimizationWindowHours  int

	// Cluster hygiene report (chart features.hygiene). Off = the routes answer
	// 404. A sign-off falls due every HygieneIntervalDays; the excluded
	// namespaces are left out of the workload and namespace checks; a TLS
	// certificate this close to expiry is a warning / critical finding.
	HygieneEnabled           bool
	HygieneIntervalDays      int
	HygieneExcludeNamespaces []string
	HygieneTLSWarnDays       int
	HygieneTLSCriticalDays   int

	// Optimization → "Apply without restart" (chart features.inPlaceResize):
	// pod resize through the resize subresource, Kubernetes 1.35+. Off = the
	// route answers 404 and the button is hidden.
	InPlaceResizeEnabled bool

	// Admission policies (chart features.admissionPolicies.readOnly): on, the
	// YAML apply route refuses ValidatingAdmissionPolicy / MutatingAdmissionPolicy
	// and their bindings, so policies change only through Git.
	AdmissionPoliciesReadOnly bool

	// Revisions Kubeast's own Helm upgrade and rollback leave of a release (chart features.helmReleases.maxHistory); 0 = all.
	HelmMaxHistory int
	// Each wait of those and of uninstall and test for a hook (chart features.helmReleases.hookTimeout).
	HelmHookTimeout time.Duration

	// The modules turned on besides console (chart modules.<name>.enabled, MODULES_ON, written only while one is): the
	// screens' registry reads ModulesEnabled from /cluster/features.
	ModulesOn []string

	// Chart alerting.mode: a, b or c (pkg/config AlertingMode).
	AlertingMode string
	// How many rules of Kubeast's own alert engine one cluster holds (chart alerting.engine.maxRulesPerCluster).
	AlertEngineMaxRulesPerCluster int

	// AI (chart ai.enabled): off = no ai-service, tool-server or ModelConfig
	// controller in the release; the screens hide the AI entry points from
	// /cluster/features.
	AIEnabled bool

	// Files in a chat question (chart ai.attachments, AI_ATTACHMENTS_*): nil when off, which leaves /cluster/features'
	// ai as it was; on, its limits there, which the chat screens read.
	AIAttachments *AIAttachments

	// Alert → AI investigation (chart features.alertInvestigation): reported in
	// /cluster/features so the screens show Admin → Investigations. ai-service
	// runs it; it needs AI on.
	AlertInvestigationEnabled bool

	// The timeline's changes view (GET …/timeline/changes): served with chart ai.timelineChanges (AI_TIMELINE_CHANGES),
	// with alert investigations on and their step 0 reading it (ALERT_INVESTIGATION_ENABLED and
	// ALERT_INVESTIGATION_CHANGES_FIRST), or with the AI on and the cause question mode's incident brief reading it
	// (AI_ENABLED and AI_CAUSE_MODE, chart ai.causeMode, off by default); otherwise the routes answer 404, as before the view.
	TimelineChangesView bool

	// The changes view's further sources (chart ai.timelineChangesMore, off by default): Jobs made, NetworkPolicy and
	// Service writes and replica counts set, in a namespace. Alone it opens no route.
	TimelineChangesMore bool

	// The further sources for a changes view request that asks for them (with_more), with the AI on and the cause question
	// mode (AI_ENABLED and AI_CAUSE_MODE), whose incident brief asks in its reads of a named namespace; a request that
	// does not ask gets them with TimelineChangesMore only. Alone it opens no route.
	TimelineChangesMoreAsked bool

	// Changes that start no rollout, no new pod and no event (chart ai.quietChanges, off by default): the changes view's
	// ConfigMap and Secret writes with the running pods that use them, from the lists the view reads anyway. Alone it opens
	// no route.
	QuietChanges bool

	// Narrowing for the AI (chart features.anomalyRank, on by default): GET
	// /namespaces/{namespace}/anomalies ranks what differs from the window
	// before. Off = the route answers 404 and reads nothing. The rest bound one
	// answer: store queries, seconds per check and for the whole answer, checks
	// at once, and how long the same question is answered from memory.
	// AnomalyRankLogMaxBytes is the most the log store's index may put the
	// namespace's logs over both windows at before the log checks read them.
	AnomalyRankEnabled         bool
	AnomalyRankMaxQueries      int
	AnomalyRankCheckTimeoutSec int
	AnomalyRankTimeoutSec      int
	AnomalyRankConcurrency     int
	AnomalyRankCacheSec        int
	AnomalyRankLogMaxBytes     int64

	// Who calls whom on a namespace's graph (chart features.callGraph, the AI tool resource_graph with include calls):
	// the traces' service graph metrics and the Hubble metrics in the cluster's Prometheus. Off = include calls reads
	// nothing and answers that it is off.
	CallGraphEnabled bool

	// The calls' client side (chart features.callGraph.clientLatency, off by default): the 90th percentile the caller
	// measured beside its callee's, one query more. Off = that query is not made and the answer is as before it.
	CallGraphClientLatency bool

	// Where a call's time went (chart ai.edgeGap, off by default): the means of both sides of each call edge over the
	// calls' window and the window before it, four queries more. Off = they are not made and the answer is as before it.
	AIEdgeGap bool

	// Log files inside containers (chart features.logFiles). Off = the routes
	// answer 404. Only files matching LogFilesPaths (absolute, glob in the file
	// name only) can be listed or read; with LogFilesNamespaces set, only pods
	// in those namespaces. LogFilesMaxLines caps the lines one read returns.
	LogFilesEnabled    bool
	LogFilesPaths      []string
	LogFilesNamespaces []string
	LogFilesMaxLines   int

	// Multi-cluster load / failure isolation (step 15). All have safe defaults
	// and can be tuned/disabled via env (helm values). 0 disables where noted.
	MaxClusters             int // LRU client-bundle pool size (memory bound)
	MaxClustersPerPanel     int // the most clusters one dashboard panel reads at a time, and Fleet's Resources tab where there is one, each on its own
	HealthcheckIntervalSec  int // periodic cluster health probe; 0 = off
	QueryCacheTTLSec        int // Prometheus query cache TTL; 0 = off (singleflight stays)
	RateLimitQPS            int // per-cluster request rate; 0 = off
	RateLimitBurst          int // per-cluster burst
	ClientQPS               int // client-go's rate to each cluster's API server
	ClientBurst             int
	ReviewQPS               int // the callers' access checks on a rate of their own; 0 = the client's
	ReviewBurst             int
	BreakerConsecutiveFails int // open the per-cluster breaker after N fails; 0 = off
	BreakerOpenSec          int // breaker open duration before half-open; 0 = 30
	ClusterHeaderWaitSec    int // a read of a cluster with no response headers this long ends; 0 = no limit

	// Auth
	AuthJWKSURL string
	// AuthTokenVersionURL is auth-service's token-version lookup; the JWT
	// validator asks it so revoked tokens stop working before they expire.
	AuthTokenVersionURL string
	// SessionAbsoluteHours is auth-service's session cap (SESSION_ABSOLUTE_HOURS); an open terminal or stream ends
	// there too. 0 = no cap.
	SessionAbsoluteHours int
	// InternalAPIToken authenticates the services that call the /internal
	// routes (tool-server, auth-service) — services/pkg/internalauth.
	InternalAPIToken string
	JWTIssuer        string
	JWTAudience      string
	AuthCookieName   string
	// Act as the signed-in user toward every cluster (Kubernetes impersonation).
	ImpersonationEnabled bool
	// A screen's allowed read check shared among people of the same groups (chart
	// auth.impersonation.sharedReadChecks), but on the clusters listed.
	SharedReadChecks        bool
	SharedReadChecksExclude []string
	// The live node lists of a cluster share one watch (chart features.sharedWatch, alpha, off by default): both
	// switches on, but on the clusters listed. With clusterScoped on too, so do the lists of the cluster's other kinds,
	// one watch per kind, but the kinds listed; with namespaced on after it, the lists of the namespaced kinds, one watch
	// per kind and namespace.
	SharedWatch                bool
	SharedWatchNodes           bool
	SharedWatchClusterScoped   bool
	SharedWatchNamespaced      bool
	SharedWatchExcludeKinds    []string
	SharedWatchExcludeClusters []string
	// With listReads on too, a list screen's read of a kind whose lists share a watch is read once as kubeast:cache for
	// everyone asking it at one moment who may list it (alpha, off by default).
	SharedWatchListReads bool
	// With firstRows on too, a live list on a hub that asks for them gets its first rows over its socket from that one
	// read (alpha, off by default); with firstRowsCheck the list is read again as the person first and they go only when
	// the two are the same bytes.
	SharedWatchFirstRows      bool
	SharedWatchFirstRowsCheck bool
	// Credential plugins a registered kubeconfig may run (exec.command base
	// names). They execute inside this pod, so only known binaries are allowed.
	KubeconfigExecCommands []string
	// Extra policy kinds ("group/plural") the Gateway → Policies page lists
	// besides the label-discovered and built-in ones (implementations that
	// neither label their CRDs nor appear in the built-in table).
	GatewayPolicyKinds []string

	// CORS
	AllowedOrigins []string

	// Redis
	RedisHost     string
	RedisPort     int
	RedisDB       int
	RedisUsername string // ACL user (REDIS_USERNAME); empty = the password alone
	RedisPassword string // requirepass or the ACL user's (REDIS_PASSWORD); empty = no AUTH

	// WebSocket
	WSHeartbeatInterval int
	// Watch subscriptions: a global cap and a per-connection cap, so one
	// browser cannot take the whole budget (second review L22).
	WSMaxSubscriptions        int
	WSMaxSubscriptionsPerConn int
	WSWatchStartConcurrency   int
	WSWatchOpeningConcurrency int
	WSWatchStreamWindowKiB    int
	// Terminals (pod exec, node shell) and followed logs one account may hold open at once on this server; 0 = no cap
	// (internal/streamcap, chart multicluster.maxTerminalsPerAccount and maxFollowedLogsPerAccount).
	MaxTerminalsPerAccount    int
	MaxFollowedLogsPerAccount int
	// Terminals and followed logs of every account together this server may hold open at once; 0 = no cap (chart
	// multicluster.maxStreamsPerServer).
	MaxStreamsPerServer int
	// MaxRequestBodyBytes caps every request body; YAML apply/create of large
	// manifests fit well under the default 4 MiB.
	MaxRequestBodyBytes int

	// StreamDrainSeconds is how long a server being replaced (SIGTERM) gives its open terminals to end on their own
	// after telling them, ending the followed logs at once (internal/drain). Below 0 (unset): no drain, they are cut
	// when the process exits, as before. The chart sets it (streams.drainSeconds) on the server that opens terminals.
	StreamDrainSeconds int

	// Node shell: privileged debug pod on a node. Off unless enabled; the pod
	// always runs in NodeShellNamespace with an image from NodeShellImages. An empty list allows no image (set to
	// nothing; absent is the default).
	NodeShellEnabled    bool
	NodeShellNamespace  string
	NodeShellImages     []string
	NodeShellTimeoutSec int

	// Pod debug containers: an ephemeral container added to a running pod as the person. Off unless enabled; the image
	// is one of PodDebugImages (the first is the default). An empty list allows no image (set to nothing; absent is
	// the default).
	PodDebugEnabled    bool
	PodDebugImages     []string
	PodDebugTimeoutSec int

	// Postgres (shared audit log)
	DatabaseURL string
}

func Load() Config {
	return Config{
		Port:    pkgconfig.GetEnvInt("PORT", 8002),
		Debug:   pkgconfig.GetEnvBool("DEBUG", false),
		AppName: pkgconfig.GetEnv("APP_NAME", "k8s-service"),

		ServerRole: pkgconfig.GetEnv("SERVER_ROLE", ""),

		InCluster:       pkgconfig.GetEnvBool("IN_CLUSTER", false),
		KubeconfigWatch: pkgconfig.GetEnvBool("KUBECONFIG_WATCH", false),

		DeploymentMode: pkgconfig.GetEnv("DEPLOYMENT_MODE", "k8s"),
		PodNamespace:   pkgconfig.GetEnv("POD_NAMESPACE", "kubeast"),
		Gitops:         gitops.LoadFromEnv(),
		KubeconfigDir:  pkgconfig.GetEnv("KUBECONFIG_DIR", "/var/kubeast/kubeconfigs"),

		IssuesEventWindowMinutes: pkgconfig.GetEnvInt("ISSUES_EVENT_WINDOW_MINUTES", 60),
		OptimizationWindowHours:  pkgconfig.GetEnvInt("OPTIMIZATION_WINDOW_HOURS", 24),

		HygieneEnabled:           pkgconfig.GetEnvBool("HYGIENE_ENABLED", true),
		HygieneIntervalDays:      pkgconfig.GetEnvInt("HYGIENE_INTERVAL_DAYS", 30),
		HygieneExcludeNamespaces: pkgconfig.LookupEnvList("HYGIENE_EXCLUDE_NAMESPACES", "kube-system,kube-public,kube-node-lease"),
		HygieneTLSWarnDays:       pkgconfig.GetEnvInt("HYGIENE_TLS_WARN_DAYS", 30),
		HygieneTLSCriticalDays:   pkgconfig.GetEnvInt("HYGIENE_TLS_CRITICAL_DAYS", 7),

		InPlaceResizeEnabled: pkgconfig.GetEnvBool("IN_PLACE_RESIZE_ENABLED", true),

		AdmissionPoliciesReadOnly: pkgconfig.GetEnvBool("ADMISSION_POLICIES_READ_ONLY", false),

		HelmMaxHistory:  pkgconfig.GetEnvInt("HELM_MAX_HISTORY", 10),
		HelmHookTimeout: positiveDuration("HELM_HOOK_TIMEOUT", 5*time.Minute),

		ModulesOn: pkgconfig.LookupEnvList("MODULES_ON", ""),

		AlertingMode: pkgconfig.AlertingMode(pkgconfig.GetEnv("ALERTING_MODE", "")),

		AlertEngineMaxRulesPerCluster: pkgconfig.GetEnvInt("ALERT_ENGINE_MAX_RULES_PER_CLUSTER", 100),

		AIEnabled: pkgconfig.GetEnvBool("AI_ENABLED", true),

		AIAttachments: aiAttachmentsFromEnv(),

		AlertInvestigationEnabled: pkgconfig.GetEnvBool("ALERT_INVESTIGATION_ENABLED", false),
		// ALERT_INVESTIGATION_ENABLED, a 0.7.8 switch, as AlertInvestigationEnabled reads it, and AI_ENABLED as AIEnabled
		// does; the v0.7.9 and later ones by SwitchOn
		TimelineChangesView: pkgconfig.EnvSwitch("AI_TIMELINE_CHANGES") ||
			(pkgconfig.GetEnvBool("ALERT_INVESTIGATION_ENABLED", false) && pkgconfig.EnvSwitch("ALERT_INVESTIGATION_CHANGES_FIRST")) ||
			(pkgconfig.GetEnvBool("AI_ENABLED", true) && pkgconfig.EnvSwitch("AI_CAUSE_MODE")),
		TimelineChangesMore:      pkgconfig.EnvSwitch("AI_TIMELINE_CHANGES_MORE"),
		TimelineChangesMoreAsked: pkgconfig.GetEnvBool("AI_ENABLED", true) && pkgconfig.EnvSwitch("AI_CAUSE_MODE"),
		QuietChanges:             pkgconfig.EnvSwitch("AI_QUIET_CHANGES"),

		AnomalyRankEnabled:         pkgconfig.EnvSwitch("ANOMALY_RANK_ENABLED"),
		AnomalyRankMaxQueries:      pkgconfig.GetEnvInt("ANOMALY_RANK_MAX_QUERIES", 12),
		AnomalyRankCheckTimeoutSec: pkgconfig.GetEnvInt("ANOMALY_RANK_CHECK_TIMEOUT_SEC", 5),
		AnomalyRankTimeoutSec:      pkgconfig.GetEnvInt("ANOMALY_RANK_TIMEOUT_SEC", 20),
		AnomalyRankConcurrency:     pkgconfig.GetEnvInt("ANOMALY_RANK_CONCURRENCY", 4),
		AnomalyRankCacheSec:        pkgconfig.GetEnvInt("ANOMALY_RANK_CACHE_SEC", 60),
		AnomalyRankLogMaxBytes:     int64(pkgconfig.GetEnvInt("ANOMALY_RANK_LOG_MAX_BYTES", 10<<30)),

		CallGraphEnabled:       pkgconfig.EnvSwitch("CALL_GRAPH_ENABLED"),
		CallGraphClientLatency: pkgconfig.EnvSwitch("CALL_GRAPH_CLIENT_LATENCY"),
		AIEdgeGap:              pkgconfig.EnvSwitch("AI_EDGE_GAP"),

		LogFilesEnabled:    pkgconfig.GetEnvBool("LOG_FILES_ENABLED", false),
		LogFilesPaths:      pkgconfig.GetEnvList("LOG_FILES_PATHS", ""),
		LogFilesNamespaces: pkgconfig.GetEnvList("LOG_FILES_NAMESPACES", ""),
		LogFilesMaxLines:   pkgconfig.GetEnvInt("LOG_FILES_MAX_LINES", 2000),

		MaxClusters:             pkgconfig.GetEnvInt("MC_MAX_CLUSTERS", 20),
		MaxClustersPerPanel:     pkgconfig.GetEnvInt("MC_MAX_CLUSTERS_PER_PANEL", 10),
		HealthcheckIntervalSec:  pkgconfig.GetEnvInt("MC_HEALTHCHECK_INTERVAL_SEC", 60),
		QueryCacheTTLSec:        pkgconfig.GetEnvInt("MC_QUERY_CACHE_TTL_SEC", 30),
		RateLimitQPS:            pkgconfig.GetEnvInt("MC_RATE_LIMIT_QPS", 0),
		RateLimitBurst:          pkgconfig.GetEnvInt("MC_RATE_LIMIT_BURST", 20),
		ClientQPS:               pkgconfig.GetEnvInt("MC_CLIENT_QPS", 100),
		ClientBurst:             pkgconfig.GetEnvInt("MC_CLIENT_BURST", 200),
		ReviewQPS:               pkgconfig.GetEnvInt("MC_REVIEW_QPS", 0),
		ReviewBurst:             pkgconfig.GetEnvInt("MC_REVIEW_BURST", 0),
		BreakerConsecutiveFails: pkgconfig.GetEnvInt("MC_BREAKER_CONSECUTIVE_FAILS", 5),
		BreakerOpenSec:          pkgconfig.GetEnvInt("MC_BREAKER_OPEN_SEC", 30),
		ClusterHeaderWaitSec:    pkgconfig.GetEnvInt("MC_CLUSTER_HEADER_WAIT_SEC", 20),

		AuthJWKSURL:          pkgconfig.GetEnv("AUTH_JWKS_URL", "http://auth-service:8004/api/v1/auth/jwks.json"),
		AuthTokenVersionURL:  pkgconfig.GetEnv("AUTH_TOKEN_VERSION_URL", "http://auth-service:8004/api/v1/auth/internal/token-version"),
		SessionAbsoluteHours: pkgconfig.GetEnvInt("SESSION_ABSOLUTE_HOURS", 8),
		InternalAPIToken:     pkgconfig.GetEnv(internalauth.Env, ""),
		JWTIssuer:            pkgconfig.GetEnv("JWT_ISSUER", "kubeast-auth"),
		JWTAudience:          pkgconfig.GetEnv("JWT_AUDIENCE", "kubeast"),
		AuthCookieName:       pkgconfig.GetEnv("AUTH_COOKIE_NAME", "kubeast.token"),

		ImpersonationEnabled:    pkgconfig.GetEnvBool("IMPERSONATION_ENABLED", true),
		SharedReadChecks:        pkgconfig.GetEnvBool("SHARED_READ_CHECKS", false),
		SharedReadChecksExclude: pkgconfig.GetEnvList("SHARED_READ_CHECKS_EXCLUDE_CLUSTERS", ""),

		SharedWatch:                pkgconfig.GetEnvBool("SHARED_WATCH_ENABLED", false),
		SharedWatchNodes:           pkgconfig.GetEnvBool("SHARED_WATCH_NODES", false),
		SharedWatchClusterScoped:   pkgconfig.GetEnvBool("SHARED_WATCH_CLUSTER_SCOPED", false),
		SharedWatchNamespaced:      pkgconfig.GetEnvBool("SHARED_WATCH_NAMESPACED", false),
		SharedWatchExcludeKinds:    pkgconfig.GetEnvList("SHARED_WATCH_EXCLUDE_KINDS", ""),
		SharedWatchExcludeClusters: pkgconfig.GetEnvList("SHARED_WATCH_EXCLUDE_CLUSTERS", ""),
		SharedWatchListReads:       pkgconfig.GetEnvBool("SHARED_WATCH_LIST_READS", false),
		SharedWatchFirstRows:       pkgconfig.GetEnvBool("SHARED_WATCH_FIRST_ROWS", false),
		SharedWatchFirstRowsCheck:  pkgconfig.GetEnvBool("SHARED_WATCH_FIRST_ROWS_CHECK", false),

		KubeconfigExecCommands: pkgconfig.GetEnvList("KUBECONFIG_EXEC_COMMANDS", cluster.DefaultExecCommands),
		GatewayPolicyKinds:     pkgconfig.GetEnvList("GATEWAY_POLICY_KINDS", ""),

		AllowedOrigins: pkgconfig.LookupEnvList("ALLOWED_ORIGINS", "http://localhost:3000,http://localhost:5173"),

		RedisHost:     pkgconfig.LookupEnv("REDIS_HOST", "localhost"), // "" = no Redis (chart redis.enabled false)
		RedisPort:     pkgconfig.GetEnvInt("REDIS_PORT", 6379),
		RedisDB:       pkgconfig.GetEnvInt("REDIS_DB", 0),
		RedisUsername: pkgconfig.GetEnv("REDIS_USERNAME", ""),
		RedisPassword: pkgconfig.GetEnv("REDIS_PASSWORD", ""),

		WSHeartbeatInterval:       pkgconfig.GetEnvInt("WS_HEARTBEAT_INTERVAL", 30),
		WSMaxSubscriptions:        pkgconfig.GetEnvInt("WS_MAX_SUBSCRIPTIONS", 2000),
		WSMaxSubscriptionsPerConn: pkgconfig.GetEnvInt("WS_MAX_SUBSCRIPTIONS_PER_CONN", 50),
		WSWatchStartConcurrency:   pkgconfig.GetEnvInt("WS_WATCH_START_CONCURRENCY", 16),
		WSWatchOpeningConcurrency: pkgconfig.GetEnvInt("WS_WATCH_OPENING_CONCURRENCY", 8),
		WSWatchStreamWindowKiB:    pkgconfig.GetEnvInt("WS_WATCH_STREAM_WINDOW_KIB", 1024),
		MaxTerminalsPerAccount:    pkgconfig.GetEnvInt("MAX_TERMINALS_PER_ACCOUNT", 20),
		MaxFollowedLogsPerAccount: pkgconfig.GetEnvInt("MAX_FOLLOWED_LOGS_PER_ACCOUNT", 20),
		MaxStreamsPerServer:       pkgconfig.GetEnvInt("MAX_STREAMS_PER_SERVER", 443),
		MaxRequestBodyBytes:       pkgconfig.GetEnvInt("MAX_REQUEST_BODY_BYTES", 4<<20),

		StreamDrainSeconds: pkgconfig.GetEnvInt("STREAM_DRAIN_SECONDS", -1),

		NodeShellEnabled:    pkgconfig.GetEnvBool("NODE_SHELL_ENABLED", false),
		NodeShellNamespace:  pkgconfig.GetEnv("NODE_SHELL_NAMESPACE", "kubeast-node-shell"),
		NodeShellImages:     pkgconfig.LookupEnvList("NODE_SHELL_IMAGES", "docker.io/library/busybox:1.38.0"),
		NodeShellTimeoutSec: pkgconfig.GetEnvInt("NODE_SHELL_TIMEOUT_SEC", 3600),

		PodDebugEnabled:    pkgconfig.GetEnvBool("POD_DEBUG_ENABLED", false),
		PodDebugImages:     pkgconfig.LookupEnvList("POD_DEBUG_IMAGES", "docker.io/library/busybox:1.38.0"),
		PodDebugTimeoutSec: pkgconfig.GetEnvInt("POD_DEBUG_TIMEOUT_SEC", 3600),

		DatabaseURL: pkgconfig.GetEnv("DATABASE_URL", "postgres://kubeast:password@localhost:5432/kubeast?sslmode=disable"),
	}
}

// moduleName is a module's name as the chart and the screens write it: its folder, its values key, its table prefix.
var moduleName = regexp.MustCompile(`^[a-z][a-z0-9-]{0,62}$`)

// ModulesEnabled is the modules on, as /cluster/features names them: console, which is always on, then each name of
// ModulesOn once, in its order. A name that is no module's name is left out.
func (c Config) ModulesEnabled() []string {
	on := []string{"console"}
	for _, name := range c.ModulesOn {
		if moduleName.MatchString(name) && !slices.Contains(on, name) {
			on = append(on, name)
		}
	}
	return on
}

// DatabaseURLForPgx converts SQLAlchemy-style URLs (e.g. "postgresql+asyncpg://...")
// used by the rest of the stack into a form pgx understands.
func (c Config) DatabaseURLForPgx() string {
	url := c.DatabaseURL
	for _, prefix := range []string{"postgresql+asyncpg://", "postgresql+psycopg2://", "postgresql://"} {
		if len(url) > len(prefix) && url[:len(prefix)] == prefix {
			return "postgres://" + url[len(prefix):]
		}
	}
	return url
}

// positiveDuration is the variable as a duration above 0, or def.
func positiveDuration(key string, def time.Duration) time.Duration {
	if d, err := time.ParseDuration(pkgconfig.GetEnv(key, "")); err == nil && d > 0 {
		return d
	}
	return def
}
