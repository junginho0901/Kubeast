package handler

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alerts"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/drain"
	nodedrains "github.com/junginho0901/kubeast/services/k8s-service-go/internal/drains"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/flight"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/helm"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/hygiene"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logfiles"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/netflows"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/nfm"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/nodeshells"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/recording"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/streamcap"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/tracing"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/ws"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
	"github.com/junginho0901/kubeast/services/pkg/probe"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// Handler holds the dependencies for HTTP handlers.
type Handler struct {
	// alertingSettings and alertingTarget serve the rule routes of alerting.mode b (alerting_gate.go); the target is
	// nil outside tests.
	alertingSettings alertingSettings
	alertingTarget   alertingTarget
	receiverTarget   receiverTarget // nil: the service
	svc              *k8s.Service
	cfg              config.Config
	auditStore       audit.Writer
	helmSvc          *helm.Service
	recorder         *recording.Manager // nil or disabled: terminals are not recorded
	// drains keeps node drain progress in the shared database (nil: drains answer 503).
	drains *nodedrains.Tracker
	// nodeShells keeps a row per open node shell, so another server deletes the pod of one whose server was killed
	// (nil: no rows, the pod ends at its deadline).
	nodeShells *nodeshells.Tracker
	// liveSessions ends long-lived answers with their session (nil: not checked).
	liveSessions *auth.LiveSessions
	// drain ends the terminals and followed logs when the server is replaced (nil: they are cut when it exits).
	drain *drain.Drain
	// leaving ends long-lived answers when the server starts to leave (nil: never).
	leaving *probe.Probe
	// engineStore and engineClusters are the alert engine's API (nil unless alerting.mode is c: its routes answer 404).
	engineStore    ruleStore
	engineClusters ruleClusters
	ownerLocks     ownerLocks
	// engineNotify is the engine's notification settings; alertContactSecrets the Secrets a contact point may name.
	engineNotify        notifyStore
	alertContactSecrets []string
	// alertSilenceMax is the longest silence, that of the alert store's.
	alertSilenceMax time.Duration
	// hygieneStore keeps cluster hygiene sign-offs (nil in tests: no history).
	hygieneStore hygiene.Store
	// sharedSwitch changes the shared live lists' off list (nil: the sharing is off and its route answers 404).
	sharedSwitch SharedSwitch
	// hygieneScan replaces svc.CollectHygiene in tests.
	hygieneScan func(ctx context.Context, opts k8s.HygieneOptions) (k8s.HygieneReport, error)
	// logFilePatterns are the files the log files view may read (parsed at boot).
	logFilePatterns logfiles.Patterns
	// logFileExec replaces the container exec in tests.
	logFileExec containerCommandFunc
	// logSearch reads the log store (nil: log search off).
	logSearch *logsearch.Searcher
	// tracing holds the trace link templates (Enabled false: no links).
	tracing tracing.Config
	// traceStore reads the trace store (nil: trace reads off).
	traceStore *traces.Store
	// profileStore reads the profile store (nil: profile reads off).
	profileStore *profiles.Store
	// netflows reads Hubble Relays (nil: network flows off).
	netflows *netflows.Store
	// netflowsCanI asks the cluster about the Relay's services/proxy,
	// netflowsDial picks the Relay's URL and client, netflowsNow is the
	// clock the window ends at, and netflowsLook fills in what flows leave
	// out (tests replace them).
	netflowsCanI func(ctx context.Context, t netflows.Target) (bool, error)
	netflowsDial func(ctx context.Context, t netflows.Target) (string, *http.Client, error)
	netflowsNow  func() time.Time
	netflowsLook netflows.Lookup
	// nfm reads Network Flow Monitor monitors (nil: off); nfmCanI replaces the list pods review in tests.
	nfm     *nfm.Store
	nfmCanI func(ctx context.Context, namespace string) (bool, error)
	// netdropsSrc replaces the Prometheus and cluster reads of NetworkDrops in tests (nil: svc).
	netdropsSrc netdropsSource
	// backendUsageSrc replaces the Prometheus and EndpointSlice reads of ServiceBackendUsage in tests (nil: svc).
	backendUsageSrc backendUsageSource
	// anomalySrc replaces the cluster and Prometheus reads of the narrowing in tests (nil: svc), anomalyNow its clock;
	// anomalyAnswers keeps its answers for features.anomalyRank.cacheSeconds.
	anomalySrc     anomalySource
	anomalyNow     func() time.Time
	anomalyAnswers anomalyAnswers
	// anomalyGraph replaces the narrowing's read of the namespace's Resource Graph in tests (nil: svc), read for the
	// call graph's order when features.callGraph is on.
	anomalyGraph func(ctx context.Context, namespace string) (map[string]interface{}, error)
	// alertStore reads the alert store (nil: alert reads off).
	alertStore *alerts.Store
	// logSearchCanI replaces the pods/log access review in tests.
	logSearchCanI func(ctx context.Context, namespace string) (bool, error)
	// sharedReads is one run at a time of each read Shared wraps.
	sharedReads flight.Group[*sharedAnswer]
	// keptReads is one run at a time of each read sharedForAll keeps.
	keptReads flight.Group[forAllAnswer]
	// sharedLists is one run at a time of each list read SharedList wraps; listReads says which (nil: none, as with
	// features.sharedWatch.listReads off).
	sharedLists flight.Group[*sharedAnswer]
	listReads   SharedListSwitch
	// firstRowsTable are the list routes the live lists' first rows read (shared_first_rows.go), filled as the routes are
	// registered; firstRowsOn says the first rows are on (SetFirstRows).
	firstRowsTable map[firstRowsKey]firstRowsRoute
	firstRowsOn    bool
	// watchLimits are the sockets' limits of live watches and watch starts, which the Helm releases' stream keeps to
	// too (nil in tests: none).
	watchLimits *ws.Multiplexer
	// streamCaps count each account's open terminals and followed logs on this server (nil in tests: no cap).
	streamCaps *streamcap.Caps
	// consoleGate holds the console's large store reads to the memory the server has (ConsoleReadRoom).
	consoleGateOnce sync.Once
	consoleGate     *byteGate
}

