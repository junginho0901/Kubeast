package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"runtime/debug"
	"sync"
	"sync/atomic"
	"time"

	lru "github.com/hashicorp/golang-lru/v2"
	"golang.org/x/sync/singleflight"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/flight"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	kubetrail "github.com/junginho0901/kubeast/services/pkg/accesstrail/kube"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/gitops"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	authorizationv1client "k8s.io/client-go/kubernetes/typed/authorization/v1"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
)

// clientBundle holds all Kubernetes clients derived from a single REST config.
// One bundle exists per managed cluster; it is swapped atomically when that
// cluster's kubeconfig is reloaded, so in-flight requests keep using the bundle
// they captured and never observe a torn state.
type clientBundle struct {
	clientset *kubernetes.Clientset
	dynamic   dynamic.Interface
	discovery discovery.DiscoveryInterface
	// ownDiscovery asks what the cluster serves outside the people's queue (apiversion.go); nil uses discovery.
	ownDiscovery discovery.DiscoveryInterface
	// ownVersion reads the server version for Kubeast's own reads (/health, the shared version): the same transports,
	// no client-side rate limit, so it waits behind no one's requests in clientset's turn limiter; ownDiscovery is the same
	// client.
	ownVersion discovery.ServerVersionInterfaceWithContext
	restConfig *rest.Config
	// authz is clientset's authorization API (SelfSubjectAccessReview as the
	// caller), kept as an interface so tests can answer it.
	authz authorizationv1client.AuthorizationV1Interface

	// prom caches this cluster's discovered Prometheus location. It lives on the
	// bundle (not the Service) so one cluster's Prometheus never leaks into
	// another, and a kubeconfig rotation that rebuilds the bundle re-discovers.
	prom *promCache
	// storeMixed is what the metrics stores last said about holding several clusters (storemixed.go).
	storeMixed storeMixedMemo
	// promSvc is a Prometheus Service named for the cluster (registration or
	// PROMETHEUS_SERVICE), reached through the proxy without discovery.
	promSvc *promServiceInfo
	// apps is what the Applications screen read for everyone (app_shared.go)
	apps appShared
	// promValued: the registration names a cluster value or a tenant, which a discovered Service does not carry either
	promValued bool
	// promExt is the cluster's external Prometheus source (registration or the
	// deployment-wide PROMETHEUS_URL); nil = discover one inside the cluster.
	promExt *promExternal
	// logStore is the log store the cluster names for itself (registration);
	// nil = the deployment-wide one, if any (logstore.go).
	logStore *logsearch.Store
	// traceStore is the trace store the cluster names for itself
	// (registration); nil = the deployment-wide one (tracestore.go).
	traceStore *traces.Place
	// labelNames are the label and attribute names the cluster's reads use in place of the install's (the signals of
	// its label_names that pass the rules); nil = none.
	labelNames *cluster.LabelNames
	// logStores and traceStores are every store the cluster registered, by name (stores.go); nil from a registry that
	// keeps none, whose old columns above then say it all.
	logStores   []logsearch.NamedStore
	traceStores []traces.NamedPlace
	// profileStores are the cluster's profile stores by name (profile_stores.go).
	profileStores []profiles.NamedPlace
	// promStores are the cluster's metrics stores by name (prometheus_stores.go), read when a read names one with
	// WithPromSource; the reads that name none read promExt and promSvc above, which hold the default store.
	promStores []promNamedStore
	// cost caches this cluster's discovered OpenCost and its recent allocation
	// answers (cost.go), on the bundle for the same reasons as prom.
	cost     *costCache
	version  serverVersionCache
	nodePods flight.Group[*nodePodList]
	// events is one read of an object's events as kubeast:cache for everyone asking; eventsRefused the namespaces it was refused, until when
	events        flight.Group[*corev1.EventList]
	eventsRefused sync.Map
	// eventWindows is one read of a namespace's or the cluster's events as kubeast:cache for everyone asking (events_stream.go)
	eventWindows flight.Group[*eventWindow]
	// deploymentWindows, replicaSetWindows and revisionWindows are one read of a namespace's or the cluster's kind of
	// those the Timeline's rollouts read as kubeast:cache for everyone asking (timeline_rollouts.go); rolloutsRefused the
	// kinds and namespaces it was refused, until when
	deploymentWindows flight.Group[map[string]bool]
	replicaSetWindows flight.Group[[]rolloutRS]
	revisionWindows   flight.Group[[]rolloutCR]
	rolloutsRefused   sync.Map
	// keptEvents, keptDeployments, keptReplicaSets and keptRevisions are the same reads for the Timeline, those of more
	// than one page kept for a while (timeline_kept.go)
	keptEvents      keptWindows[*eventWindow]
	keptDeployments keptWindows[map[string]bool]
	keptReplicaSets keptWindows[[]rolloutRS]
	keptRevisions   keptWindows[[]rolloutCR]
	// follows are the kinds of this cluster the Timeline reads once and then follows (follow.go)
	follows followers
	// metricsServed is this cluster's answer to whether it serves metrics.k8s.io and when it was taken; metricsServedRead
	// is one read of it for everyone asking (metrics.go)
	metricsServed     atomic.Pointer[metricsVerdict]
	metricsServedRead flight.Group[metricsServing]

	// configVersion is the registry's config_version of the Info this bundle
	// was built from (internal/clustersync drops it once the registry has
	// another).
	configVersion int64

	// storesRetryAt is when a bundle built without all of the cluster's stores or headers reads them again (UnixNano),
	// 0 for a whole one (stores.go).
	storesRetryAt atomic.Int64
	// storesUnlisted says the cluster's stores could not be listed, so their names are not known (set before the bundle
	// is shared; a later read builds a new bundle).
	storesUnlisted bool

	// cacheClient is the identity the overview informers watch as; inf is the
	// running set, if any (informer_cache.go). id names the cluster in logs.
	id          cluster.ID
	cacheClient kubernetes.Interface
	// cacheConfig is cacheClient's REST config while requests go out as the person (nil otherwise): the shared watches
	// of the cluster's kinds watch with it (SharedWatchConfig).
	cacheConfig *rest.Config
	// listClient is cacheClient as the clientset the list reads take, set with cacheConfig: a list read once for everyone
	// reads with it (SharedListReader, clientsetCtx).
	listClient *kubernetes.Clientset
	// listDynamic is the dynamic client of the same identity and rate, passing List alone (listOnlyDynamic), set with
	// cacheConfig: the dynamic list reads of a shared list read go through it (SharedListReader, listDynamicCtx).
	listDynamic dynamic.Interface
	// protected is what this cluster's client holds a signed-in user to (services/pkg/protectedns).
	protected   *guardedNamespaces
	infMu       sync.Mutex
	inf         *clusterInformers
	infFailedAt time.Time
	// closed: Close ran (LRU eviction, kubeconfig rotation); a request still holding this bundle starts no informers on it.
	closed bool
	// noInformers: the overview informers never start here (ServiceOptions.NoInformers); readers list instead.
	noInformers bool
	// sharesChecks: this cluster's screens share an allowed read check by group (shared_read_checks.go).
	sharesChecks bool
	// grants is the running watch of this cluster's RBAC objects, if any, grantsFailedAt when kubeast:cache was last
	// refused them and grantsClosed that Close ran (grant_watch.go).
	grantMu        sync.Mutex
	grants         *grantWatch
	grantsFailedAt time.Time
	grantsClosed   bool
}

