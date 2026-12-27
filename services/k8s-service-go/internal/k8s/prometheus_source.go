package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/prometheus/prometheus/model/labels"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/promscope"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/readroom"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// promExternal is a Prometheus-compatible store reached over HTTP instead of
// through the target cluster's API server proxy: a central store (Thanos,
// Mimir, VictoriaMetrics, …) or a Prometheus that lives elsewhere. When the
// store holds several clusters, labelValue picks this cluster's series.
type promExternal struct {
	baseURL    string
	authHeader string
	// tenant goes as X-Scope-OrgID (Grafana Mimir's tenant header): a registered URL's own (the cluster's
	// prometheus_tenant), else the deployment-wide store's PROMETHEUS_TENANT.
	tenant     string
	labelValue string
	// labelName is the cluster label of this cluster's series in the store when it is not the install's
	// (PROMETHEUS_CLUSTER_LABEL): the cluster's own label_names.metrics.cluster, "" = the install's.
	labelName string
	// registered: the URL came from a cluster's registration, not the chart.
	registered bool
}

// clusterLabelName is the label the store's series carry this cluster's value in: the cluster's own, else the install's.
func (e *promExternal) clusterLabelName() string {
	if e.labelName != "" {
		return e.labelName
	}
	return PrometheusClusterLabelName()
}

// promSource is where one cluster's metrics come from: an external store, or
// a Prometheus Service inside the cluster (proxy) — named in the settings
// (configured) or found by discovery.
type promSource struct {
	ext        *promExternal
	proxy      *promServiceInfo
	configured bool
	// refused is why no query goes to ext: the store is shared with other clusters and this cluster has no cluster
	// value in it (storeshare.go).
	refused error
	// unapplied: proxy is read although its registration names a cluster value or a tenant, which answers say
	unapplied bool
}

// promServiceValueWarning is what an answer of a Service registered with a cluster value or a tenant says.
const promServiceValueWarning = storeurl.ServiceValueWarning

// warned is warnings with what src's registration leaves out, first so a cut list keeps it.
func (s *Service) warned(ctx context.Context, src *promSource, warnings []string) []string {
	warnings, _ = s.warnedInfos(ctx, src, warnings, nil)
	return warnings
}

// warnedInfos is warned with infos, which say when whether the store holds other clusters is not known.
func (s *Service) warnedInfos(ctx context.Context, src *promSource, warnings, infos []string) ([]string, []string) {
	if src != nil && src.unapplied {
		return append([]string{promServiceValueWarning}, warnings...), infos
	}
	mixed, unknown := s.storeMixesClusters(ctx, src)
	if mixed {
		return append([]string{PrometheusStoreMixedWarning}, warnings...), infos
	}
	if unknown {
		infos = append([]string{PrometheusStoreUncheckedInfo}, infos...)
	}
	return warnings, infos
}

// limitedToNamespaces says the reader of ctx is held to namespaces on the cluster read.
func (s *Service) limitedToNamespaces(ctx context.Context) bool {
	if _, ok := promNamespacesOf(ctx); ok {
		return true
	}
	payload, ok := auth.FromContext(ctx)
	if !ok {
		return false
	}
	id, _ := cluster.FromContext(ctx)
	if id == "" {
		if b := s.bundleForCtx(ctx); b != nil {
			id = b.id
		}
	}
	return len(payload.Namespaces[string(id)]) > 0
}

// PrometheusValueUnapplied says the cluster's metrics store is a Service whose registration's cluster value or tenant
// is not applied, whether this person is warned about it or refused.
func (s *Service) PrometheusValueUnapplied(ctx context.Context) bool {
	src := s.getPromSource(ctx)
	return src != nil && src.proxy != nil && src.proxy.valueNotApplied
}

// PrometheusSharedWarning is what an answer of the cluster's metrics store says about its registration, "" for nothing.
func (s *Service) PrometheusSharedWarning(ctx context.Context) string {
	if why := s.warned(ctx, s.getPromSource(ctx), nil); len(why) > 0 {
		return why[0]
	}
	return ""
}

