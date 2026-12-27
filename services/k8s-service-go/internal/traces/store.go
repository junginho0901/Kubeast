package traces

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/time/rate"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	pkgcluster "github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// ErrNotConfigured is a read on a cluster with no trace store entry.
var ErrNotConfigured = errors.New("trace store is not configured for this cluster")

// ErrNamesUnreadable is a read refused because the cluster's settings, which may hold its own attribute names, could
// not be read: it is not read with the installation's names instead.
var ErrNamesUnreadable = errors.New("the cluster's settings could not be read or its client could not be made")

// ErrStoresUnlisted is a read that names a trace store while the cluster's stores could not be read: whether it has one of
// that name is not known.
var ErrStoresUnlisted = errors.New("the cluster's trace stores cannot be read now: try again shortly")

// ErrInvalidRequest is a request the store is not asked (a bad trace ID, tag or scope name).
var ErrInvalidRequest = errors.New("invalid request")

// ErrServiceRefused is a read of the store's Services the cluster lets the
// person make none of.
var ErrServiceRefused = errors.New("you may not read this trace store Service")

// Store runs the reads for the configured clusters and keeps the per-user
// rate limit (per k8s-service replica).
type Store struct {
	cfg    Config
	tempo  *tempo
	jaeger *jaeger // set with the jaeger backend
	// registered reads the URL a cluster registered (storeurl's address rule).
	registered *http.Client

	// ProxyClient and ProxyAllowed read a store Service as the person: the
	// cluster's API server and their client, and their get on its
	// services/proxy.
	ProxyClient  func(ctx context.Context) (string, *http.Client, error)
	ProxyAllowed func(ctx context.Context, namespace, name string) (bool, error)

	// OwnStore is the trace store cluster id names for itself, nil for none;
	// OwnStoreClusters lists the clusters that name one.
	OwnStore         func(ctx context.Context, id string) *Place
	OwnStoreClusters func(ctx context.Context) []string
	// OwnStores lists every trace store a cluster registered, by name (nil = none). When it is set and the cluster has
	// stores, they answer before OwnStore does: a read names one with WithSource, else the default.
	OwnStores func(ctx context.Context, id string) []NamedPlace

	// Names returns the span attribute names cluster id's reads use in place of the install's (nil = the install's);
	// they apply to the cluster's own stores and to the install's alike. nil = no cluster has any.
	Names func(ctx context.Context, id string) *pkgcluster.TraceNames
	// NamesUnreadable says cluster id's settings could not be read, so whether it has names is not known: its reads
	// are refused (ErrNamesUnreadable). nil = never.
	NamesUnreadable func(ctx context.Context, id string) bool
	// StoresUnlisted reports that cluster id's registered stores could not be read, so their names are not known
	// (ErrStoresUnlisted for a read that names one). nil = never.
	StoresUnlisted func(ctx context.Context, id string) bool

	// collided are the names already warned about, so a read logs them once per process.
	collided sync.Map

	mu    sync.Mutex
	users map[string]*rate.Limiter
}

// Place is a trace store a cluster registered for itself.
type Place struct {
	// Kind is tempo, jaeger or victoriatraces.
	Kind       string
	URL        string
	AuthHeader string
	Tenant     string
	// Service is read through the cluster's API server as the person; URL,
	// AuthHeader and Registered are then not used.
	Service *logsearch.ServiceRef
	// Registered: the URL came from a cluster's registration, not the chart.
	Registered bool
	// ClusterValue is the value of the cluster attribute this cluster's spans carry there.
	ClusterValue string
}

// New validates cfg and returns a store.
func New(cfg Config) (*Store, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	t := newTempo(cfg)
	t.vt = cfg.Backend == BackendVictoriaTraces
	s := &Store{cfg: cfg, tempo: t, registered: storeurl.Client(cfg.Timeout), users: map[string]*rate.Limiter{}}
	if cfg.Backend == BackendJaeger {
		s.jaeger = newJaeger(cfg, t)
	}
	return s, nil
}