// Close stops the bundle's informers (LRU eviction, kubeconfig rotation) and keeps any from starting on it again.
func (b *clientBundle) Close() error {
	b.stopGrants()
	b.follows.close()
	b.infMu.Lock()
	defer b.infMu.Unlock()
	b.closed = true
	if b.inf != nil {
		b.inf.stopNow()
		b.inf = nil
	}
	return nil
}

// Service is the core Kubernetes service. It resolves a clientBundle per cluster
// from a cluster.Registry, building each lazily on first use. Context-less
// accessors target the registry's default cluster; the *For(ctx) variants
// target the cluster carried in the request context.
type Service struct {
	registry cluster.Registry
	gitops   gitops.Config
	// bundles is an LRU pool of per-cluster client bundles (step 15): with many
	// clusters this bounds memory — the least-recently-used cluster is evicted
	// (and Closed) instead of holding every bundle forever. Thread-safe.
	bundles       *lru.Cache[cluster.ID, *clientBundle]
	bundlesMu     sync.Mutex // guards lazy init of the pool
	buildSF       singleflight.Group
	maxClusters   int
	defaultBundle atomic.Pointer[clientBundle]

	// unreadableWarned are the clusters and causes NamesUnreadable has logged, so one cause is logged once.
	unreadableWarned sync.Map

	// shares is what each cluster reads of the metrics and log stores by address, kept a few seconds
	// (storeshare.go): a store read by several clusters is read only by one that has its cluster value.
	shares storeShares

	// health tracks per-cluster reachability in memory for fail-fast (step 15).
	health *clusterHealth
	// appTables is what the application filter remembers (app_table.go).
	appTables appTables
	// healthRead is HealthCheck's last read of the default cluster, which every caller shares.
	healthRead healthReading
	// promQ coalesces + caches Prometheus queries per cluster (step 15).
	promQ *promQueryCache
	// promCut is promQ for the answers the console's and the query pool's reads cut at some series (prometheus_cut.go); nil reads only.
	promCut *promCutCache
	// limiters holds per-cluster rate limiters + circuit breakers (step 15).
	limiters *clusterLimiters
	// accessChecks is one access question to the cluster at a time per identity and question; accessAnswers its answers.
	accessChecks  flight.Group[bool]
	accessAnswers accessAnswers
	answered      answeredChecks
	// grantWatchOn: the clusters' RBAC is watched, so answers are dropped when it changes (EnableGrantWatch);
	// grantSubs are told each drop (grant_watch.go).
	grantWatchOn atomic.Bool
	grantMu      sync.Mutex
	grantSubs    []GrantChange
	// podClock and podBuildStep stand in for the clock and watch the shared pods answers' builds in tests (pods_share.go)
	podClock     func() time.Time
	podSyncWait  time.Duration // 0: podPageSyncWait; tests shorten it
	podBuildStep func(key, step string)

	watchEnabled bool

	cache *cache.Cache

	// changes tells the other replicas of a cluster this one invalidated (internal/clustersync).
	changes ChangeNotifier

	// These discovery caches are PER CLUSTER — Gateway/DRA CRD versions and the
	// API-resource set differ between clusters, so they're keyed by cluster.ID to
	// stop one cluster's discovery from being served for another.
	// resolveCache: group/resource → served version (apiversion.go), keyed by
	// cluster id + group/resource.
	resolveMu    sync.RWMutex
	resolveReads flight.Group[resolvedEntry]
	resolveCache map[string]resolvedEntry

	apiResourcesMu    sync.RWMutex
	apiResourcesCache map[cluster.ID][]metav1.APIResourceList
	apiResourcesAt    map[cluster.ID]time.Time
	apiResourcesRead  map[cluster.ID]time.Time // when the lists were read, which apiResourcesAt shortens for a partial answer
	// apiResourcesFailed: the API groups of that read that did not answer (an aggregated API whose server is down)
	apiResourcesFailed map[cluster.ID][]string
	apiResourcesAgain  map[cluster.ID]bool // a request named what the lists lack: the next read asks the cluster
	// apiResourcesSF is one discovery read per cluster at a time; apiResourcesGen moves when the caches are cleared, so
	// a read that started before is not kept.
	apiResourcesSF  singleflight.Group
	apiResourcesGen uint64

	// changesFlight is one read of the Timeline's changes per identity, grant and window at a time (timeline_changes.go).
	changesFlight singleflight.Group
}

var errNotLoaded = fmt.Errorf("kubeconfig not loaded")

