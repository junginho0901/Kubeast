package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/flight"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/signallinks"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// QueryPoolOptions are what the query pool does past its first version, read once at start-up. The zero
// value is the pool as it was: a grant limited to namespaces refused its reads of every namespace, the log reads under
// the log search's own limit and a row each, no signal links.
type QueryPoolOptions struct {
	// NamespaceScope (QUERY_POOL_NAMESPACE_SCOPE, chart modules.dashboards.queryPool.namespaceScope): a grant limited
	// to namespaces reads its namespaces' series and streams, the namespace matcher put into every selector and
	// match[] (decision D-2), where it was refused.
	NamespaceScope bool
	// LogReadsPerMinute (QUERY_POOL_LOG_READS_PER_MINUTE, chart modules.dashboards.queryPool.logReadsPerMinute): each
	// person's log reads a minute on the pod made for a dashboard they may read (forLogRead), in place of
	// features.logSearch.perUserPerMinute; 0 keeps that one for every read.
	LogReadsPerMinute int
	// LogAuditWindow (QUERY_POOL_LOG_AUDIT_WINDOW_MINUTES, chart modules.dashboards.queryPool.logAuditWindowMinutes):
	// one audit row for a person's same log reads made for a dashboard they may read in each window
	// (log_read_fold.go); 0 writes a row a read.
	LogAuditWindow time.Duration
	// DashboardsURL (DASHBOARDS_SERVICE_URL, the chart's dashboards-service): where a read's ?dashboard= is asked
	// whether the person may read it. Empty: no read is one made for a dashboard, so every log read takes the log
	// search's minute and writes its row, as the console's.
	DashboardsURL string
	// SignalLinks (SIGNAL_LINKS, chart modules.dashboards.signalLinks): the links of the logs panels' lines; off
	// everywhere when not set.
	SignalLinks signallinks.Config
}

// QueryPoolOptionsFromEnv reads the options. A value it cannot read leaves that option at its zero value, with a log
// line (the chart refuses such values before they get here).
func QueryPoolOptionsFromEnv() QueryPoolOptions {
	o := QueryPoolOptions{NamespaceScope: pkgconfig.EnvSwitch("QUERY_POOL_NAMESPACE_SCOPE")}
	if n := pkgconfig.GetEnvInt("QUERY_POOL_LOG_READS_PER_MINUTE", 0); n > 0 {
		o.LogReadsPerMinute = n
	}
	if n := pkgconfig.GetEnvInt("QUERY_POOL_LOG_AUDIT_WINDOW_MINUTES", 0); n > 0 {
		o.LogAuditWindow = time.Duration(n) * time.Minute
	}
	o.DashboardsURL = strings.TrimRight(strings.TrimSpace(os.Getenv("DASHBOARDS_SERVICE_URL")), "/")
	links, err := signallinks.Parse(os.Getenv("SIGNAL_LINKS"))
	if err != nil {
		slog.Warn("signal links off: the value could not be read", "err", err)
	}
	o.SignalLinks = links
	return o
}

// QueryPool serves the query pool's reads with its options (routes.RegisterQuery). Its methods with the zero options
// answer what the pool's handlers answered before them, byte for byte.
type QueryPool struct {
	h    *Handler
	opts QueryPoolOptions
	// promLimit is each person's Prometheus reads a minute (QUERY_POOL_PER_PERSON_PER_MINUTE): the routes' middleware
	// and the out-of-scope probe take from it.
	promLimit  *QueryLimit
	logLimit   *QueryLimit
	fold       *logReadFold
	outOfScope *outOfScopeNames
	// gate bounds what the instant and range reads under way may hold together (query_pool_gate.go).
	gate       *byteGate
	dashboards *dashboardReads
	// linkNames keeps the names the signal links are checked against (query_pool_links.go).
	linkNames *linkNames
	// console is this pool without its log minute and its fold: a log read made for no dashboard the person may read.
	console *QueryPool
	// dashboard is the dashboard a log read was made for (forLogRead's copy).
	dashboard string
}

// NewQueryPool is the pool's reads on h with opts.
func NewQueryPool(h *Handler, opts QueryPoolOptions) *QueryPool {
	p := &QueryPool{h: h, opts: opts, gate: newByteGate(inFlightBudget()), promLimit: NewQueryLimit(QueryPerPersonPerMinute()), outOfScope: newOutOfScopeNames(), linkNames: newLinkNames()}
	if opts.LogReadsPerMinute > 0 {
		p.logLimit = NewQueryLimit(opts.LogReadsPerMinute)
	}
	if opts.LogAuditWindow > 0 {
		p.fold = newLogReadFold(opts.LogAuditWindow, func(ctx context.Context, rec audit.Record) error {
			if h == nil || h.auditStore == nil {
				return nil
			}
			_, err := h.auditStore.Write(ctx, rec)
			return err
		})
	}
	if opts.DashboardsURL != "" && (p.logLimit != nil || p.fold != nil) {
		p.dashboards = newDashboardReads(opts.DashboardsURL, h.authCookieName())
	}
	console := *p
	console.logLimit, console.fold, console.console = nil, nil, nil
	p.console = &console
	return p
}