// unappliedWarning is the part of PrometheusSharedWarning that needs no read of the store.
func (s *Service) unappliedWarning(ctx context.Context) string {
	if src := s.getPromSource(ctx); src != nil && src.unapplied {
		return promServiceValueWarning
	}
	return ""
}

// PrometheusStoreNames are the names of the cluster's registered metrics stores.
func (s *Service) PrometheusStoreNames(ctx context.Context) []string {
	b := s.bundleForCtx(ctx)
	if b == nil {
		return nil
	}
	names := make([]string, len(b.promStores))
	for i, n := range b.promStores {
		names[i] = n.Name
	}
	return names
}

// PrometheusStoreNotes is what the registrations of the cluster's default metrics store and of its named stores say
// for this caller, one line each. No named store is read.
func (s *Service) PrometheusStoreNotes(ctx context.Context) []string {
	var notes []string
	if why := s.PrometheusSharedWarning(ctx); why != "" {
		notes = append(notes, why)
	}
	for _, name := range s.PrometheusStoreNames(ctx) {
		named := WithPromSource(ctx, name)
		if why := s.PrometheusSharedProblem(named); why != "" {
			notes = append(notes, "store "+name+": "+why)
		} else if why := s.unappliedWarning(named); why != "" && !slices.Contains(notes, why) {
			notes = append(notes, "store "+name+": "+why)
		}
	}
	return notes
}

// address is where src reads: the external store's address and tenant, else the Service's proxy path.
func (src *promSource) address() string {
	if src.ext != nil {
		return src.ext.baseURL + "|" + src.ext.tenant
	}
	return src.proxy.proxyBase()
}

// externalFromInfo resolves the cluster's external source: its own URL (with
// its own Authorization header and tenant, never the deployment-wide ones)
// first, else the deployment-wide PROMETHEUS_URL (+ PROMETHEUS_AUTH_HEADER,
// PROMETHEUS_TENANT). The cluster label value is the cluster's own in both
// cases. nil = no external source, find Prometheus inside the cluster.
func externalFromInfo(info cluster.Info) *promExternal {
	base := strings.TrimRight(strings.TrimSpace(info.PrometheusURL), "/")
	auth := info.PrometheusAuthHeader
	tenant := strings.TrimSpace(info.PrometheusTenant)
	registered := base != ""
	if base == "" {
		base = strings.TrimRight(strings.TrimSpace(os.Getenv("PROMETHEUS_URL")), "/")
		auth = os.Getenv("PROMETHEUS_AUTH_HEADER")
		tenant = strings.TrimSpace(os.Getenv("PROMETHEUS_TENANT"))
	}
	if base == "" {
		return nil
	}
	ext := &promExternal{baseURL: base, authHeader: auth, tenant: tenant, labelValue: strings.TrimSpace(info.PrometheusClusterLabel), registered: registered}
	ext.labelName = metricsLabelNameOf(labelNamesOf(info, false))
	return ext
}

// metricsLabelNameOf is the cluster's own cluster label for the metrics store, "" when it has none, when it is the
// install's, or when it is the namespace label the scope is written with (two matchers on one label would replace each
// other).
func metricsLabelNameOf(names *cluster.LabelNames) string {
	if names == nil || names.Metrics == nil {
		return ""
	}
	n := names.Metrics.Cluster
	if n == PrometheusClusterLabelName() || n == PrometheusNamespaceLabelName() || n == PrometheusExportedNamespaceLabelName() {
		return ""
	}
	return n
}

// metricsNameNotUsed says why the saved cluster label name for the metrics store is not used ("" when it is, or none is
// saved): it is a label the scope's namespace matcher is written with.
func metricsNameNotUsed(names *cluster.LabelNames) string {
	if names == nil || names.Metrics == nil {
		return ""
	}
	if n := names.Metrics.Cluster; n != "" && (n == PrometheusNamespaceLabelName() || n == PrometheusExportedNamespaceLabelName()) {
		return "it is the label the namespace scope of a read is written with"
	}
	return ""
}