// ServiceOptions carries the step-15 load / failure-isolation knobs. The zero
// value is valid (sensible defaults / feature off where 0 means off).
type ServiceOptions struct {
	MaxClusters    int           // LRU bundle pool size
	QueryCacheTTL  time.Duration // Prometheus query cache TTL; 0 = singleflight only
	RateLimitQPS   int           // per-cluster request rate; 0 = off
	RateLimitBurst int           // per-cluster burst
	ClientQPS      int           // client-go's rate to each cluster's API server; 0 = 100
	ClientBurst    int           // 0 = 200
	ReviewQPS      int           // the callers' access checks on a rate of their own; 0 = the client's
	ReviewBurst    int           // 0 = ReviewQPS
	BreakerFails   int           // open breaker after N consecutive fails; 0 = off
	BreakerOpen    time.Duration // breaker open duration before half-open; 0 = 30 s
	// ClusterHeaderWait ends a read of a cluster whose response headers do not come this long (readWait); 0 = no limit.
	ClusterHeaderWait time.Duration
	// Impersonation makes every API call carry the signed-in user as
	// Impersonate-User/-Group headers (Kubernetes user impersonation), so the
	// cluster authorizes and audits the person instead of Kubeast's credential.
	Impersonation bool
	// ExecCommands is the allow-list of credential plugins a registered
	// kubeconfig may run (cluster.CheckKubeconfigExec); they execute in this pod.
	ExecCommands []string
	// InstallNamespace is the namespace Kubeast runs in and NodeShellNamespace where node shells run (services/pkg/protectedns).
	InstallNamespace   string
	NodeShellNamespace string
	Gitops             gitops.Config // Argo CD guard (chart gitops.argocd)
	// SharedReadChecks shares a screen's allowed read check among people of the same groups, but on the clusters
	// SharedReadChecksExclude names (chart auth.impersonation.sharedReadChecks, shared_read_checks.go).
	SharedReadChecks        bool
	SharedReadChecksExclude []string
	// NoInformers keeps the overview informers from starting: a server of role "stream" serves no list, and whatever
	// would read them lists instead, as before the first sync.
	NoInformers bool
	// SharedNodeFeed lets the live node lists share the overview informer's node watch (chart
	// features.sharedWatch.nodes, shared_watch.go); off, the informer is client-go's own, as before.
	SharedNodeFeed bool
	// SharedNamespaceFeed is SharedNodeFeed for the namespace lists and the overview informer's namespaces (chart
	// features.sharedWatch.clusterScoped, shared_kinds.go).
	SharedNamespaceFeed bool
	// NoTimelineFollow has the Timeline read its lists again instead of following them (chart
	// multicluster.timelineFollow, follow.go).
	NoTimelineFollow bool
}

// impersonationEnabled and execCommands are read by buildClientBundle (set once
// in NewService), as clusterReadWait is.
var (
	impersonationEnabled bool
	execCommands         []string
	clientRates          rates
	informersOff         bool
	sharedNodeFeed       bool
	sharedNamespaceFeed  bool
	timelineFollowOff    bool
)

// rates are ServiceOptions' client rates, read by buildClientBundle.
type rates struct{ qps, burst, reviewQPS, reviewBurst int }

// NewService creates a K8s service backed by registry. Failure isolation: if no
// clusters are registered yet (pre-Setup) or the default cluster is unreachable
// at startup, the service still starts; bundles are built lazily on first use.
func NewService(ctx context.Context, registry cluster.Registry, watchEnabled bool, c *cache.Cache, opts ServiceOptions) (*Service, error) {
	impersonationEnabled = opts.Impersonation
	execCommands = opts.ExecCommands
	clientRates = rates{opts.ClientQPS, opts.ClientBurst, opts.ReviewQPS, opts.ReviewBurst}
	installNamespace, nodeShellNamespace = opts.InstallNamespace, opts.NodeShellNamespace
	informersOff = opts.NoInformers
	timelineFollowOff = opts.NoTimelineFollow
	clusterReadWait = opts.ClusterHeaderWait
	sharedNodeFeed = opts.SharedNodeFeed
	sharedNamespaceFeed = opts.SharedNamespaceFeed
	podTrackingAnnotation = opts.Gitops.TrackingAnnotation
	sharedReadChecks.on, sharedReadChecks.exclude = opts.SharedReadChecks, opts.SharedReadChecksExclude
	switch {
	case opts.SharedReadChecks && opts.Impersonation:
		slog.Info("k8s: allowed read checks of screens are shared by group", "user_prefix", groupCheckUserPrefix, "excluded_clusters", opts.SharedReadChecksExclude)
	case opts.SharedReadChecks:
		slog.Warn("k8s: shared read checks need auth.impersonation.enabled; every check is asked as Kubeast's own credential, as before")
	}
	s := &Service{
		registry:          registry,
		gitops:            opts.Gitops,
		watchEnabled:      watchEnabled,
		cache:             c,
		maxClusters:       opts.MaxClusters,
		health:            newClusterHealth(opts.BreakerFails, opts.BreakerOpen),
		promQ:             newPromQueryCache(opts.QueryCacheTTL),
		promCut:           newPromCutCache(opts.QueryCacheTTL),
		limiters:          newClusterLimiters(opts.RateLimitQPS, opts.RateLimitBurst),
		resolveCache:      map[string]resolvedEntry{},
		apiResourcesCache: map[cluster.ID][]metav1.APIResourceList{},
		apiResourcesAt:    map[cluster.ID]time.Time{},
		apiResourcesRead:  map[cluster.ID]time.Time{},
	}

	s.warnUnknownExcludes(ctx)
	defaultID, err := registry.Default(ctx)
	if err != nil {
		// Not configured yet: no clusters registered (ErrNotFound), the schema
		// is still being created by auth-service, or the DB is booting. Start
		// anyway — bundles resolve lazily once a cluster is registered.
		if !errors.Is(err, cluster.ErrNotFound) {
			slog.Warn("k8s: cluster registry not ready at startup, continuing", "err", err)
		} else {
			slog.Info("k8s: no clusters registered yet; starting unconfigured")
		}
		return s, nil
	}
	if b, err := s.For(ctx, defaultID); err != nil {
		slog.Warn("k8s: default cluster unreachable at startup, continuing",
			"cluster", defaultID, "err", err)
	} else {
		s.defaultBundle.Store(b)
	}
	return s, nil
}

// podTrackingAnnotation is the configured Argo CD tracking annotation a pod row keeps the value of (set once by
// NewService; empty is Argo CD's own).
var podTrackingAnnotation string