// PromLimit is the limit of each person's Prometheus reads a minute on the pool, which RegisterQuery puts in front of
// the Prometheus routes.
func (p *QueryPool) PromLimit() *QueryLimit {
	return p.promLimit
}

// Flush writes the audit rows of the log reads the fold holds and no row has said: the server is stopping.
func (p *QueryPool) Flush(ctx context.Context) {
	if p != nil {
		p.fold.flush(ctx)
	}
}

// forLogRead is the pool a log read takes its minute and row from: the pool itself, with the dashboard named, when the
// read names one in ?dashboard= that the person may read on this cluster (dashboardReads); otherwise the pool without
// its log minute and fold, so the read takes the log search's minute and writes its row, as on the console. A pool
// whose log minute and fold are off is the same either way and asks nothing.
func (p *QueryPool) forLogRead(r *http.Request) *QueryPool {
	if p == nil || (p.logLimit == nil && p.fold == nil) {
		return p
	}
	id := r.URL.Query().Get("dashboard")
	clusterID, _ := cluster.FromContext(r.Context())
	// a person who may not read pod logs is refused at the door; dashboards-service is not asked for them
	payload, _ := auth.FromContext(r.Context())
	if id == "" || !payload.HasPermissionForCluster("resource.pod.read", string(clusterID)) || !p.dashboards.readable(r, id, string(clusterID)) {
		return p.console
	}
	read := *p
	read.dashboard = id
	return &read
}

// SharedLog is a log or trace read of the pool as handler.Shared makes it: one person's tabs asking the same read at the
// same moment cost the store about two reads. Only a read made for a dashboard the person may read is shared: its audit
// rows fold to one for the person's same reads in a window, so a row less for a waiter loses none; any other read
// writes a row for each read, as the console's, and goes through next alone. Nothing crosses between people (Shared's
// key holds the token's claims) and the store is read as the person who asked.
func (p *QueryPool) SharedLog(next http.HandlerFunc) http.HandlerFunc {
	if p == nil {
		return next
	}
	shared := p.h.Shared(next)
	return func(w http.ResponseWriter, r *http.Request) {
		if p.fold == nil || p.forLogRead(r).dashboard == "" {
			next(w, r)
			return
		}
		shared(w, r)
	}
}

// queryPoolFoldCollectors are the fold's counts, for a query server whose fold is on.
func queryPoolFoldCollectors() []prometheus.Collector {
	if QueryPoolOptionsFromEnv().LogAuditWindow > 0 {
		return []prometheus.Collector{queryPoolLogReadsFolded, queryPoolLogFoldSummaries}
	}
	return nil
}

// grantNamespaces is the namespaces a read held to the caller's grant reads: the grant's, narrowed to those of
// ?namespaces= (comma-separated: the dashboard's scope.namespaces) when it names some, sorted, each once. A name not in
// the grant narrows to nothing; none left is a 403 that says both lists.
func grantNamespaces(w http.ResponseWriter, r *http.Request, grant []string) ([]string, bool) {
	in := map[string]bool{}
	for _, n := range grant {
		in[n] = true
	}
	asked := map[string]bool{}
	for _, n := range strings.Split(r.URL.Query().Get("namespaces"), ",") {
		if n = strings.TrimSpace(n); n != "" {
			asked[n] = true
		}
	}
	var names []string
	for n := range in {
		if len(asked) == 0 || asked[n] {
			names = append(names, n)
		}
	}
	sort.Strings(names)
	if len(names) == 0 {
		var a []string
		for n := range asked {
			a = append(a, n)
		}
		sort.Strings(a)
		response.Error(w, http.StatusForbidden, "the namespaces asked ("+strings.Join(a, ", ")+") are outside your grant on this cluster ("+strings.Join(grant, ", ")+")")
		return nil, false
	}
	return names, true
}