// MetricsNameNotUsed says why the metrics label name saved for cluster id is not used, "" when it is or none is saved.
func (s *Service) MetricsNameNotUsed(ctx context.Context, id string) string {
	if b, err := s.For(ctx, cluster.ID(id)); err == nil {
		return metricsNameNotUsed(b.labelNames)
	}
	return ""
}

// labelNamesOf is the label names cluster info holds, the signals that pass the rules; with warn, each that does
// not is logged once (the bundle's build) and left out, so that signal reads the install's names.
func labelNamesOf(info cluster.Info, warn bool) *cluster.LabelNames {
	if info.LabelNames == "" {
		return nil
	}
	names, problems := cluster.ParseLabelNames([]byte(info.LabelNames))
	if warn {
		for _, p := range problems {
			slog.Warn("cluster label names ignored", "cluster", string(info.ID), "signal", p.Signal, "reason", p.Err.Error())
		}
		if why := metricsNameNotUsed(names); why != "" {
			slog.Warn("cluster label names ignored", "cluster", string(info.ID), "signal", "metrics", "reason", why)
		}
	}
	return names
}

// PrometheusSharedLabel is the label a shared metrics store narrows this cluster's queries by and the cluster's value of
// it; ok is false for a source that holds this cluster alone.
func (s *Service) PrometheusSharedLabel(ctx context.Context) (name, value string, ok bool) {
	src := s.getPromSource(ctx)
	if src == nil || src.ext == nil || src.ext.labelValue == "" {
		return "", "", false
	}
	return src.ext.clusterLabelName(), src.ext.labelValue, true
}

// promValued says the registration names a cluster value or a tenant for its metrics.
func promValued(info cluster.Info) bool {
	return strings.TrimSpace(info.PrometheusClusterLabel) != "" || strings.TrimSpace(info.PrometheusTenant) != ""
}

// promSourceFromInfo resolves a cluster's configured source, most specific
// first: its own URL, its own Service, the deployment-wide PROMETHEUS_URL, the
// deployment-wide PROMETHEUS_SERVICE. Both nil = discover (if on).
func promSourceFromInfo(info cluster.Info) (*promExternal, *promServiceInfo) {
	if strings.TrimSpace(info.PrometheusURL) != "" {
		return externalFromInfo(info), nil
	}
	// a Service is read through the API server's proxy, which carries neither a cluster value nor a tenant
	valued := promValued(info)
	if svc := parsePromService(info.PrometheusService, "cluster "+string(info.ID)); svc != nil {
		svc.valueNotApplied = valued
		return nil, svc
	}
	if ext := externalFromInfo(info); ext != nil {
		return ext, nil
	}
	svc := parsePromService(os.Getenv("PROMETHEUS_SERVICE"), "PROMETHEUS_SERVICE")
	if svc != nil {
		svc.valueNotApplied = valued
	}
	return nil, svc
}

// parsePromService reads "namespace/service:port"; a malformed value is logged
// and ignored (the cluster then discovers, as if it were empty).
func parsePromService(ref, where string) *promServiceInfo {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return nil
	}
	ns, name, port, path, err := cluster.ParsePrometheusService(ref)
	if err != nil {
		slog.Warn("prometheus service ignored", "where", where, "err", err)
		return nil
	}
	return &promServiceInfo{Namespace: ns, Name: name, Port: port, Path: path}
}

// PrometheusDiscoverEnabled reports whether a cluster without an external
// source is searched for a Prometheus Service (PROMETHEUS_DISCOVER, default on).
func PrometheusDiscoverEnabled() bool {
	raw := strings.TrimSpace(os.Getenv("PROMETHEUS_DISCOVER"))
	if raw == "" {
		return true
	}
	b, err := strconv.ParseBool(raw)
	return err != nil || b
}