// buildClientBundle constructs a clientBundle from cluster.Info. The connection
// mode is chosen by which field is set. No connection test is performed — the
// build is lazy and the first API call surfaces an unreachable cluster.
func buildClientBundle(info cluster.Info) (*clientBundle, error) {
	var (
		cfg *rest.Config
		err error
	)
	switch {
	case info.InCluster:
		cfg, err = rest.InClusterConfig()
		if err != nil {
			return nil, fmt.Errorf("in-cluster config: %w", err)
		}
	case info.KubeconfigBlob != "":
		// A credential plugin named by the kubeconfig runs in this pod: only
		// allow-listed commands, and no static cloud keys.
		if err := cluster.CheckKubeconfigExec(info.KubeconfigBlob, execCommands); err != nil {
			return nil, fmt.Errorf("kubeconfig blob: %w", err)
		}
		cfg, err = clientcmd.RESTConfigFromKubeConfig([]byte(info.KubeconfigBlob))
		if err != nil {
			return nil, fmt.Errorf("kubeconfig blob: %w", err)
		}
	case info.KubeconfigPath != "":
		cfg, err = clientcmd.BuildConfigFromFlags("", info.KubeconfigPath)
		if err != nil {
			return nil, fmt.Errorf("kubeconfig %s: %w", info.KubeconfigPath, err)
		}
	default:
		home, _ := os.UserHomeDir()
		path := filepath.Join(home, ".kube", "config")
		cfg, err = clientcmd.BuildConfigFromFlags("", path)
		if err != nil {
			return nil, fmt.Errorf("default kubeconfig: %w", err)
		}
	}

	cfg.QPS, cfg.Burst = 100, 200
	if clientRates.qps > 0 {
		cfg.QPS = float32(clientRates.qps)
	}
	if clientRates.burst > 0 {
		cfg.Burst = clientRates.burst
	}
	cfg.Wrap(func(rt http.RoundTripper) http.RoundTripper { return answerNotice{base: rt, id: info.ID} })
	// A read waits clusterReadWait for the API server to start its answer, kubeast:cache's too (cluster_read_wait.go).
	var serverPath string
	if u, _, err := rest.DefaultServerUrlFor(cfg); err == nil {
		serverPath = u.Path
	}
	wait := clusterReadWait
	cfg.Wrap(func(rt http.RoundTripper) http.RoundTripper { return newReadWait(rt, info.ID, serverPath, wait) })
	// The overview informers run outside any user request: with impersonation
	// on they act as a fixed viewer identity instead of the per-request user
	// the wrapped transport adds.
	cacheCfg := rest.CopyConfig(cfg)
	if impersonationEnabled {
		id := string(info.ID)
		wrapPerson(cfg, id)
		cacheCfg.Impersonate = rest.ImpersonationConfig{UserName: overviewCacheUser, Groups: []string{auth.GroupAuthenticated, auth.GroupViewer}}
	}
	// the token bucket kubernetes.NewForConfig would make, its waits counted under limiter="cache"
	cacheCfg.RateLimiter = newCachedRate(cacheCfg.QPS, cacheCfg.Burst, clientWait.forCache())
	cacheClient, err := kubernetes.NewForConfig(cacheCfg)
	if err != nil {
		return nil, fmt.Errorf("create cache clientset: %w", err)
	}
	// Inside the recording, so a refused request is listed for the call as the cluster's own refusal is.
	protected := protectedFor(info, cacheClient)
	cfg.Wrap(func(rt http.RoundTripper) http.RoundTripper {
		return &guardedTransport{base: rt, rules: protected, clusterID: string(info.ID)}
	})
	// A request recorded for an AI tool call (accesstrail) goes out with its own Audit-ID.
	cfg.Wrap(kubetrail.RoundTripper)
	// on a copy, so the dynamic client and UserRESTConfigFor keep rates of their own as before
	userCfg := rest.CopyConfig(cfg)
	userCfg.RateLimiter = newTurnLimiter(cfg.QPS, cfg.Burst, clientWait.forLimiter(limiterUser))
	clientset, err := kubernetes.NewForConfig(userCfg)
	if err != nil {
		return nil, fmt.Errorf("create clientset: %w", err)
	}
	authz := clientset.AuthorizationV1()
	if clientRates.reviewQPS > 0 {
		// the same wrapped transports, so a review carries the caller's impersonation as before
		reviewCfg := rest.CopyConfig(cfg)
		reviewCfg.QPS, reviewCfg.Burst = float32(clientRates.reviewQPS), max(clientRates.reviewBurst, clientRates.reviewQPS)
		reviewCfg.RateLimiter = newTurnLimiter(reviewCfg.QPS, reviewCfg.Burst, clientWait.forLimiter(limiterReview))
		reviews, err := kubernetes.NewForConfig(reviewCfg)
		if err != nil {
			return nil, fmt.Errorf("create review clientset: %w", err)
		}
		authz = reviews.AuthorizationV1()
	}
	dynClient, err := dynamic.NewForConfig(cfg)
	if err != nil {
		return nil, fmt.Errorf("create dynamic client: %w", err)
	}
	ownCfg := rest.CopyConfig(cfg)
	ownCfg.QPS, ownCfg.RateLimiter = -1, nil
	ownVersion, err := discovery.NewDiscoveryClientForConfig(ownCfg)
	if err != nil {
		return nil, fmt.Errorf("create own version client: %w", err)
	}
	promExt, promSvc := promSourceFromInfo(info)
	b := &clientBundle{
		clientset:     clientset,
		authz:         authz,
		dynamic:       dynClient,
		discovery:     clientset.Discovery(),
		ownVersion:    ownVersion,
		ownDiscovery:  ownVersion,
		restConfig:    cfg,
		prom:          &promCache{},
		promExt:       promExt,
		promSvc:       promSvc,
		promValued:    promValued(info),
		logStore:      logStoreFromInfo(info),
		traceStore:    traceStoreFromInfo(info),
		labelNames:    labelNamesOf(info, true),
		cost:          &costCache{},
		configVersion: info.ConfigVersion,
		id:            info.ID,
		protected:     protected,
		cacheClient:   cacheClient,
		noInformers:   informersOff,
		follows:       followers{on: !informersOff && !timelineFollowOff, cluster: info.ID},
	}
	if impersonationEnabled {
		listDyn, err := dynamic.NewForConfig(cacheCfg)
		if err != nil {
			return nil, fmt.Errorf("create list dynamic client: %w", err)
		}
		b.cacheConfig, b.listClient, b.listDynamic = cacheCfg, cacheClient, listOnlyDynamic{d: listDyn}
	}
	b.sharesChecks = sharesChecksOn(info.ID)
	b.keepPagesWhileFollowing()
	return b, nil
}

// wrapPerson makes cfg's requests go out as the person in their context, and a shared read check under it
// (groupCheckTransport, wrapped first so it sees the person's headers). Kubeast's own reads are looked for under the
// path of cfg's server URL, which client-go puts before every request's path (the base URL of its REST clients).
func wrapPerson(cfg *rest.Config, id string) {
	var serverPath string
	if base, _, err := rest.DefaultServerUrlFor(cfg); err == nil {
		serverPath = base.Path
	}
	cfg.Wrap(func(rt http.RoundTripper) http.RoundTripper { return groupCheckTransport{base: rt} })
	cfg.Wrap(func(rt http.RoundTripper) http.RoundTripper {
		return auth.ImpersonationRoundTripperAt(rt, id, serverPath)
	})
}

// pool lazily builds the LRU client-bundle pool. Lazy so a zero-value Service
// (used in unit tests) needs no constructor; the evict callback Closes the
// bundle being dropped.
func (s *Service) pool() *lru.Cache[cluster.ID, *clientBundle] {
	s.bundlesMu.Lock()
	defer s.bundlesMu.Unlock()
	if s.bundles == nil {
		max := s.maxClusters
		if max <= 0 {
			max = 20
		}
		s.bundles, _ = lru.NewWithEvict(max, func(_ cluster.ID, b *clientBundle) {
			_ = b.Close()
		})
	}
	return s.bundles
}