// SetRecorder turns on terminal session recording (internal/recording).
func (h *Handler) SetRecorder(m *recording.Manager) { h.recorder = m }

// SetDrains sets where node drains keep their progress.
func (h *Handler) SetDrains(t *nodedrains.Tracker) { h.drains = t }

// SetNodeShells sets where node shells keep their rows.
func (h *Handler) SetNodeShells(t *nodeshells.Tracker) { h.nodeShells = t }

// SetWatchLimits holds the Helm releases' stream to the multiplexer's live watches and its places for starting one.
func (h *Handler) SetWatchLimits(m *ws.Multiplexer) { h.watchLimits = m }

// SetLiveSessions sets what ends open terminals and followed streams when their session stops standing.
func (h *Handler) SetLiveSessions(s *auth.LiveSessions) { h.liveSessions = s }

// SetDrain sets what holds the terminals and followed logs while the server is being replaced.
func (h *Handler) SetDrain(d *drain.Drain) { h.drain = d }

// SetSharedSwitch sets what changes the shared live lists' off list (shared_watch.go).
func (h *Handler) SetSharedSwitch(s SharedSwitch) { h.sharedSwitch = s }

// SetLeaving sets what ends open terminals and followed streams when the server starts to leave (SIGTERM).
func (h *Handler) SetLeaving(p *probe.Probe) { h.leaving = p }

// New creates a new Handler. The helm service is derived from the same
// k8s.Service and cache so Helm SDK calls observe the kubeconfig
// hot-reload path already wired up in main.go.
func New(svc *k8s.Service, cfg config.Config, auditStore audit.Writer) *Handler {
	return &Handler{
		svc:        svc,
		cfg:        cfg,
		auditStore: auditStore,
		helmSvc:    helm.NewService(svc, svc.Cache(), cfg.HelmMaxHistory, cfg.HelmHookTimeout),
		streamCaps: streamcap.NewWithServerCap(cfg.MaxTerminalsPerAccount, cfg.MaxFollowedLogsPerAccount, cfg.MaxStreamsPerServer),
	}
}

// ModuleOn says whether the module (besides console) is on (chart modules.<name>.enabled): a route or a parameter only
// that module's screens use is served only while it is.
func (h *Handler) ModuleOn(name string) bool { return slices.Contains(h.cfg.ModulesEnabled(), name) }

// SetModulesOn sets the modules on besides console, as MODULES_ON does (the routes' tests build a Handler without a
// configuration).
func (h *Handler) SetModulesOn(names ...string) { h.cfg.ModulesOn = names }

// requirePermission checks that the authenticated user has the given GLOBAL
// permission (the "*" matrix entry) — use it for cluster-agnostic admin.*
// checks. Cluster-scoped resource handlers should use
// requirePermissionForCluster instead.
func (h *Handler) requirePermission(r *http.Request, perm string) error {
	payload, ok := auth.FromContext(r.Context())
	if !ok {
		return errSignedOut
	}
	if !payload.HasPermission(perm) {
		return h.denied(r, perm, fmt.Errorf("forbidden: requires %s permission", perm))
	}
	return nil
}