// PrometheusClusterLabelName is the label a shared store carries per cluster
// (PROMETHEUS_CLUSTER_LABEL, default "cluster").
func PrometheusClusterLabelName() string {
	if v := strings.TrimSpace(os.Getenv("PROMETHEUS_CLUSTER_LABEL")); v != "" {
		return v
	}
	return "cluster"
}

// scoped narrows query to this cluster's series when the source is a shared
// store with a cluster label, and to the namespaces of ctx's scope when it has
// one (WithPromNamespaces); otherwise the query is returned as it is.
func (src *promSource) scoped(ctx context.Context, query string) (string, error) {
	var add []promscope.Matcher
	if src != nil && src.ext != nil && src.ext.labelValue != "" {
		m, err := labels.NewMatcher(labels.MatchEqual, src.ext.clusterLabelName(), src.ext.labelValue)
		if err != nil {
			return query, err
		}
		add = append(add, promscope.Matcher{M: m})
	}
	if ns, ok := promNamespacesOf(ctx); ok {
		ms, err := ns.matchers()
		if err != nil {
			return query, err
		}
		for _, m := range ms {
			add = append(add, promscope.Matcher{M: m, Keep: true})
		}
	}
	if len(add) == 0 {
		return query, nil
	}
	return injectMatchers(query, add)
}

// PrometheusNamespaceScopedOn is the switch (PROMETHEUS_NAMESPACE_SCOPED_READS, chart features.prometheus.namespaceScopedReads):
// a caller whose grant is limited to namespaces reads series of those namespaces from the cluster's Prometheus. Off, such
// a caller is refused the reads (handler.promClusterWide).
func PrometheusNamespaceScopedOn() bool {
	return pkgconfig.EnvSwitch("PROMETHEUS_NAMESPACE_SCOPED_READS")
}

// promGrantNamespaces is the namespaces the signed-in caller's grant on the request's cluster is limited to, with the
// switch on; nil for a grant that spans the cluster, a read without a caller (Kubeast's own) and the switch off.
func promGrantNamespaces(ctx context.Context) []string {
	if !PrometheusNamespaceScopedOn() {
		return nil
	}
	p, ok := auth.FromContext(ctx)
	if !ok {
		return nil
	}
	// by name, as WithPromNamespaces holds them: one grant writes one selector whatever order its names are listed in
	return slices.Sorted(slices.Values(p.Namespaces[string(ctxClusterID(ctx))]))
}

// promParser is the parser a query is read with (promscope.Parser).
var promParser = promscope.Parser

// injectMatcher adds name="value" to every vector selector of query (an
// existing matcher on name is replaced) — the prom-label-proxy approach, done
// on the parsed expression so functions, binary expressions and subqueries
// keep their shape. Invalid PromQL is returned unchanged with the parse error.
func injectMatcher(query, name, value string) (string, error) {
	m, err := labels.NewMatcher(labels.MatchEqual, name, value)
	if err != nil {
		return query, err
	}
	return injectMatchers(query, []promscope.Matcher{{M: m}})
}

// injectMatchers is promscope.Inject with its refusal said as this package's ErrBadQuery: a selector inside a function,
// an aggregation, either side of a binary operator (or, unless, and, on, ignoring), a range, a subquery, an offset or
// an @ gets each matcher, and the store reads no series a selector of the rewritten query would not match. Invalid
// PromQL is returned unchanged with the parse error.
func injectMatchers(query string, add []promscope.Matcher) (string, error) {
	out, err := promscope.Inject(query, add)
	if err != nil {
		return query, fmt.Errorf("%w: the query must be PromQL to be scoped to this cluster (%v)", ErrBadQuery, err)
	}
	return out, nil
}