// For returns the client bundle for cluster id, building and caching it on first
// access from the registry. Concurrent first-access is de-duplicated via
// singleflight so two requests don't each build a bundle.
func (s *Service) For(ctx context.Context, id cluster.ID) (*clientBundle, error) {
	if b, ok := s.pool().Get(id); ok && !s.retryStores(ctx, b, id) {
		return b, nil
	}
	v, err, _ := s.buildSF.Do(string(id), func() (interface{}, error) {
		if b, ok := s.pool().Get(id); ok { // another goroutine just built it
			return b, nil
		}
		// everyone waiting for this cluster gets this build, so the one who started it leaving does not fail it
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), storesReadLimit)
		defer cancel()
		info, err := s.registry.Get(ctx, id)
		if err != nil {
			return nil, fmt.Errorf("registry.Get(%s): %w", id, err)
		}
		b, err := buildClientBundle(*info)
		if err != nil {
			return nil, &bundleBuildError{id: id, err: err}
		}
		s.loadStores(ctx, b, id)
		if info.SecretUnreadable {
			b.storesRetryAt.Store(time.Now().Add(storesRetryAfter).UnixNano())
		}
		s.pool().Add(id, b)
		return b, nil
	})
	if err != nil {
		return nil, err
	}
	return v.(*clientBundle), nil
}

// bundleBuildError is a cluster's client bundle that could not be made from what the registry gave (its kubeconfig). Its
// text is as it was ("build bundle(<id>): <cause>"); the cause may quote the kubeconfig, so a log that does not need it
// names only the kind (errors.As).
type bundleBuildError struct {
	id  cluster.ID
	err error
}

func (e *bundleBuildError) Error() string { return fmt.Sprintf("build bundle(%s): %v", e.id, e.err) }
func (e *bundleBuildError) Unwrap() error { return e.err }

// DefaultClusterID is the registry's default cluster: what a request without
// ?cluster= targets.
func (s *Service) DefaultClusterID(ctx context.Context) (cluster.ID, error) {
	return s.registry.Default(ctx)
}

// Default returns the bundle for the registry's default cluster.
func (s *Service) Default(ctx context.Context) (*clientBundle, error) {
	id, err := s.registry.Default(ctx)
	if err != nil {
		return nil, err
	}
	return s.For(ctx, id)
}

// ForCtx returns the bundle for the cluster carried in ctx, or the default
// cluster when none is set.
func (s *Service) ForCtx(ctx context.Context) (*clientBundle, error) {
	if id, ok := cluster.FromContext(ctx); ok && id != "" {
		return s.For(ctx, id)
	}
	return s.Default(ctx)
}

// ClusterKubeconfig returns the kubeconfig blob for cluster id, for tool-server's
// runtime per-cluster kubectl (step 14). inCluster=true means the cluster is
// reached via the in-cluster ServiceAccount and needs no kubeconfig file.
func (s *Service) ClusterKubeconfig(ctx context.Context, id cluster.ID) (blob string, inCluster bool, err error) {
	info, err := s.registry.Get(ctx, id)
	if err != nil {
		return "", false, err
	}
	if info.InCluster || info.IsSelfCluster {
		return "", true, nil
	}
	// tool-server hands this blob to kubectl, which runs its credential plugin
	// in that pod: apply the same allow-list before serving it.
	if err := cluster.CheckKubeconfigExec(info.KubeconfigBlob, execCommands); err != nil {
		return "", false, err
	}
	return info.KubeconfigBlob, false, nil
}

// ChangeNotifier tells the other replicas that this one invalidated a cluster (internal/clustersync).
type ChangeNotifier interface {
	Changed(id cluster.ID)
}

// SetChangeNotifier makes Invalidate tell the other replicas; without one it acts on this replica only.
func (s *Service) SetChangeNotifier(n ChangeNotifier) { s.changes = n }

// Invalidate drops a cluster's cached bundle (e.g. after a kubeconfig rotation)
// so the next access rebuilds it from the registry — no rollout required.
func (s *Service) Invalidate(id cluster.ID) {
	s.dropBundle(id)
	s.invalidateCaches()
	if s.changes != nil {
		s.changes.Changed(id)
	}
}

// DropCluster is Invalidate for a change another replica took. That replica flushed the cache in Redis, so this one
// flushes only a cache of its own (Redis did not answer at start) and tells no one.
func (s *Service) DropCluster(id cluster.ID) {
	s.dropBundle(id)
	s.dropDerivedCaches()
	if s.cache != nil && !s.cache.IsConnected() {
		_ = s.cache.FlushAll(context.Background())
	}
}

// ClusterVersions is the config_version each cluster this process keeps a bundle of was built from.
func (s *Service) ClusterVersions() map[cluster.ID]int64 {
	p := s.pool()
	out := make(map[cluster.ID]int64, p.Len())
	for _, id := range p.Keys() {
		if b, ok := p.Peek(id); ok {
			out[id] = b.configVersion
		}
	}
	return out
}

// ClientOf is the cluster a request reads and the registry config_version its client was built from, the same on every
// replica that built it from the same registration; false when no client is built.
func (s *Service) ClientOf(ctx context.Context) (cluster.ID, int64, bool) {
	if s == nil {
		return "", 0, false
	}
	b := s.bundleForCtx(ctx)
	if b == nil {
		return "", 0, false
	}
	return b.id, b.configVersion, true
}

// DropStale is Invalidate for a change read from the registry's versions (internal/clustersync): the bundle of id built
// from builtFrom goes, a bundle built since stays. No replica may have been told of the change, so the cache goes
// everywhere, as on the replica auth-service tells; the others are not told, each reads the versions itself.
func (s *Service) DropStale(id cluster.ID, builtFrom int64) {
	p := s.pool()
	if b, ok := p.Peek(id); ok && b.configVersion == builtFrom {
		p.Remove(id) // evict callback Closes the bundle
	}
	s.defaultBundle.Store(nil)
	s.MarkClusterUp(id)
	s.invalidateCaches()
	s.warnUnknownExcludesSoon()
}

func (s *Service) dropBundle(id cluster.ID) {
	s.pool().Remove(id) // evict callback Closes the bundle
	s.defaultBundle.Store(nil)
	// Reset the breaker: invalidation (e.g. a kubeconfig rotation that fixes a
	// down cluster) gives the cluster a fresh chance, so the next request is
	// actually tried instead of fail-fast 503'd until the next health poll.
	s.MarkClusterUp(id)
	s.warnUnknownExcludesSoon()
}

