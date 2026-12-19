package traces

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/time/rate"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// ErrNotConfigured is a read on a cluster with no trace store entry.
var ErrNotConfigured = errors.New("trace store is not configured for this cluster")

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

// own is the store cluster id names for itself, when it names one with a cluster value.
func (s *Store) own(ctx context.Context, id string) *Place {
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
	if p := s.own(ctx, id); p != nil {
		switch p.Kind {
		case BackendTempo, BackendJaeger, BackendVictoriaTraces:
			return s.readerOf(*p), nil
		}
		return reader{}, ErrNotConfigured
	}
	value, ok := s.cfg.Clusters[id]
	if !ok {
		return reader{}, ErrNotConfigured
	}
	return reader{kind: s.installKind(), tempo: s.tempo, jaeger: s.jaeger, value: value}, nil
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
func (s *Store) scoped(ctx context.Context, sc Scope) (reader, []Matcher, map[string]string, error) {
	rd, err := s.at(ctx, sc.Cluster)
	if err != nil {
		return reader{}, nil, nil, err
	}
	m := []Matcher{{Attribute: "resource." + s.cfg.ClusterAttribute, Value: rd.value}}
	attrs := map[string]string{s.cfg.ClusterAttribute: rd.value}
	if sc.Namespace != "" {
		m = append(m, Matcher{Attribute: "resource." + s.cfg.NamespaceAttribute, Value: sc.Namespace})
		attrs[s.cfg.NamespaceAttribute] = sc.Namespace
	}
	return rd, m, attrs, nil
}

// Configured reports whether cluster id has trace reads.
func (s *Store) Configured(ctx context.Context, id string) bool {
	if s == nil {
		return false
	}
	if s.own(ctx, id) != nil {
		return true
	}
	_, ok := s.cfg.Clusters[id]
	return ok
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
// caller names ("" = every namespace, for an unscoped grant).
type Scope struct {
	Cluster   string
	Namespace string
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
		return rd.jaeger.search(ctx, s.proxy(), query, attrs, start, end, limit, spss)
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
	if err := CheckTraceID(traceID); err != nil {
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