var (
	promHTTP = &http.Client{Timeout: PromReadLimit, Transport: promTransport(), CheckRedirect: storeurl.InstallerRedirect}
	// registeredPromHTTP is for a URL someone with cluster settings typed: storeurl's address rule applies.
	registeredPromHTTP = storeurl.Client(PromReadLimit)
)

// promTransport is the default transport (proxy, TLS, pool) with storeurl's idle connections per host.
func promTransport() *http.Transport {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.MaxIdleConnsPerHost = storeurl.IdleConnsPerHost
	return t
}

// send sends one GET to the store and gives its answer with the body unread (the caller closes it).
func (e *promExternal) send(ctx context.Context, promPath string) (*http.Response, error) {
	method, target, form := promRequestShape(promPath)
	var body io.Reader
	if form != "" {
		body = strings.NewReader(form)
	}
	req, err := http.NewRequestWithContext(ctx, method, e.baseURL+target, body)
	if err != nil {
		return nil, err
	}
	if form != "" {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	req.Header.Set("Accept", "application/json")
	if e.authHeader != "" {
		req.Header.Set("Authorization", e.authHeader)
	}
	if e.tenant != "" {
		req.Header.Set("X-Scope-OrgID", e.tenant)
	}
	client := promHTTP
	if e.registered {
		client = registeredPromHTTP
	}
	return client.Do(req)
}

// promPostAbove is the length of a query path from which it is sent as a POST form: a long PromQL text in the URL can be cut
// by a proxy or an ingress in front of the store (the common header limit is 8 KB), and the store reads the form as well.
const promPostAbove = 4096

// promRequestShape is how a path with its query is sent: a GET as it is, or, for /api/v1/query and /api/v1/query_range longer
// than promPostAbove, a POST of the same parameters as a form (method, path, form body; the body is empty for a GET). Only the external store's send posts: the API server's service proxy would need create on services/proxy.
func promRequestShape(promPath string) (method, path, form string) {
	idx := strings.Index(promPath, "?")
	if idx < 0 || len(promPath) <= promPostAbove || (promPath[:idx] != "/api/v1/query" && promPath[:idx] != "/api/v1/query_range") {
		return http.MethodGet, promPath, ""
	}
	return http.MethodPost, promPath[:idx], promPath[idx+1:]
}

// do performs one GET against the store; an answer past promAnswerCap is an error (errPromAnswerTooLarge).
func (e *promExternal) do(ctx context.Context, promPath string) ([]byte, int, error) {
	return e.read(ctx, promPath, func(r io.Reader) io.Reader { return r })
}

// doCounted is do telling the room of ctx what arrives.
func (e *promExternal) doCounted(ctx context.Context, promPath string) ([]byte, int, error) {
	return e.read(ctx, promPath, func(r io.Reader) io.Reader { return readroom.Body(ctx, r) })
}

func (e *promExternal) read(ctx context.Context, promPath string, wrap func(io.Reader) io.Reader) ([]byte, int, error) {
	resp, err := e.send(ctx, promPath)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	body, err := readPromBody(wrap(resp.Body), promPath)
	if err != nil {
		return nil, resp.StatusCode, err
	}
	return body, resp.StatusCode, nil
}

// healthy checks /-/healthy; a store without that endpoint (404) is probed
// with a trivial instant query instead.
func (e *promExternal) healthy(ctx context.Context) (bool, string) {
	body, code, err := e.do(ctx, "/-/healthy")
	if err != nil {
		return false, err.Error()
	}
	if code == http.StatusOK {
		return true, ""
	}
	if code == http.StatusNotFound {
		if _, code2, err2 := e.do(ctx, "/api/v1/query?query=1"); err2 == nil && code2 == http.StatusOK {
			return true, ""
		} else if err2 != nil {
			return false, err2.Error()
		} else {
			return false, fmt.Sprintf("status %d", code2)
		}
	}
	return false, fmt.Sprintf("status %d: %s", code, storeBody(body, 200))
}

// prometheusExternal runs one API call against the external store and
// returns the result list, like prometheusViaProxyUncached does for the proxy.
func (s *Service) prometheusExternal(ctx context.Context, e *promExternal, promPath string) ([]map[string]interface{}, error) {
	return s.prometheusExternalRead(ctx, e, promPath, false)
}

// prometheusExternalRead is prometheusExternal, reading a scalar or a string answer too with anyType (readPromAnswer).
func (s *Service) prometheusExternalRead(ctx context.Context, e *promExternal, promPath string, anyType bool) ([]map[string]interface{}, error) {
	body, code, err := e.do(ctx, promPath)
	if err != nil {
		return nil, fmt.Errorf("%w: prometheus request failed: %v", ErrPrometheusUpstream, err)
	}
	if code != http.StatusOK {
		return nil, fmt.Errorf("%w: prometheus request failed (status %d): %s", ErrPrometheusUpstream, code, storeBody(body, 200))
	}
	rows, warnings, err := readPromAnswer(body, anyType)
	if err != nil {
		return nil, err
	}
	if len(warnings) > 0 {
		logStoreWarnings(ctxClusterID(ctx), promPath, warnings, time.Now())
	}
	return rows, nil
}

// prometheusAnyResponse is prometheusResponse with its result left unread until its type is known.
type prometheusAnyResponse struct {
	Status string `json:"status"`
	Data   struct {
		ResultType string          `json:"resultType"`
		Result     json.RawMessage `json:"result"`
	} `json:"data"`
	Warnings  []string `json:"warnings"`
	IsPartial bool     `json:"isPartial"`
}

// readPromAnswer reads a query API answer's series and warnings. Without anyType it takes a vector or a matrix only,
// as every read did before (a scalar or a string answer is the same parse error). With anyType, a scalar answer
// ([t, "v"]) is one series without labels holding that value, the shape of an instant vector of one sample, and a
// string answer one series without labels holding the text under "string" ([t, "text"]).
func readPromAnswer(body []byte, anyType bool) ([]map[string]interface{}, []string, error) {
	parseError := func(err error) error {
		return fmt.Errorf("parse prometheus response: %w (body: %s)", err, storeBody(body, 200))
	}
	if !anyType {
		var resp prometheusResponse
		if err := json.Unmarshal(body, &resp); err != nil {
			return nil, nil, parseError(err)
		}
		if resp.Status != "success" {
			return nil, nil, fmt.Errorf("prometheus query returned status: %s", resp.Status)
		}
		rows := resp.Data.Result
		if s := resp.Data.Stats; s != nil && s.Samples.TotalQueryableSamples != nil {
			// Only a read that asked for stats=all gets this row, and only PrometheusQueryRangeStats reads it back out.
			rows = append(rows[:len(rows):len(rows)], map[string]interface{}{promStatsRow: *s.Samples.TotalQueryableSamples})
		}
		if resp.IsPartial {
			resp.Warnings = append(resp.Warnings, promPartialWarning)
		}
		return rows, resp.Warnings, nil
	}
	var resp prometheusAnyResponse
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, nil, parseError(err)
	}
	if resp.Status != "success" {
		return nil, nil, fmt.Errorf("prometheus query returned status: %s", resp.Status)
	}
	if resp.IsPartial {
		resp.Warnings = append(resp.Warnings, promPartialWarning)
	}
	switch resp.Data.ResultType {
	case "scalar", "string":
		var sample []interface{}
		if err := json.Unmarshal(resp.Data.Result, &sample); err != nil {
			return nil, nil, parseError(err)
		}
		if len(sample) != 2 {
			return nil, nil, parseError(fmt.Errorf("a %s result of %d elements, not [time, value]", resp.Data.ResultType, len(sample)))
		}
		key := "value"
		if resp.Data.ResultType == "string" {
			key = "string"
		}
		return []map[string]interface{}{{"metric": map[string]interface{}{}, key: sample}}, resp.Warnings, nil
	}
	var rows []map[string]interface{}
	if len(resp.Data.Result) > 0 {
		if err := json.Unmarshal(resp.Data.Result, &rows); err != nil {
			return nil, nil, parseError(err)
		}
	}
	return rows, resp.Warnings, nil
}