// defaultClientBundle resolves (and caches) the default cluster's bundle for the
// context-less accessors. Returns nil when nothing is configured yet.
func (s *Service) defaultClientBundle() *clientBundle {
	if b := s.defaultBundle.Load(); b != nil {
		return b
	}
	b, err := s.Default(context.Background())
	if err != nil {
		return nil
	}
	s.defaultBundle.Store(b)
	return b
}

// invalidateCaches clears state derived from a clientBundle, and the cache.
func (s *Service) invalidateCaches() {
	s.dropDerivedCaches()
	if s.cache != nil {
		// Best-effort: ignore errors from Redis flush.
		_ = s.cache.FlushAll(context.Background())
	}
}

// dropDerivedCaches clears the discovery, Prometheus, access check and health answers this process keeps.
func (s *Service) dropDerivedCaches() {
	s.apiResourcesMu.Lock()
	s.apiResourcesCache = map[cluster.ID][]metav1.APIResourceList{}
	s.apiResourcesAt = map[cluster.ID]time.Time{}
	s.apiResourcesRead = map[cluster.ID]time.Time{}
	s.apiResourcesFailed = map[cluster.ID][]string{}
	s.apiResourcesGen++
	s.apiResourcesMu.Unlock()

	s.invalidateResolveCache()
	s.forgetHealthRead()

	s.promQ.clear()
	s.promCut.clear()
	s.accessAnswers.clear()
	s.shares.clear()
}

// --- Context-less accessors (default cluster) ---

// RESTConfig returns the default cluster's REST config (WebSocket/exec handlers).
func (s *Service) RESTConfig() *rest.Config {
	b := s.defaultClientBundle()
	if b == nil {
		return nil
	}
	return b.restConfig
}

// Clientset returns the default cluster's kubernetes clientset.
func (s *Service) Clientset() *kubernetes.Clientset {
	b := s.defaultClientBundle()
	if b == nil {
		return nil
	}
	return b.clientset
}

// Dynamic returns the default cluster's dynamic client.
func (s *Service) Dynamic() dynamic.Interface {
	b := s.defaultClientBundle()
	if b == nil {
		return nil
	}
	return b.dynamic
}

// Discovery returns the default cluster's discovery client.
func (s *Service) Discovery() discovery.DiscoveryInterface {
	b := s.defaultClientBundle()
	if b == nil {
		return nil
	}
	return b.discovery
}

// RestConfig returns the default cluster's REST config (SPDY/exec).
func (s *Service) RestConfig() *rest.Config { return s.RESTConfig() }

// --- Context-aware accessors (cluster from ctx) ---

// ClientsetFor returns the clientset for the cluster carried in ctx.
func (s *Service) ClientsetFor(ctx context.Context) (*kubernetes.Clientset, error) {
	b, err := s.ForCtx(ctx)
	if err != nil {
		return nil, err
	}
	return b.clientset, nil
}

// DynamicFor returns the dynamic client for the cluster carried in ctx.
func (s *Service) DynamicFor(ctx context.Context) (dynamic.Interface, error) {
	b, err := s.ForCtx(ctx)
	if err != nil {
		return nil, err
	}
	return b.dynamic, nil
}

// DiscoveryFor returns the discovery client for the cluster carried in ctx.
func (s *Service) DiscoveryFor(ctx context.Context) (discovery.DiscoveryInterface, error) {
	b, err := s.ForCtx(ctx)
	if err != nil {
		return nil, err
	}
	return b.discovery, nil
}

// RESTConfigFor returns the REST config for the cluster carried in ctx.
func (s *Service) RESTConfigFor(ctx context.Context) (*rest.Config, error) {
	b, err := s.ForCtx(ctx)
	if err != nil {
		return nil, err
	}
	return b.restConfig, nil
}

// ReviewsFor is the caller's access checks on the cluster in ctx, on the reviews' own rate when one is set.
func (s *Service) ReviewsFor(ctx context.Context) (authorizationv1client.SelfSubjectAccessReviewInterface, error) {
	b, err := s.ForCtx(ctx)
	if err != nil {
		return nil, err
	}
	return b.authz.SelfSubjectAccessReviews(), nil
}

// ErrNoUser is returned by UserRESTConfigFor when impersonation is on but ctx
// carries no signed-in user: nothing may then act as the service account.
var ErrNoUser = errors.New("no signed-in user in context")

// UserRESTConfigFor returns a REST config that acts as the user in ctx even
// for requests issued outside ctx. The per-request round tripper impersonates
// only when the request's own context carries the user; a library that calls
// the API with its own context (the Helm SDK) would otherwise be refused
// (auth.ErrNoPerson). The identity is pinned on a copy of the cluster config,
// the same way the overview cache pins its fixed identity, and the pinned
// transport hands it to the per-request one (auth.WithPinnedPerson).
func (s *Service) UserRESTConfigFor(ctx context.Context) (*rest.Config, error) {
	b, err := s.ForCtx(ctx)
	if err != nil {
		return nil, err
	}
	p, ok := auth.FromContext(ctx)
	if !impersonationEnabled && !ok {
		return b.restConfig, nil
	}
	if !ok {
		return nil, ErrNoUser
	}
	cfg := rest.CopyConfig(b.restConfig)
	if impersonationEnabled {
		user, groups := p.Impersonation(string(b.id))
		cfg.Impersonate = rest.ImpersonationConfig{UserName: user, Groups: groups}
	}
	// This config's callers send their own contexts, which the bundle's check cannot read a user from, nor the breaker
	// the request's record of its calls.
	calls, _ := ctx.Value(clusterCallsKey{}).(*ClusterCalls)
	cfg.Wrap(func(rt http.RoundTripper) http.RoundTripper {
		return &guardedTransport{base: rt, rules: b.protected, clusterID: string(b.id), pinned: &p, calls: calls}
	})
	return cfg, nil
}

// --- Internal context-aware accessors (value-or-nil) ---
//
// These mirror the context-less accessors but target the cluster carried in
// ctx, returning nil when the cluster is unknown/unreachable. Service methods
// already nil-check the result (errNotLoaded), so an unknown cluster degrades
// to "not loaded" rather than panicking.