// requirePermissionForCluster checks that the authenticated user holds perm in
// the cluster targeted by the request's ?cluster= parameter (honoring the
// all-cluster "*" grant). When no cluster is set on the context the check falls
// back to the global "*" entry only. Cluster-scoped handlers switch to this in
// step 08; deny-by-default means a non-admin without a per-cluster grant is
// refused (00-COMMON §2-3).
func (h *Handler) requirePermissionForCluster(r *http.Request, perm string) error {
	payload, ok := auth.FromContext(r.Context())
	if !ok {
		return errSignedOut
	}
	cid, _ := cluster.FromContext(r.Context())
	if !payload.HasPermissionForCluster(perm, string(cid)) {
		return h.denied(r, perm, fmt.Errorf("forbidden: requires %s permission in cluster %q", perm, cid))
	}
	return nil
}

// canForCluster asks whether the user holds perm in the request's cluster —
// for shaping a response (masking, a button), not for refusing it: nothing is recorded.
func (h *Handler) canForCluster(r *http.Request, perm string) bool {
	payload, ok := auth.FromContext(r.Context())
	if !ok {
		return false
	}
	cid, _ := cluster.FromContext(r.Context())
	return payload.HasPermissionForCluster(perm, string(cid))
}

// denied records a refused write or sensitive action as k8s.access.denied
// (best effort) and returns err. Refused reads are not recorded: the screens
// load lists on their own, so those rows would only pile up.
func (h *Handler) denied(r *http.Request, perm string, err error) error {
	if strings.HasSuffix(perm, ".read") && !strings.HasPrefix(perm, "admin.") {
		return err
	}
	after := audit.MustJSON(map[string]interface{}{"permission": perm, "method": r.Method, "path": r.URL.Path})
	_ = h.recordAuditWithPayload(r, "k8s.access.denied", "permission", perm, "", err, nil, after)
	return err
}

// queryParam returns a query parameter value or a default.
func queryParam(r *http.Request, key, defaultVal string) string {
	v := r.URL.Query().Get(key)
	if v == "" {
		return defaultVal
	}
	return v
}

// queryParamInt returns a query parameter as int or a default.
func queryParamInt(r *http.Request, key string, defaultVal int) int {
	v := r.URL.Query().Get(key)
	if v == "" {
		return defaultVal
	}
	i, err := strconv.Atoi(v)
	if err != nil {
		return defaultVal
	}
	return i
}

// queryParamBool returns a query parameter as bool or a default.
func queryParamBool(r *http.Request, key string, defaultVal bool) bool {
	v := r.URL.Query().Get(key)
	if v == "" {
		return defaultVal
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		return defaultVal
	}
	return b
}

// errSignedOut: the request carries no sign-in of the console's. A 401 says that and nothing else, since the console
// signs the person out on one.
var errSignedOut = errors.New("unauthorized")

// codeClusterCredentials names, for the console's own words, a cluster whose API server refused what Kubeast holds.
const codeClusterCredentials = "cluster_credentials_refused"

// reachedCluster is the cluster ClusterMiddleware stamped on the answer, "" outside it.
func reachedCluster(w http.ResponseWriter) string {
	var access auth.Access
	b, err := base64.RawURLEncoding.DecodeString(w.Header().Get(auth.HeaderAccess))
	if err != nil || json.Unmarshal(b, &access) != nil {
		return ""
	}
	return access.Cluster
}

// credentialsRefusal is the body of an answer for a cluster whose API server refused the credentials, nil for any other error.
func credentialsRefusal(w http.ResponseWriter, err error) map[string]any {
	id := reachedCluster(w)
	if id == "" || !apierrors.IsUnauthorized(err) {
		return nil
	}
	slog.Warn("cluster refused Kubeast's credentials", "cluster", id, "err", err)
	return map[string]any{
		"code":    codeClusterCredentials,
		"cluster": id,
		"detail":  credentialsDetail(id),
	}
}

func credentialsDetail(id string) string {
	return "cluster " + id + " refused Kubeast's credentials: an administrator has to replace its kubeconfig or token (Admin → Clusters)"
}

// handleError sends an appropriate error response based on the error message.
func (h *Handler) handleError(w http.ResponseWriter, err error) {
	status := statusForError(err)
	if errors.Is(err, auth.ErrNoPerson) {
		// Kubeast's own fault, not the cluster's: its words, without the request it would have sent
		response.Error(w, status, auth.ErrNoPerson.Error())
		return
	}
	if errors.Is(err, k8s.ErrReadRoom) {
		w.Header().Set("Retry-After", retryAfterBusy)
	}
	if body := credentialsRefusal(w, err); body != nil {
		response.JSON(w, status, body)
		return
	}
	response.Error(w, status, response.Public(err))
}