// storeWarnLog keeps when each cluster's last warning line was written.
var storeWarnLog = struct {
	sync.Mutex
	at map[cluster.ID]time.Time
}{at: map[cluster.ID]time.Time{}}

// logStoreWarnings writes one line for an external store's answer that came with warnings — the cluster, the API path
// without its query, how many and the first, cut to 200 characters — at most one a minute per cluster, so a store
// that warns on every query does not fill the log. The answer's series are used as they came.
func logStoreWarnings(id cluster.ID, promPath string, warnings []string, now time.Time) {
	storeWarnLog.Lock()
	if last, ok := storeWarnLog.at[id]; ok && now.Sub(last) < time.Minute {
		storeWarnLog.Unlock()
		return
	}
	storeWarnLog.at[id] = now
	storeWarnLog.Unlock()
	path, _, _ := strings.Cut(promPath, "?")
	first := warnings[0]
	if r := []rune(first); len(r) > 200 {
		first = string(r[:200]) + "…"
	}
	slog.Warn("metrics store answered with part of the data", "cluster", id, "path", path, "warnings", len(warnings), "first", first)
}

// getPromSource is the per-request entry point: the bundle's external source
// if one is registered, else the Prometheus Service discovered in the cluster
// (when discovery is on). nil = no metrics for this cluster.
func (s *Service) getPromSource(ctx context.Context) *promSource {
	src := s.pickPromSource(ctx)
	if src != nil && src.proxy != nil && src.proxy.valueNotApplied {
		// read as it was before the registration was refused when saved, with a warning; a person held to namespaces
		// is refused, since a namespace of the same name in another cluster's series would pass for theirs
		if s.limitedToNamespaces(ctx) {
			src.refused = ErrPrometheusServiceValue
		} else {
			src.unapplied = true
		}
	}
	if src == nil || src.ext == nil {
		return src
	}
	b := s.bundleForCtx(ctx)
	if b == nil {
		return src
	}
	src.refused = s.sharedStoreRefusal(ctx, b.id, cluster.SignalMetrics, "", src.ext.baseURL, src.ext.tenant, src.ext.labelValue != "")
	return src
}