// bundleForCtx returns the bundle for the cluster in ctx, or the cached default
// bundle when none is set. Returns nil on any error so callers degrade to
// errNotLoaded. Uses defaultClientBundle for the no-cluster case so it never
// touches the registry when the default is already resolved.
func (s *Service) bundleForCtx(ctx context.Context) *clientBundle {
	if id, ok := cluster.FromContext(ctx); ok && id != "" {
		b, err := s.For(ctx, id)
		if err != nil {
			return nil
		}
		return b
	}
	return s.defaultClientBundle()
}

// clientsetCtx is the clientset of the cluster in ctx; a context of SharedListReader reads with its kubeast:cache client.
func (s *Service) clientsetCtx(ctx context.Context) *kubernetes.Clientset {
	if b := s.bundleForCtx(ctx); b != nil {
		if readsAsCache(ctx) {
			return b.listClient
		}
		return b.clientset
	}
	return nil
}

// discoveryClient is the identity that service discovery (Prometheus, OpenCost)
// runs as: the overview cache's fixed viewer (informer_cache.go), which may
// list Services everywhere, so one caller's rights never decide what the
// whole cluster remembers; the bundle's own clientset when no cache identity
// was set up (tests). The reads themselves still go out as the caller.
func (s *Service) discoveryClient(ctx context.Context) kubernetes.Interface {
	b := s.bundleForCtx(ctx)
	if b == nil {
		return nil
	}
	if b.cacheClient != nil {
		return b.cacheClient
	}
	if b.clientset != nil {
		return b.clientset
	}
	return nil
}

// clusterCacheKey namespaces a (shared Redis) cache key by the ctx cluster and
// by the signed-in identity (auth.TokenPayload.CacheIdentity), so a value read
// for one cluster or one user — overview totals, resource YAML, dependency
// graph — is never served for another. Falls back to "default" when no cluster
// is in ctx (the server's default-cluster fallback).
func (s *Service) clusterCacheKey(ctx context.Context, key string) string {
	id := string(ctxClusterID(ctx))
	if p, ok := auth.FromContext(ctx); ok {
		return id + "|" + key + "|as:" + p.CacheIdentity(id)
	}
	return id + "|" + key
}

// IdentityCacheKey is clusterCacheKey for a handler that caches an answer it
// read as the caller.
func (s *Service) IdentityCacheKey(ctx context.Context, key string) string {
	return s.clusterCacheKey(ctx, key)
}

// dropCached removes key for every identity that cached it, after a write
// changed what it holds.
func (s *Service) dropCached(ctx context.Context, key string) {
	s.cache.Delete(ctx, s.clusterCacheKey(ctx, key))
	s.cache.DeletePattern(ctx, string(ctxClusterID(ctx))+"|"+key+"|as:*")
}

// ctxClusterID is the cluster carried in ctx, or the default-cluster id when
// none is set. Used to key the per-cluster in-memory discovery caches.
func ctxClusterID(ctx context.Context) cluster.ID {
	if id, ok := cluster.FromContext(ctx); ok && id != "" {
		return id
	}
	return "default"
}

func (s *Service) dynamicCtx(ctx context.Context) dynamic.Interface {
	if b := s.bundleForCtx(ctx); b != nil {
		return b.dynamic
	}
	return nil
}

// listDynamicCtx is the dynamic client of the cluster in ctx for a list read: a context of SharedListReader reads with
// the list-only kubeast:cache client (every call but List refused, nothing sent; never the person's client), any other
// with the person's. The calls that write, get, describe or watch take dynamicCtx, which reads no mark.
func (s *Service) listDynamicCtx(ctx context.Context) dynamic.Interface {
	b := s.bundleForCtx(ctx)
	if b == nil {
		return nil
	}
	if readsAsCache(ctx) {
		if b.listDynamic == nil {
			return listOnlyDynamic{}
		}
		return b.listDynamic
	}
	return b.dynamic
}

func (s *Service) discoveryCtx(ctx context.Context) discovery.DiscoveryInterface {
	if b := s.bundleForCtx(ctx); b != nil {
		return b.discovery
	}
	return nil
}

func (s *Service) ownDiscoveryCtx(ctx context.Context) discovery.DiscoveryInterface {
	if b := s.bundleForCtx(ctx); b != nil && b.ownDiscovery != nil {
		return b.ownDiscovery
	}
	return s.discoveryCtx(ctx)
}

func (s *Service) restConfigCtx(ctx context.Context) *rest.Config {
	if b := s.bundleForCtx(ctx); b != nil {
		return b.restConfig
	}
	return nil
}

// DynamicForCtx returns the dynamic client for the cluster carried in ctx
// (value-or-nil), used by the WebSocket multiplexer's watch loop.
func (s *Service) DynamicForCtx(ctx context.Context) dynamic.Interface {
	return s.dynamicCtx(ctx)
}

// Cache returns the cache instance.
func (s *Service) Cache() *cache.Cache { return s.cache }

// WatchEnabled reports whether hot-reload is configured for this service.
func (s *Service) WatchEnabled() bool { return s.watchEnabled }

// healthReadBudget bounds HealthCheck's GET /version; healthReadEvery is how long one read's answer stands for every
// caller, so open tabs asking /health every 5 s cost one read per replica in that time however many they are.
const (
	healthReadBudget = 1500 * time.Millisecond
	healthReadEvery  = 5 * time.Second
)

// healthReading is the last answer of HealthCheck's read and the read under way.
type healthReading struct {
	mu      sync.Mutex
	at      time.Time
	err     error
	running *healthRun // nil when none is under way
	gen     uint64     // forgetHealthRead's count: a read started before the last one keeps no answer
}

// healthRun is one read: err is set before done closes.
type healthRun struct {
	done chan struct{}
	err  error
	gen  uint64
}

// HealthCheck says whether the default cluster's API server answered GET /version, asked as Kubeast itself. One read
// answers every caller for healthReadEvery; a caller waits for the read under way until its ctx ends, as finding the
// default cluster's bundle is not bounded by the read's own budget.
func (s *Service) HealthCheck(ctx context.Context) error {
	h := &s.healthRead
	h.mu.Lock()
	if !h.at.IsZero() && time.Since(h.at) < healthReadEvery {
		err := h.err
		h.mu.Unlock()
		return err
	}
	run := h.running
	if run == nil {
		run = &healthRun{done: make(chan struct{}), gen: h.gen}
		h.running = run
		go s.runHealthRead(run)
	}
	h.mu.Unlock()
	select {
	case <-run.done:
		return run.err
	case <-ctx.Done():
		return ctx.Err()
	}
}