// promRead is the context a pool Prometheus read runs in: the request's for a grant of the whole cluster; for a grant
// limited to namespaces the refusal of promClusterWide, or with NamespaceScope the request's held to the grant's
// namespaces (k8s.WithPromNamespaces). The namespaces come back with it (none for the whole cluster).
func (p *QueryPool) promRead(w http.ResponseWriter, r *http.Request) (context.Context, []string, bool) {
	grant := promScope(r)
	if len(grant) == 0 {
		return r.Context(), nil, true
	}
	if p == nil || !p.opts.NamespaceScope {
		promClusterWide(w, r)
		return nil, nil, false
	}
	names, ok := grantNamespaces(w, r, grant)
	if !ok {
		return nil, nil, false
	}
	return k8s.WithPromNamespaces(r.Context(), names), names, true
}

// scoped adds to the answer of a read held to namespaces those namespaces and, when it holds no series, the metric
// names of query whose series carry no namespace label (k8s.PrometheusLacksNamespace) — "out of scope" on the panel,
// rather than "no data". The answer of a read of the whole cluster is not touched. Each name's answer is kept for the
// cluster a while (outOfScopeNames); a name not kept asks the store once, a read of the person's minute (promLimit):
// past it the names left are not asked, and the answer says nothing of them.
func (p *QueryPool) scoped(ctx context.Context, answer map[string]interface{}, names []string, query string) {
	if len(names) == 0 {
		return
	}
	answer["namespaces"] = names
	results, _ := answer["results"].([]map[string]interface{})
	if len(results) > 0 {
		return
	}
	id, _ := cluster.FromContext(ctx)
	person, _ := auth.FromContext(ctx)
	// two metrics stores of one cluster may label the same name differently: each is asked about itself
	at := string(id) + "\x00" + k8s.PromSourceName(ctx)
	var out []string
	for _, name := range k8s.QueryMetricNames(query) {
		lacks, known := p.outOfScope.get(at, name)
		if !known {
			if p.promLimit != nil {
				if ok, _ := p.promLimit.take(person.UserID); !ok {
					break
				}
			}
			if lacks, known = p.h.svc.PrometheusLacksNamespace(ctx, name); known {
				p.outOfScope.put(at, name, lacks)
			}
		}
		if lacks {
			out = append(out, name)
		}
	}
	if len(out) > 0 {
		answer["outOfScope"] = out
	}
}

// outOfScopeTTL is how long a metric name's probe answer stands for a cluster: whether its series carry a namespace
// label changes with what scrapes them, not from one read to the next.
const outOfScopeTTL = 5 * time.Minute

// outOfScopeMax is how many names the kept answers hold; past it a new name is asked each time until the old expire.
const outOfScopeMax = 10000

// outOfScopeNames keeps the probe's answers by cluster and metric name. The answer is a fact of the cluster's series
// of that name, the same for everyone, so it is kept for everyone.
type outOfScopeNames struct {
	now   func() time.Time
	mu    sync.Mutex
	kept  map[string]outOfScopeAnswer
	swept time.Time
}

type outOfScopeAnswer struct {
	lacks bool
	until time.Time
}

func newOutOfScopeNames() *outOfScopeNames {
	return &outOfScopeNames{now: time.Now, kept: map[string]outOfScopeAnswer{}}
}

func (o *outOfScopeNames) get(clusterID, name string) (lacks, known bool) {
	if o == nil {
		return false, false
	}
	now := o.now()
	o.mu.Lock()
	defer o.mu.Unlock()
	a, ok := o.kept[clusterID+"\x00"+name]
	if !ok || !now.Before(a.until) {
		return false, false
	}
	return a.lacks, true
}

func (o *outOfScopeNames) put(clusterID, name string, lacks bool) {
	if o == nil {
		return
	}
	now := o.now()
	o.mu.Lock()
	defer o.mu.Unlock()
	if now.Sub(o.swept) >= outOfScopeTTL {
		for k, a := range o.kept {
			if !now.Before(a.until) {
				delete(o.kept, k)
			}
		}
		o.swept = now
	}
	if len(o.kept) >= outOfScopeMax {
		return
	}
	o.kept[clusterID+"\x00"+name] = outOfScopeAnswer{lacks: lacks, until: now.Add(outOfScopeTTL)}
}

// PrometheusQuery backs the pool's GET /api/v1/prometheus/query (PoolPrometheusQuery with the options).
func (p *QueryPool) PrometheusQuery(w http.ResponseWriter, r *http.Request) {
	p.h.poolPrometheusQuery(w, r, p)
}

// PrometheusQueryRange backs the pool's GET /api/v1/prometheus/query_range (PoolPrometheusQueryRange with the options).
func (p *QueryPool) PrometheusQueryRange(w http.ResponseWriter, r *http.Request) {
	p.h.poolPrometheusQueryRange(w, r, p)
}