// pickPromSource is getPromSource before the check of a store shared with clusters that name themselves in it.
func (s *Service) pickPromSource(ctx context.Context) *promSource {
	b := s.bundleForCtx(ctx)
	if b == nil {
		return nil
	}
	if name := promSourceOf(ctx); name != "" && name != cluster.InstallStoreName {
		// a read that names a store reads that one or none (PromSourceProblem says why none); the others read the default
		n, ok := b.promStoreNamed(name)
		if !ok {
			return nil
		}
		return n.source()
	}
	if b.promExt != nil {
		return &promSource{ext: b.promExt}
	}
	if b.promSvc != nil {
		return &promSource{proxy: b.promSvc, configured: true}
	}
	if !PrometheusDiscoverEnabled() {
		return nil
	}
	if svc := s.getPromService(ctx); svc != nil {
		if b.promValued {
			marked := *svc
			marked.valueNotApplied = true
			svc = &marked
		}
		return &promSource{proxy: svc}
	}
	return nil
}

// promFetch coalesces + caches identical calls per cluster (as the proxy path
// always did) and sends them to whichever source the cluster has. Through the
// API server's proxy the answer is what the caller's identity may read, so that
// key carries the identity (CacheIdentity) and a hit never serves one user's
// answer to another; an external store answers Kubeast's own credentials alike
// for everyone holding the permission promExternalRead asks for, before the cache.
func (s *Service) promFetch(ctx context.Context, src *promSource, promPath string) ([]map[string]interface{}, error) {
	return s.promFetchRead(ctx, src, promPath, false)
}