func (s *Store) proxy() jaegerProxy {
	return jaegerProxy{client: s.ProxyClient, allowed: s.ProxyAllowed}
}

// Config returns the configuration the store was built with.
func (s *Store) Config() Config { return s.cfg }

// reader is the store one cluster's reads go to and the value of the cluster
// attribute its spans carry there.
type reader struct {
	kind   string
	tempo  *tempo
	jaeger *jaeger // set for a Jaeger store
	value  string
}

// own is the store cluster id names for itself, when it names one with a cluster value. A read that names a store
// gets that one or none.
func (s *Store) own(ctx context.Context, id string) *Place {
	if sourceOf(ctx) == pkgcluster.InstallStoreName {
		return nil
	}
	if s.OwnStores != nil {
		if stores := s.OwnStores(ctx, id); len(stores) > 0 {
			if n, ok, _ := s.pickOwn(ctx, id, stores); ok {
				return &n.Place
			}
		}
	}
	if sourceOf(ctx) != "" {
		return nil
	}
	if s.OwnStore == nil {
		return nil
	}
	if p := s.OwnStore(ctx, id); p != nil && p.ClusterValue != "" {
		return p
	}
	return nil
}

// at picks cluster id's store: its own, else the install's when it lists the cluster.
func (s *Store) at(ctx context.Context, id string) (reader, error) {
	if s.NamesUnreadable != nil && s.NamesUnreadable(ctx, id) {
		return reader{}, ErrNamesUnreadable
	}
	if p := s.own(ctx, id); p != nil {
		switch p.Kind {
		case BackendTempo, BackendJaeger, BackendVictoriaTraces:
			return s.named(ctx, id, s.readerOf(*p))
		}
		return reader{}, ErrNotConfigured
	}
	if missingSource(ctx) {
		if err := s.SourceProblem(ctx, id); err != nil {
			return reader{}, err
		}
		return reader{}, ErrNotConfigured
	}
	value, ok := s.cfg.Clusters[id]
	if !ok {
		return reader{}, ErrNotConfigured
	}
	return s.named(ctx, id, reader{kind: s.installKind(), tempo: s.tempo, jaeger: s.jaeger, value: value})
}

// named is rd reading cluster id's spans by the cluster's own attribute names: rd itself without names, else copies of
// its readers (the HTTP clients and the rest are shared) whose configuration has them. A cluster whose settings could
// not be read (NamesUnreadable) is refused in at, before this, not read by the installation's names.
func (s *Store) named(ctx context.Context, id string, rd reader) (reader, error) {
	if s.Names == nil {
		return rd, nil
	}
	n := s.Names(ctx, id)
	if n == nil {
		return rd, nil
	}
	cluster, namespace := rd.tempo.cfg.ClusterAttribute, rd.tempo.cfg.NamespaceAttribute
	if n.Cluster != "" {
		cluster = n.Cluster
	}
	if n.Namespace != "" {
		namespace = n.Namespace
	}
	if cluster == namespace {
		if _, seen := s.collided.LoadOrStore(id+"|"+cluster, true); !seen {
			slog.Warn("cluster trace attribute names not used", "cluster", id, "reason", "the cluster and namespace attributes would be one attribute with the installation's names")
		}
		return rd, nil
	}
	set := func(c *Config) { c.ClusterAttribute, c.NamespaceAttribute = cluster, namespace }
	if cluster == rd.tempo.cfg.ClusterAttribute && namespace == rd.tempo.cfg.NamespaceAttribute {
		return rd, nil
	}
	t := *rd.tempo
	set(&t.cfg)
	if rd.jaeger != nil {
		j := *rd.jaeger
		set(&j.cfg)
		jt := *j.t
		set(&jt.cfg)
		j.t = &jt
		rd.jaeger = &j
	}
	rd.tempo = &t
	return rd, nil
}