// PrometheusMetrics backs the pool's GET /api/v1/prometheus/metrics: the console's answer, of the names of the
// grant's namespaces' series for a grant limited to them with NamespaceScope.
func (p *QueryPool) PrometheusMetrics(w http.ResponseWriter, r *http.Request) {
	if !p.h.svc.PrometheusAvailable(r.Context()) {
		response.JSON(w, http.StatusOK, map[string]interface{}{"available": false})
		return
	}
	ctx, names, ok := p.promRead(w, r)
	if !ok {
		return
	}
	p.h.prometheusMetricsOf(w, r.WithContext(ctx), names)
}

// PrometheusLabels backs the pool's GET /api/v1/prometheus/labels: the console's answer, of the grant's namespaces'
// series for a grant limited to them with NamespaceScope — a variable's label_values(namespace) lists those only.
func (p *QueryPool) PrometheusLabels(w http.ResponseWriter, r *http.Request) {
	if !p.h.svc.PrometheusAvailable(r.Context()) {
		response.JSON(w, http.StatusOK, map[string]interface{}{"available": false})
		return
	}
	ctx, _, ok := p.promRead(w, r)
	if !ok {
		return
	}
	p.h.prometheusLabels(w, r.WithContext(ctx))
}

// LogQL backs the pool's GET /api/v1/logsearch/query (the screen's LogQL).
func (p *QueryPool) LogQL(w http.ResponseWriter, r *http.Request) {
	p.h.serveLogQL(w, r, "", p.forLogRead(r))
}

// LogQLSearch backs the pool's GET /api/v1/logsearch/logql (lines or series).
func (p *QueryPool) LogQLSearch(w http.ResponseWriter, r *http.Request) {
	p.h.serveLogQLSearch(w, r, "", p.forLogRead(r))
}

// LogEstimate backs the pool's GET /api/v1/logsearch/estimate (the size a LogQL query would read, no lines).
func (p *QueryPool) LogEstimate(w http.ResponseWriter, r *http.Request) {
	p.h.serveLogEstimate(w, r, "", p.forLogRead(r))
}

// LogLabels backs the pool's GET /api/v1/logsearch/labels.
func (p *QueryPool) LogLabels(w http.ResponseWriter, r *http.Request) {
	p.h.serveLogLabels(w, r, "", p.forLogRead(r))
}

// LogSearchStatus backs the pool's GET /api/v1/logsearch/status: the console's answer and, with signal links set for
// any cluster, the request's cluster's links as signalLinks (signallinks.Config.For, auto from the trace links, the
// log labels and the trace store's attributes the console reads). With ?link= it answers one click's link and nothing
// of the log store's health (serveLink, query_pool_links.go).
func (p *QueryPool) LogSearchStatus(w http.ResponseWriter, r *http.Request) {
	if link := r.URL.Query().Get("link"); link != "" {
		p.serveLink(w, r, link)
		return
	}
	status := p.h.logSearchStatus(r)
	if p.opts.SignalLinks.Set() {
		id, _ := cluster.FromContext(r.Context())
		status["signalLinks"] = p.opts.SignalLinks.For(string(id), p.h.autoLinkRules(r.Context(), string(id)), p.h.linkStores(r.Context(), string(id)))
	}
	response.JSON(w, http.StatusOK, status)
}

// autoLinkRules are the rules the console already reads: its trace links (features.tracing, when on), its log labels
// (features.logSearch.labels), the trace store's namespace attribute and default range (features.traceStore, read from
// the environment when this server reads no traces) and the metrics store's namespace label. The log labels and the
// query language are those of the kind of cluster id's log store, not of the deployment's.
func (h *Handler) autoLinkRules(ctx context.Context, id string) signallinks.Auto {
	var r signallinks.Auto
	if h.tracing.Enabled {
		r.TraceIDLabels = h.tracing.Labels
		if h.tracing.Pattern != nil {
			r.TraceIDPattern = h.tracing.Pattern.String()
		}
		r.TraceURL = h.tracing.TraceURL
	}
	if h.logSearch != nil {
		lc := h.logSearch.ConfigOf(ctx, id)
		labels := lc.Labels
		r.LogsQL = lc.VictoriaLogs()
		r.QueryLogsQL = h.logSearch.Config().VictoriaLogs()
		r.NamespaceLabel, r.PodLabel = labels.Namespace, labels.Pod
		r.ServiceLabel, r.ContainerLabel, r.PodInMetadata = labels.Service, labels.Container, labels.PodInMetadata
	}
	tc := traces.LoadConfig()
	if h.traceStore != nil {
		tc = h.traceStore.Config()
		_, tc.NamespaceAttribute, _ = h.traceStore.AttributesOf(ctx, id)
	}
	r.NamespaceAttribute, r.TraceRange = tc.NamespaceAttribute, tc.DefaultRange
	r.MetricsNamespaceLabel = k8s.PrometheusNamespaceLabelName()
	return r
}