// runHealthRead answers run and, unless forgetHealthRead came meanwhile, keeps its answer for the next callers.
func (s *Service) runHealthRead(run *healthRun) {
	defer close(run.done)
	defer func() {
		if r := recover(); r != nil {
			slog.Error("health read panicked", "panic", r, "stack", string(debug.Stack()))
			run.err = fmt.Errorf("health read panicked: %v", r)
		}
		h := &s.healthRead
		h.mu.Lock()
		h.running = nil
		if run.gen == h.gen {
			h.at, h.err = time.Now(), run.err
		}
		h.mu.Unlock()
	}()
	run.err = s.readHealth()
}

// forgetHealthRead drops the kept answer when a cluster is dropped, as the default may be the one: a read under way
// still answers those waiting on it, and its answer is not kept, so the next call reads again — one read at a time.
func (s *Service) forgetHealthRead() {
	h := &s.healthRead
	h.mu.Lock()
	h.at, h.err = time.Time{}, nil
	h.gen++
	h.mu.Unlock()
}

// readHealth is one GET /version of the default cluster within healthReadBudget once its bundle is found, through the
// bundle's own client, which waits behind no one's requests.
func (s *Service) readHealth() error {
	b := s.defaultClientBundle()
	if b == nil {
		return errNotLoaded
	}
	vr := b.versionReader()
	if vr == nil {
		return errNotLoaded
	}
	ctx, cancel := context.WithTimeout(auth.AsKubeast(context.Background()), healthReadBudget)
	defer cancel()
	_, err := vr.ServerVersionWithContext(ctx)
	return err
}

// --- Generic resource operations ---

// GetResource fetches a single resource by GVR.
func (s *Service) GetResource(ctx context.Context, gvr schema.GroupVersionResource, namespace, name string) (*unstructured.Unstructured, error) {
	dyn := s.dynamicCtx(ctx)
	if dyn == nil {
		return nil, errNotLoaded
	}
	if namespace != "" {
		return dyn.Resource(gvr).Namespace(namespace).Get(ctx, name, metav1.GetOptions{})
	}
	return dyn.Resource(gvr).Get(ctx, name, metav1.GetOptions{})
}

// ListResources lists resources by GVR.
func (s *Service) ListResources(ctx context.Context, gvr schema.GroupVersionResource, namespace string, opts metav1.ListOptions) (*unstructured.UnstructuredList, error) {
	dyn := s.listDynamicCtx(ctx)
	if dyn == nil {
		return nil, errNotLoaded
	}
	if namespace != "" {
		return dyn.Resource(gvr).Namespace(namespace).List(ctx, opts)
	}
	return dyn.Resource(gvr).List(ctx, opts)
}

// DeleteResource deletes a resource by GVR.
func (s *Service) DeleteResource(ctx context.Context, gvr schema.GroupVersionResource, namespace, name string) error {
	dyn := s.dynamicCtx(ctx)
	if dyn == nil {
		return errNotLoaded
	}
	if namespace != "" {
		return dyn.Resource(gvr).Namespace(namespace).Delete(ctx, name, metav1.DeleteOptions{})
	}
	return dyn.Resource(gvr).Delete(ctx, name, metav1.DeleteOptions{})
}

// PatchResource applies a strategic merge patch.
func (s *Service) PatchResource(ctx context.Context, gvr schema.GroupVersionResource, namespace, name string, data []byte) (*unstructured.Unstructured, error) {
	dyn := s.dynamicCtx(ctx)
	if dyn == nil {
		return nil, errNotLoaded
	}
	pt := types.StrategicMergePatchType
	if namespace != "" {
		return dyn.Resource(gvr).Namespace(namespace).Patch(ctx, name, pt, data, metav1.PatchOptions{FieldManager: "k8s-service"})
	}
	return dyn.Resource(gvr).Patch(ctx, name, pt, data, metav1.PatchOptions{FieldManager: "k8s-service"})
}

// CreateResource creates a resource from unstructured data.
func (s *Service) CreateResource(ctx context.Context, gvr schema.GroupVersionResource, namespace string, obj *unstructured.Unstructured) (*unstructured.Unstructured, error) {
	dyn := s.dynamicCtx(ctx)
	if dyn == nil {
		return nil, errNotLoaded
	}
	if namespace != "" {
		return dyn.Resource(gvr).Namespace(namespace).Create(ctx, obj, metav1.CreateOptions{FieldManager: "k8s-service"})
	}
	return dyn.Resource(gvr).Create(ctx, obj, metav1.CreateOptions{FieldManager: "k8s-service"})
}

// yamlCacheKey is what an object's YAML is kept under, before the cluster and the identity (clusterCacheKey). It names
// the group as kubectl does (services.serving.knative.dev, core's services): two groups may serve one plural name, and
// an object each of the same namespace and name.
func yamlCacheKey(gr schema.GroupResource, namespace, name string) string {
	return fmt.Sprintf("yaml|%s|%s|%s", gr, namespace, name)
}

// GetResourceYAML returns a resource as YAML string with caching.
func (s *Service) GetResourceYAML(ctx context.Context, gvr schema.GroupVersionResource, namespace, name string, forceRefresh bool) (string, error) {
	cacheKey := s.clusterCacheKey(ctx, yamlCacheKey(gvr.GroupResource(), namespace, name))

	if !forceRefresh {
		var cached string
		if s.cache.Get(ctx, cacheKey, &cached) {
			return cached, nil
		}
	}

	obj, err := s.GetResource(ctx, gvr, namespace, name)
	if err != nil {
		return "", err
	}

	// Remove managed fields for cleaner YAML
	obj.SetManagedFields(nil)

	data, err := json.Marshal(obj.Object)
	if err != nil {
		return "", err
	}

	yamlStr := jsonToYAML(data)
	s.cache.Set(ctx, cacheKey, yamlStr, 10*time.Second)
	return yamlStr, nil
}

// RawRequest performs a raw HTTP request to the K8s API.
func (s *Service) RawRequest(ctx context.Context, method, path string) ([]byte, int, error) {
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return nil, http.StatusServiceUnavailable, errNotLoaded
	}
	req := cs.RESTClient().Verb(method).AbsPath(path)
	result := req.Do(ctx)
	rawBody, err := result.Raw()
	if err != nil {
		// Surface the REAL HTTP status (e.g. 404 when the metrics.k8s.io API is
		// absent) instead of a blanket 500, so callers can degrade gracefully.
		// StatusCode stays 0 for transport-level errors → fall back to 500.
		var sc int
		result.StatusCode(&sc)
		if sc == 0 {
			sc = http.StatusInternalServerError
		}
		return rawBody, sc, err
	}
	var statusCode int
	result.StatusCode(&statusCode)
	return rawBody, statusCode, nil
}