// promFetchAnyType is promFetch for an instant query whose answer may be a scalar or a string too (readPromAnswer).
// It keeps its answers under a key of its own (promAnyTypeKey), so a read of the same path that refuses those answers
// never gets one from the cache.
func (s *Service) promFetchAnyType(ctx context.Context, src *promSource, promPath string) ([]map[string]interface{}, error) {
	return s.promFetchRead(ctx, src, promPath, true)
}

// promAnyTypeKey ends the cache key of a read that takes a scalar or a string answer.
const promAnyTypeKey = "|any-type"

func (s *Service) promFetchRead(ctx context.Context, src *promSource, promPath string, anyType bool) ([]map[string]interface{}, error) {
	rows, _, err := s.promFetchRan(ctx, src, promPath, anyType)
	return rows, err
}

// promFetchRan is promFetchRead saying whether the store was read for this caller, not served from the cache or from
// another caller's read (promQueryCache.doCtxRan).
func (s *Service) promFetchRan(ctx context.Context, src *promSource, promPath string, anyType bool) ([]map[string]interface{}, bool, error) {
	if err := promExternalRead(ctx, src); err != nil {
		return nil, false, err
	}
	key := promCacheKey(ctx, src, promPath)
	if anyType {
		key += promAnyTypeKey
	}
	ctx = withPromKind(ctx, src)
	return s.promQ.doCtxRan(ctx, key, func(ctx context.Context) ([]map[string]interface{}, error) {
		if src.ext != nil {
			return s.prometheusExternalRead(ctx, src.ext, promPath, anyType)
		}
		return s.prometheusViaProxyRead(ctx, src.proxy, promPath, anyType)
	})
}

// promExternalRead refuses a caller without resource.pod.read a read from an external store, the permission the log
// store asks for too: its labels name pods and namespaces, Kubeast's own credentials read it, and so the cluster's RBAC
// never gets to say no. A read with no signed-in caller is Kubeast's own.
func promExternalRead(ctx context.Context, src *promSource) error {
	if src.refused != nil {
		return src.refused
	}
	if src.ext == nil {
		return nil
	}
	p, ok := auth.FromContext(ctx)
	if !ok || p.HasPermissionForCluster("resource.pod.read", string(ctxClusterID(ctx))) {
		return nil
	}
	return apierrors.NewForbidden(schema.GroupResource{Resource: "prometheus"}, "", errors.New("reading this cluster's external metrics store needs resource.pod.read"))
}

type promSourceCtxKey struct{}

// WithPromSource names the metrics store a read is for (empty: the cluster's default store). Only the query pool
// (handler.PromSourceFromQuery), the alert engine's reads and the check of a rule's save or preview set it: the console's
// reads never do, so they read the cluster's default store whatever the request says.
func WithPromSource(ctx context.Context, name string) context.Context {
	return context.WithValue(ctx, promSourceCtxKey{}, name)
}

// PromSourceName is the metrics store name WithPromSource gave ctx, "" for none.
func PromSourceName(ctx context.Context) string { return promSourceOf(ctx) }

func promSourceOf(ctx context.Context) string {
	name, _ := ctx.Value(promSourceCtxKey{}).(string)
	return name
}

// promCacheKey is promFetch's cache and singleflight key: the cluster and the path, and on the proxy path the
// identity the request reaches the cluster as (none for Kubeast's own, without a signed-in caller).
func promCacheKey(ctx context.Context, src *promSource, promPath string) string {
	id := string(ctxClusterID(ctx))
	// the store's name (empty: the cluster's default store), so two stores of one cluster never trade an answer
	key := id + "|src:" + promSourceOf(ctx) + "|" + promPath
	if src.ext != nil {
		return key
	}
	identity := ""
	if p, ok := auth.FromContext(ctx); ok {
		identity = p.CacheIdentity(id)
	}
	return key + "|as:" + identity
}