// AttributeProbe is what a Tempo store holds under the cluster attribute names a collector may use: the attribute that
// carries the cluster's value, and the resource attribute names of the spans that carry it.
type AttributeProbe struct {
	// Cluster is the attribute whose value is the cluster's; "" when none of the candidates was found.
	Cluster string
	// Names are the resource attribute names those spans carry.
	Names []string
	Reads int
}

// The attribute names the search asks after the cluster's effective one: fixed tables, never a name read from the store
// or the request; one search whatever their number.
var (
	probeClusterAttributes = []string{"k8s.cluster.name", "cluster", "k8s.cluster"}
	probeMaxClusterNames   = 3
	probeMaxNamespaceNames = 4
	probeTraces            = 20
	probeSpans             = 3
)

// AttributeProbe finds the resource attribute that carries cluster id's value on its spans and the namespace attribute
// names those spans carry, by one TraceQL search (limit probeTraces, probeSpans spans each) that selects those
// attributes, so what the tag list leaves out is read from the spans. namespaces are the namespace attribute names to
// look for after the cluster's own. Tempo only: the other stores differ (ErrNotServed). A sample of probeTraces traces
// that holds only other attributes can still miss a name the spans carry; the two reads of a check cannot rule that out.
func (s *Store) AttributeProbe(ctx context.Context, id string, namespaces []string, start, end time.Time) (AttributeProbe, error) {
	rd, err := s.at(ctx, id)
	if err != nil {
		return AttributeProbe{}, err
	}
	if rd.kind != BackendTempo || rd.jaeger != nil {
		return AttributeProbe{}, ErrNotServed
	}
	cands := []string{rd.tempo.cfg.ClusterAttribute}
	for _, c := range probeClusterAttributes {
		if !slices.Contains(cands, c) {
			cands = append(cands, c)
		}
	}
	if len(cands) > probeMaxClusterNames {
		cands = cands[:probeMaxClusterNames]
	}
	nsNames := []string{rd.tempo.cfg.NamespaceAttribute}
	for _, n := range namespaces {
		if !slices.Contains(nsNames, n) {
			nsNames = append(nsNames, n)
		}
	}
	if len(nsNames) > probeMaxNamespaceNames {
		nsNames = nsNames[:probeMaxNamespaceNames]
	}
	q, err := attributeSampleQuery(cands, rd.value, nsNames)
	if err != nil {
		return AttributeProbe{}, err
	}
	out := AttributeProbe{Reads: 1}
	res, err := rd.tempo.search(ctx, q, start, end, probeTraces, probeSpans)
	if err != nil {
		return out, err
	}
	// Tempo may key a selected attribute with or without its scope.
	key := func(k string) string { return strings.TrimPrefix(k, "resource.") }
	for _, c := range cands {
		for _, tr := range res.Traces {
			for _, sp := range tr.Spans {
				for k, v := range sp.Attributes {
					if key(k) == c && v == rd.value {
						out.Cluster = c
					}
				}
			}
		}
		if out.Cluster != "" {
			break
		}
	}
	if out.Cluster == "" {
		return out, nil
	}
	seen := map[string]bool{}
	for _, tr := range res.Traces {
		for _, sp := range tr.Spans {
			if sp.Attributes[out.Cluster] != rd.value && sp.Attributes["resource."+out.Cluster] != rd.value {
				continue
			}
			for k, v := range sp.Attributes {
				if v != "" && !seen[key(k)] {
					seen[key(k)] = true
					out.Names = append(out.Names, key(k))
				}
			}
		}
	}
	sort.Strings(out.Names)
	return out, nil
}

// NamesIgnored says why the attribute names cluster id has saved are not the ones its reads use ("" when they are, or it
// has none): they would make the cluster and namespace attributes one with the installation's.
func (s *Store) NamesIgnored(ctx context.Context, id string) string {
	if s.Names == nil {
		return ""
	}
	n := s.Names(ctx, id)
	if n == nil {
		return ""
	}
	cluster, namespace := s.cfg.ClusterAttribute, s.cfg.NamespaceAttribute
	if n.Cluster != "" {
		cluster = n.Cluster
	}
	if n.Namespace != "" {
		namespace = n.Namespace
	}
	if cluster == namespace {
		return "the cluster and namespace attributes would be one attribute with the installation's names"
	}
	return ""
}