// linkStores are what this server reads of the cluster for its links: its traces (Kubeast's trace view opens a trace)
// and its logs. Neither is a store read.
func (h *Handler) linkStores(ctx context.Context, id string) signallinks.Stores {
	return signallinks.Stores{
		Traces: h.traceStore != nil && h.traceStore.Configured(ctx, id),
		Logs:   h.logSearch != nil && h.logSearch.Configured(ctx, id),
	}
}

// logScope is the namespaces a log read of every namespace reads: none for a grant of the whole cluster; for a grant
// limited to namespaces, on the pool with NamespaceScope its namespaces (grantNamespaces), and otherwise a 403 with
// refusal, the words of the console's route. ok false: refused, answered.
func (p *QueryPool) logScope(w http.ResponseWriter, r *http.Request, grant []string, refusal string) ([]string, bool) {
	if len(grant) == 0 {
		return nil, true
	}
	if p == nil || !p.opts.NamespaceScope {
		response.Error(w, http.StatusForbidden, refusal)
		return nil, false
	}
	return grantNamespaces(w, r, grant)
}

// podLogNamespaces keeps of names those the cluster lets the caller read pod logs in (get pods/log, as the user).
func (h *Handler) podLogNamespaces(ctx context.Context, names []string) ([]string, error) {
	var kept []string
	for _, n := range names {
		ok, err := h.canReadPodLogs(ctx, n)
		if err != nil {
			return nil, err
		}
		if ok {
			kept = append(kept, n)
		}
	}
	return kept, nil
}

// takeLog takes one of the person's log reads of the pool's own minute (logLimit). handled false: the pool has none,
// and the log search's own limit applies. Refused, the words and the Retry-After seconds come back.
func (p *QueryPool) takeLog(person string) (handled bool, refused error, retryAfter int) {
	if p == nil || p.logLimit == nil {
		return false, nil, 0
	}
	if ok, wait := p.logLimit.take(person); !ok {
		seconds := int(math.Ceil(wait.Seconds()))
		return true, fmt.Errorf("too many dashboard log queries: %d a minute for each person on this server; the next in %d s", p.logLimit.perMinute, seconds), seconds
	}
	return true, nil, 0
}

// foldOf is the fold of the pool's log read rows, nil when off.
func (p *QueryPool) foldOf() *logReadFold {
	if p == nil {
		return nil
	}
	return p.fold
}

// recordLogRead writes the audit row of a log read (action; one namespace, those of a read held to several, comma
// separated, or "" for every namespace) — with the fold on, only the first of the person's same reads with the same
// outcome in a window (log_read_fold.go). A row that is to be written and fails comes back as the error, as
// recordAuditWithPayload's.
func (h *Handler) recordLogRead(r *http.Request, p *QueryPool, read logRead, outcome, action, namespace string, err error, after json.RawMessage) error {
	fold := p.foldOf()
	after = withSource(r, after)
	if fold == nil {
		return h.recordAuditWithPayload(r, action, "namespace", namespace, namespace, err, nil, after)
	}
	if h == nil || h.auditStore == nil {
		return nil
	}
	read.dashboard = p.dashboard
	read.source = logsearch.SourceName(r.Context())
	k := read.key(time.Now(), fold.window, outcome)
	rec := auditBase(r, audit.ServiceK8s, action, "namespace", namespace, namespace)
	if err != nil {
		rec.Result = audit.ResultFailure
		rec.Error = audit.MaskInvalidValues(err.Error())
	} else {
		rec.Result = audit.ResultSuccess
	}
	rec.After = withFold(after, fold.window, read, foldCount{})
	// a run that answered callers who waited for it (Shared) is each of their reads: the others fold, as theirs would alone
	write, prior := fold.takeN(k, rec, read.start, read.end, flight.WaitersOf(r.Context()))
	if !write {
		return nil
	}
	if prior.n > 0 {
		rec.After = withFold(after, fold.window, read, prior)
	}
	if _, werr := h.auditStore.Write(r.Context(), rec); werr != nil {
		fold.drop(k)
		return werr
	}
	return nil
}

// auditNamespace is a log read's namespace in its row: the route's, else those of a read held to namespaces, comma
// separated (sorted, as the grant's are), so a row of such a read is not one of every namespace.
func auditNamespace(namespace string, scoped []string) string {
	if namespace == "" && len(scoped) > 0 {
		return strings.Join(scoped, ",")
	}
	return namespace
}