// statusForError maps an error to an HTTP status. Kubernetes API errors are
// classified by their status reason (wrapped errors included); the message
// checks below only apply to errors that carry no status, such as helm or
// registry failures.
func statusForError(err error) int {
	var costCheck *k8s.CostCheckError
	switch {
	case errors.Is(err, k8s.ErrBadInput):
		// the caller's own text, whatever words it holds ("forbidden" in a kind's name is not a refusal)
		return http.StatusBadRequest
	case errors.Is(err, auth.ErrNoPerson):
		return http.StatusInternalServerError
	case errors.Is(err, k8s.ErrClusterUnreached):
		return http.StatusServiceUnavailable
	case errors.As(err, &costCheck):
		return costCheck.Status
	case errors.Is(err, errSignedOut), errors.Is(err, k8s.ErrNoUser):
		return http.StatusUnauthorized
	case apierrors.IsUnauthorized(err):
		// the cluster refused Kubeast's credentials, not the person's sign-in
		return http.StatusBadGateway
	case apierrors.IsForbidden(err):
		return http.StatusForbidden
	case apierrors.IsNotFound(err):
		return http.StatusNotFound
	case apierrors.IsAlreadyExists(err), apierrors.IsConflict(err), errors.Is(err, k8s.ErrAlreadyAtRevision):
		return http.StatusConflict
	case apierrors.IsBadRequest(err), apierrors.IsInvalid(err):
		return http.StatusBadRequest
	case apierrors.IsTimeout(err), apierrors.IsServerTimeout(err), apierrors.IsServiceUnavailable(err):
		return http.StatusServiceUnavailable
	case errors.Is(err, k8s.ErrPrometheusNotServed), errors.Is(err, k8s.ErrMetricsNotServed):
		return http.StatusNotFound
	case errors.Is(err, cluster.ErrSharedStoreNoValue):
		// the registration of the cluster is what must change, not the request
		return http.StatusConflict
	case errors.Is(err, k8s.ErrBadSelector), errors.Is(err, k8s.ErrBadQuery):
		return http.StatusBadRequest
	case errors.Is(err, k8s.ErrReadRoom), errors.Is(err, k8s.ErrEventsNotRead):
		return http.StatusServiceUnavailable
	case errors.Is(err, k8s.ErrTooManySamples), errors.Is(err, k8s.ErrQueryLimit):
		return http.StatusUnprocessableEntity
	case errors.Is(err, k8s.ErrPrometheusUpstream), errors.Is(err, k8s.ErrCostUpstream):
		// The metrics or cost store answered with an error (or not at all): not this service's fault. A call to it that
		// ran out of time is a 504, as a timeout of the other stores is.
		if response.TimedOut(err) {
			return http.StatusGatewayTimeout
		}
		return http.StatusBadGateway
	}
	msg := err.Error()
	switch {
	case strings.Contains(msg, "parse YAML"):
		// The caller's YAML did not parse (duplicate key, bad indent): a request error.
		return http.StatusBadRequest
	case strings.Contains(msg, "unauthorized"):
		// an error with no status that only says unauthorized
		return http.StatusBadGateway
	case strings.Contains(msg, "forbidden"):
		return http.StatusForbidden
	case strings.Contains(msg, "not found"):
		return http.StatusNotFound
	case strings.Contains(msg, "already exists"):
		return http.StatusConflict
	case isClusterUnreachable(msg):
		// A cluster we can't reach/build is temporarily unavailable, not an
		// internal bug — 503 so clients (and fail-fast) treat it as transient.
		return http.StatusServiceUnavailable
	default:
		return http.StatusInternalServerError
	}
}

// isClusterUnreachable matches errors from an unreachable / unconfigured cluster
// (build-bundle, registry resolution, dial/timeout) so handleError maps them to
// 503 instead of a blanket 500.
func isClusterUnreachable(msg string) bool {
	for _, s := range []string{
		"build bundle", "registry.Get", "kubeconfig not loaded",
		"connection refused", "no such host", "i/o timeout",
		"context deadline exceeded", "TLS handshake timeout",
	} {
		if strings.Contains(msg, s) {
			return true
		}
	}
	return false
}

// decodeJSON decodes the request body into the given target, refusing a field the target does not have
// (jsonbody.Decode).
func decodeJSON(r *http.Request, target interface{}) error {
	if r.Body == nil {
		return fmt.Errorf("request body is empty")
	}
	defer r.Body.Close()
	return jsonbody.Decode(r.Body, target)
}