// AttributesOf is the names of the span attributes cluster id's reads scope by and the value its spans carry in the
// cluster attribute: the install's names where the cluster has none; the value is "" for a cluster with no trace store.
func (s *Store) AttributesOf(ctx context.Context, id string) (cluster, namespace, value string) {
	if rd, err := s.at(ctx, id); err == nil {
		return rd.tempo.cfg.ClusterAttribute, rd.tempo.cfg.NamespaceAttribute, rd.value
	}
	return s.cfg.ClusterAttribute, s.cfg.NamespaceAttribute, ""
}

func (s *Store) installKind() string {
	if s.cfg.Backend == "" {
		return BackendTempo
	}
	return s.cfg.Backend
}

// readerOf builds the readers of a registered store: structs only, the HTTP client is the Store's.
func (s *Store) readerOf(p Place) reader {
	cfg := s.cfg
	cfg.Backend, cfg.AuthHeader, cfg.Tenant = p.Kind, p.AuthHeader, p.Tenant
	cfg.URL, cfg.JaegerServices = strings.TrimRight(p.URL, "/"), nil
	t := &tempo{cfg: cfg, http: s.registered, vt: p.Kind == BackendVictoriaTraces}
	if p.Service != nil {
		cfg.URL, cfg.AuthHeader = "", ""
		if p.Kind == BackendJaeger {
			cfg.JaegerServices = []logsearch.ServiceRef{*p.Service}
		}
		t.cfg, t.service, t.proxy = cfg, p.Service, s.proxy()
	}
	r := reader{kind: p.Kind, tempo: t, value: p.ClusterValue}
	if p.Kind == BackendJaeger {
		if p.Service != nil {
			t.service = nil
		}
		r.jaeger = newJaeger(cfg, t)
		r.jaeger.own = p.Service != nil
	}
	return r
}

// scoped is at with the scope's matchers and resource attributes.
func (s *Store) scoped(ctx context.Context, sc Scope) (reader, []Matcher, map[string][]string, error) {
	rd, err := s.at(ctx, sc.Cluster)
	if err != nil {
		return reader{}, nil, nil, err
	}
	m, attrs := scopeWith(rd.tempo.cfg, rd.value, sc)
	return rd, m, attrs, nil
}

// scopeOf is the scope as the conditions every spanset filter gets and as the resource attributes a span of a trace
// read by ID must carry (one of the values of each), for the cluster value a store holds.
func (s *Store) scopeOf(value string, sc Scope) ([]Matcher, map[string][]string) {
	return scopeWith(s.cfg, value, sc)
}

// scopeWith is scopeOf with the attribute names of cfg: a reader's, which are the cluster's own where it has them.
func scopeWith(cfg Config, value string, sc Scope) ([]Matcher, map[string][]string) {
	m := []Matcher{{Attribute: "resource." + cfg.ClusterAttribute, Value: value}}
	attrs := map[string][]string{cfg.ClusterAttribute: {value}}
	switch {
	case sc.Namespace != "":
		m = append(m, Matcher{Attribute: "resource." + cfg.NamespaceAttribute, Value: sc.Namespace})
		attrs[cfg.NamespaceAttribute] = []string{sc.Namespace}
	case len(sc.Namespaces) > 0:
		names := append([]string(nil), sc.Namespaces...)
		sort.Strings(names)
		m = append(m, Matcher{Attribute: "resource." + cfg.NamespaceAttribute, Any: names})
		attrs[cfg.NamespaceAttribute] = names
	}
	return m, attrs
}

// Configured reports whether cluster id has trace reads.
func (s *Store) Configured(ctx context.Context, id string) bool {
	if s == nil {
		return false
	}
	if s.own(ctx, id) != nil {
		return true
	}
	if missingSource(ctx) {
		return false
	}
	_, ok := s.cfg.Clusters[id]
	return ok
}

// missingSource reports whether a read that found no store of the cluster's own had named one: the install's store
// answers only a read that names none, or names it.
func missingSource(ctx context.Context) bool {
	source := sourceOf(ctx)
	return source != "" && source != pkgcluster.InstallStoreName
}

// Kind is the kind of store cluster id reads: its own, else the install's.
func (s *Store) Kind(ctx context.Context, id string) string {
	if p := s.own(ctx, id); p != nil {
		return p.Kind
	}
	return s.installKind()
}

// ClusterIDs lists the clusters with trace reads, sorted: the install's and those that name a store of their own.
func (s *Store) ClusterIDs(ctx context.Context) []string {
	set := map[string]bool{}
	for id := range s.cfg.Clusters {
		set[id] = true
	}
	if s.OwnStoreClusters != nil {
		for _, id := range s.OwnStoreClusters(ctx) {
			set[id] = true
		}
	}
	ids := make([]string, 0, len(set))
	for id := range set {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

// Allow takes one read from user's budget.
func (s *Store) Allow(user string) bool {
	s.mu.Lock()
	lim, ok := s.users[user]
	if !ok {
		n := s.cfg.PerUserPerMinute
		lim = rate.NewLimiter(rate.Every(time.Minute/time.Duration(n)), n)
		s.users[user] = lim
	}
	s.mu.Unlock()
	return lim.Allow()
}

// Scope is who reads: the cluster, and the namespace a namespace-scoped
// caller names ("" = every namespace, for an unscoped grant), or with
// Namespace empty the namespaces of a grant limited to them (the dashboards'
// query pool, decision D-2): every filter then asks one of them.
type Scope struct {
	Cluster    string
	Namespace  string
	Namespaces []string
}

// Search runs a TraceQL search on the scope's spans.
func (s *Store) Search(ctx context.Context, sc Scope, query string, start, end time.Time, limit, spss int) (SearchResult, error) {
	if limit < 1 || limit > s.cfg.MaxTraces {
		limit = s.cfg.MaxTraces
	}
	if spss < 1 || spss > 10 {
		spss = 3
	}
	rd, m, attrs, err := s.scoped(ctx, sc)
	if err != nil {
		return SearchResult{}, err
	}
	if rd.jaeger != nil {
		res, err := rd.jaeger.search(ctx, s.proxy(), query, attrs, start, end, limit, spss)
		res.Limit = limit
		return res, err
	}
	if rd.kind == BackendVictoriaTraces && containsOr(query) {
		return SearchResult{}, orRefused{}
	}
	q, err := InjectScope(query, m)
	if err != nil {
		return SearchResult{}, err
	}
	res, err := rd.tempo.search(ctx, q, start, end, limit, spss)
	if rd.kind == BackendVictoriaTraces && err == nil {
		res, err = rd.tempo.keepScopedSpans(ctx, res, attrs, limit)
	}
	res.Limit = limit
	return res, err
}

// Metrics runs a TraceQL metrics query (rate(), quantile_over_time() …) on
// the scope's spans.
func (s *Store) Metrics(ctx context.Context, sc Scope, query string, start, end time.Time, step time.Duration) (MetricsResult, error) {
	rd, m, _, err := s.scoped(ctx, sc)
	if err != nil {
		return MetricsResult{}, err
	}
	if rd.jaeger != nil {
		return MetricsResult{Series: []Series{}}, ErrNotServed
	}
	if rd.kind == BackendVictoriaTraces && containsOr(query) {
		return MetricsResult{}, orRefused{}
	}
	// Metrics come back as numbers, so unlike a search's spans they cannot be held to the scope afterwards.
	if rd.kind == BackendVictoriaTraces && needsOr(m) {
		return MetricsResult{}, manyNamespacesRefused{}
	}
	q, err := InjectScope(query, m)
	if err != nil {
		return MetricsResult{}, err
	}
	if step <= 0 {
		step = end.Sub(start) / 120
	}
	if step < 15*time.Second {
		step = 15 * time.Second
	}
	return rd.tempo.metrics(ctx, q, start, end, step.Truncate(time.Second))
}

var traceIDPattern = regexp.MustCompile(`^[0-9a-fA-F]{1,32}$`)

// CheckTraceID refuses what is not a trace ID: up to 32 hex digits (Tempo's
// search writes IDs without their leading zeros).
func CheckTraceID(id string) error {
	if !traceIDPattern.MatchString(id) {
		return fmt.Errorf("%w: a trace ID is up to 32 hex digits", ErrInvalidRequest)
	}
	return nil
}

// padHex is id in lower case with the leading zeros an ID of width hex digits
// has (Tempo leaves them out); what is not hex is returned as it is.
func padHex(id string, width int) string {
	if len(id) >= width || strings.Trim(id, "0123456789abcdefABCDEF") != "" {
		return strings.ToLower(id)
	}
	return strings.Repeat("0", width-len(id)) + strings.ToLower(id)
}

// Trace reads a trace by ID: only the spans of the scope's cluster and
// namespace come back (a trace may cross clusters).
func (s *Store) Trace(ctx context.Context, sc Scope, traceID string, start, end time.Time) (TraceResult, error) {
	return s.TraceSpans(ctx, sc, traceID, start, end, MaxTraceSpans)
}

// CheckSpanCount refuses a count of spans a read may not ask for (1 to MaxTraceSpansAsked).
func CheckSpanCount(n int) error {
	if n < 1 || n > MaxTraceSpansAsked {
		return fmt.Errorf("%w: spans is a number from 1 to %d", ErrInvalidRequest, MaxTraceSpansAsked)
	}
	return nil
}

// TraceSpans is Trace with the most spans it answers: the first spans of the scope (errors first, then by start), the
// rest counted in Truncated.
func (s *Store) TraceSpans(ctx context.Context, sc Scope, traceID string, start, end time.Time, spans int) (TraceResult, error) {
	if err := CheckTraceID(traceID); err != nil {
		return TraceResult{}, err
	}
	if err := CheckSpanCount(spans); err != nil {
		return TraceResult{}, err
	}
	rd, _, attrs, err := s.scoped(ctx, sc)
	if err != nil {
		return TraceResult{}, err
	}
	var res TraceResult
	if rd.jaeger != nil {
		res, err = rd.jaeger.trace(ctx, s.proxy(), padHex(traceID, 32), attrs)
	} else {
		res, err = rd.tempo.trace(ctx, padHex(traceID, 32), start, end, attrs)
	}
	if err == nil && len(res.Spans) == 0 {
		return res, ErrNotFound // the trace has no span in the scope: as if it were not there
	}
	if len(res.Spans) > spans {
		res.Spans, res.Truncated = res.Spans[:spans], true
	}
	return res, err
}

var tagScopes = map[string]bool{"": true, "resource": true, "span": true, "intrinsic": true, "event": true, "link": true, "instrumentation": true}

var tagName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.:/\-]{0,199}$`)

// Tags lists attribute names (scope "" = every scope) on the scope's spans,
// or one attribute's values (tag set, e.g. resource.service.name).
func (s *Store) Tags(ctx context.Context, sc Scope, scopeName, tag string, start, end time.Time) (TagsResult, error) {
	if !tagScopes[scopeName] {
		return TagsResult{}, fmt.Errorf("%w: scope is one of resource, span, intrinsic, event, link, instrumentation", ErrInvalidRequest)
	}
	if tag != "" && !tagName.MatchString(tag) {
		return TagsResult{}, fmt.Errorf("%w: tag %q", ErrInvalidRequest, tag)
	}
	rd, m, _, err := s.scoped(ctx, sc)
	if err != nil {
		return TagsResult{}, err
	}
	if rd.jaeger != nil {
		return rd.jaeger.tags(ctx, s.proxy(), tag, sc.Namespace)
	}
	q, err := InjectScope("{}", m)
	if err != nil {
		return TagsResult{}, err
	}
	if tag != "" {
		return rd.tempo.tagValues(ctx, tag, q, start, end)
	}
	res, err := rd.tempo.tags(ctx, scopeName, q, start, end)
	if names, ok := res.Scopes["intrinsic"]; ok {
		kept := names[:0]
		for _, n := range names {
			if !refusedIntrinsics[n] {
				kept = append(kept, n)
			}
		}
		res.Scopes["intrinsic"] = kept
	}
	return res, err
}

// refusedIntrinsics are the intrinsics InjectScope refuses (they read the
// root span, the parent, the whole trace or tree positions): not offered.
var refusedIntrinsics = map[string]bool{
	"rootName": true, "rootServiceName": true, "rootService": true, "traceDuration": true, "parent": true,
	"trace:rootName": true, "trace:rootService": true, "trace:duration": true,
	"nestedSetLeft": true, "nestedSetRight": true, "nestedSetParent": true,
}

// Sample is one trace of a comparison: its ID and its slowest matched span.
type Sample struct {
	TraceID    string        `json:"traceId"`
	DurationMs float64       `json:"durationMs"`
	Spans      []MatchedSpan `json:"spans"`
}

// CompareResult sums up how long the matched spans took over a sample of
// matching traces (Tempo's first matches in the order it gives them, Jaeger's newest among those Kubeast read; neither promises the newest), with the fastest,
// the slowest and the ones around the median.
type CompareResult struct {
	Traces         int      `json:"traces"`
	P50Ms          float64  `json:"p50Ms"`
	P90Ms          float64  `json:"p90Ms"`
	MaxMs          float64  `json:"maxMs"`
	MinMs          float64  `json:"minMs"`
	Fastest        []Sample `json:"fastest"`
	Typical        []Sample `json:"typical"`
	Slowest        []Sample `json:"slowest"`
	EffectiveQuery string   `json:"effectiveQuery"`
}

// Compare searches up to limit traces and ranks them by their slowest
// matched span (the whole trace's duration may include spans outside the
// scope, so it is not used).
func (s *Store) Compare(ctx context.Context, sc Scope, query string, start, end time.Time, limit, perGroup int) (CompareResult, error) {
	found, err := s.Search(ctx, sc, query, start, end, limit, 3)
	res := CompareResult{EffectiveQuery: found.EffectiveQuery, Fastest: []Sample{}, Typical: []Sample{}, Slowest: []Sample{}}
	if err != nil {
		return res, err
	}
	if perGroup < 1 || perGroup > 5 {
		perGroup = 3
	}
	samples := make([]Sample, 0, len(found.Traces))
	for _, t := range found.Traces {
		smp := Sample{TraceID: t.TraceID, Spans: t.Spans}
		for _, sp := range t.Spans {
			if sp.DurationMs > smp.DurationMs {
				smp.DurationMs = sp.DurationMs
			}
		}
		samples = append(samples, smp)
	}
	sort.SliceStable(samples, func(i, j int) bool { return samples[i].DurationMs < samples[j].DurationMs })
	res.Traces = len(samples)
	if len(samples) == 0 {
		return res, nil
	}
	at := func(p float64) float64 { return samples[int(p*float64(len(samples)-1))].DurationMs }
	res.MinMs, res.P50Ms, res.P90Ms, res.MaxMs = samples[0].DurationMs, at(0.5), at(0.9), samples[len(samples)-1].DurationMs
	take := func(from, n int) []Sample {
		if from < 0 {
			from = 0
		}
		if from+n > len(samples) {
			n = len(samples) - from
		}
		return append([]Sample{}, samples[from:from+n]...)
	}
	res.Fastest = take(0, perGroup)
	res.Typical = take(len(samples)/2-perGroup/2, perGroup)
	res.Slowest = take(len(samples)-perGroup, perGroup)
	for i, j := 0, len(res.Slowest)-1; i < j; i, j = i+1, j-1 {
		res.Slowest[i], res.Slowest[j] = res.Slowest[j], res.Slowest[i]
	}
	return res, nil
}
