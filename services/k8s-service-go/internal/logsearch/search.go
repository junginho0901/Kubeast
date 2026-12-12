package logsearch

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"sync"
	"time"

	"golang.org/x/time/rate"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// ErrNotConfigured is a search on a cluster with no log store.
var ErrNotConfigured = errors.New("log search is not configured for this cluster")

// Searcher runs searches for the configured clusters and keeps the per-user
// rate limit (per k8s-service replica).
type Searcher struct {
	cfg Config
	// lcfg is cfg as a Loki store is read (cfg itself when the deployment's Backend is loki).
	lcfg Config
	// store reads a Loki store and vl a VictoriaLogs one; each cluster's store says which (Store.Kind).
	store *loki
	vl    *vlogs

	// OwnStore returns the store a cluster names for itself (nil = none) and
	// OwnStoreClusters lists the clusters that name one; both nil = only the
	// deployment-wide store. A cluster's own store comes before the
	// deployment-wide one.
	OwnStore         func(ctx context.Context, id string) *Store
	OwnStoreClusters func(ctx context.Context) []string

	// ProxyClient and ProxyAllowed read a store that is a Service in its
	// cluster (Store.Service) through that cluster's API server as the person
	// in ctx: the API server's address with a client that sends as them, and
	// the cluster's answer to their get on the Service's services/proxy. A
	// Service store is not read without both.
	ProxyClient  func(ctx context.Context) (host string, client *http.Client, err error)
	ProxyAllowed func(ctx context.Context, namespace, name string) (bool, error)

	// Clusters lists every registered cluster: with Config.Service each of
	// them that names no store of its own has log search in that Service.
	Clusters func(ctx context.Context) []string

	// service is Config.Service read.
	service *ServiceRef

	mu    sync.Mutex
	users map[string]*rate.Limiter

	placesMu  sync.Mutex
	places    map[string]*limits.Slots // cluster ID → its reads through the API server
	urlPlaces map[string]*limits.Slots // store URL → its reads, with URLConcurrency
}

// New validates cfg and returns a searcher.
func New(cfg Config) (*Searcher, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	s := &Searcher{cfg: cfg, users: map[string]*rate.Limiter{}}
	s.lcfg = cfg.asKind(cluster.LogStoreKindLoki)
	s.store = newLoki(s.lcfg)
	s.vl = newVlogs(cfg.asKind(cluster.LogStoreKindVictoriaLogs))
	if cfg.Service != "" {
		svc, _ := ParseService(cfg.Service) // Validate read it
		s.service = &svc
	}
	return s, nil
}

// Config returns the configuration the searcher was built with.
func (s *Searcher) Config() Config { return s.cfg }

// Kind is the kind of cluster id's log store; the deployment's Backend when the cluster has none.
func (s *Searcher) Kind(ctx context.Context, id string) string {
	if store, _, ok := s.resolve(ctx, id); ok {
		return store.Kind
	}
	return s.cfg.Backend
}

// ConfigOf is the configuration cluster id's store is read with: its kind's label names.
func (s *Searcher) ConfigOf(ctx context.Context, id string) Config {
	if s.Kind(ctx, id) == cluster.LogStoreKindVictoriaLogs {
		return s.vl.cfg
	}
	return s.lcfg
}

// backendTag is the kind a read's answer names: only where the cluster's store is VictoriaLogs or the deployment's default is.
func (s *Searcher) backendTag(kind string) string {
	if kind == cluster.LogStoreKindVictoriaLogs || s.cfg.Backend == cluster.LogStoreKindVictoriaLogs {
		return kind
	}
	return ""
}

// BackendOf is what cluster id's answers and features name as its store's kind ("" = not named).
func (s *Searcher) BackendOf(ctx context.Context, id string) string {
	return s.backendTag(s.Kind(ctx, id))
}

// resolve picks cluster id's store and the value of the cluster label its
// streams carry there: the cluster's own store (its URL, else its Service),
// then the deployment's URL for the clusters it lists, then the deployment's
// Service, a Loki in each cluster that holds that cluster's logs. A store
// that names no kind is of the deployment's Backend.
func (s *Searcher) resolve(ctx context.Context, id string) (Store, string, bool) {
	store, value, ok := s.pick(ctx, id)
	if ok && store.Kind == "" {
		store.Kind = s.cfg.Backend
	}
	return store, value, ok
}

func (s *Searcher) pick(ctx context.Context, id string) (Store, string, bool) {
	if s.OwnStore != nil {
		if own := s.OwnStore(ctx, id); own != nil {
			return s.readsOf(id, *own), own.ClusterLabel, true
		}
	}
	if value, ok := s.cfg.Clusters[id]; ok && s.cfg.URL != "" {
		return s.readsOf(id, s.cfg.global()), value, true
	}
	if s.service != nil && id != "" {
		return s.readsOf(id, Store{Service: s.service, Tenant: s.cfg.Tenant}), "", true
	}
	return Store{}, "", false
}

// readsOf is store as cluster id reads it: a Service through id's API server,
// in its places; a URL in that URL's places when URLConcurrency sets them.
func (s *Searcher) readsOf(id string, store Store) Store {
	if store.Service != nil {
		store.through = &serviceReads{client: s.ProxyClient, allowed: s.ProxyAllowed, places: s.placesOf(id), queue: s.cfg.proxyQueue(), timeout: s.cfg.Timeout}
	} else if s.cfg.URLConcurrency > 0 && store.URL != "" {
		store.urlPlaces, store.urlQueue = s.urlPlacesOf(store.URL), s.cfg.proxyQueue()
	}
	return store
}

// urlPlacesOf is the places of the reads of store URL u, made on its first
// read: clusters sharing a store share its places.
func (s *Searcher) urlPlacesOf(u string) *limits.Slots {
	s.placesMu.Lock()
	defer s.placesMu.Unlock()
	if s.urlPlaces == nil {
		s.urlPlaces = map[string]*limits.Slots{}
	}
	places := s.urlPlaces[u]
	if places == nil {
		places = limits.NewSlots("log store reads of one store URL", s.cfg.URLConcurrency)
		s.urlPlaces[u] = places
	}
	return places
}

// placesOf is cluster id's places for reads through its API server, made on its first read.
func (s *Searcher) placesOf(id string) *limits.Slots {
	s.placesMu.Lock()
	defer s.placesMu.Unlock()
	if s.places == nil {
		s.places = map[string]*limits.Slots{}
	}
	places := s.places[id]
	if places == nil {
		places = limits.NewSlots("log store reads through the API server of cluster "+id, s.cfg.proxyPlaces())
		s.places[id] = places
	}
	return places
}

// Configured reports whether cluster id has log search.
func (s *Searcher) Configured(ctx context.Context, id string) bool {
	if s == nil {
		return false
	}
	_, _, ok := s.resolve(ctx, id)
	return ok
}

// ClusterIDs lists the clusters with log search, sorted: the deployment-wide
// map and those naming their own store.
func (s *Searcher) ClusterIDs(ctx context.Context) []string {
	seen := map[string]bool{}
	if s.cfg.URL != "" {
		for id := range s.cfg.Clusters {
			seen[id] = true
		}
	}
	if s.OwnStoreClusters != nil {
		for _, id := range s.OwnStoreClusters(ctx) {
			seen[id] = true
		}
	}
	if s.service != nil && s.Clusters != nil {
		for _, id := range s.Clusters(ctx) {
			seen[id] = true
		}
	}
	ids := make([]string, 0, len(seen))
	for id := range seen {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

// Allow takes one search from user's budget.
func (s *Searcher) Allow(user string) bool {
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

// Search runs a normalized request on its cluster's streams.
func (s *Searcher) Search(ctx context.Context, req Request) (Result, error) {
	store, value, ok := s.resolve(ctx, req.Cluster)
	if !ok {
		return Result{}, ErrNotConfigured
	}
	if store.Kind == cluster.LogStoreKindVictoriaLogs {
		res, err := s.vl.search(ctx, req, store, value)
		res.HiddenNamespace = req.HiddenNamespace
		res.Backend = s.backendTag(store.Kind)
		return res, err
	}
	res, err := s.store.search(ctx, req, store, value)
	res.HiddenNamespace = req.HiddenNamespace
	res.Backend = s.backendTag(store.Kind)
	return res, err
}

// QueryRequest is a LogQL query written by hand or by the AI, run on one cluster (and
// one namespace, when Namespace is set) with the range already normalized.
type QueryRequest struct {
	Cluster   string
	Namespace string
	Query     string
	Start     time.Time
	End       time.Time
	Limit     int
	Forward   bool
	// Metric also runs a metric query (Result.Series, at Step when set);
	// without it one is refused with ErrNotLogQuery.
	Metric bool
	Step   time.Duration
	// HiddenNamespace is left out of a query across namespaces.
	HiddenNamespace string
}

// Query adds the matchers of a structured search (scope) to every stream
// selector of req.Query, then runs it. The query actually sent comes back as
// Result.EffectiveQuery.
func (s *Searcher) Query(ctx context.Context, req QueryRequest) (Result, error) {
	store, value, ok := s.resolve(ctx, req.Cluster)
	if !ok {
		return Result{}, ErrNotConfigured
	}
	if store.Kind == cluster.LogStoreKindVictoriaLogs {
		res, err := s.vl.query(ctx, req, store, value)
		res.Backend = s.backendTag(store.Kind)
		return res, err
	}
	effective, err := InjectMatchers(req.Query, s.lcfg.scope(value, req.Namespace, req.HiddenNamespace))
	if err != nil {
		return Result{}, err
	}
	res, err := s.store.rangeQuery(ctx, store, effective, req.Start, req.End, req.Limit, req.Forward, req.Step, req.Metric)
	res.EffectiveQuery = effective
	res.Backend = s.backendTag(store.Kind)
	return res, err
}

// scope is the matchers every read of cluster label value value starts from,
// a structured search (LogQL) and a query written by hand or by the AI alike:
// the cluster's, when the store has a cluster label and this cluster a value
// in it; the namespace's, or across namespaces one that asks for a namespace
// label, so streams without one (node or control-plane logs kept in the same
// store) are not read; and the hidden namespace's.
func (c Config) scope(value, namespace, hidden string) []Matcher {
	var m []Matcher
	if c.Labels.Cluster != "" && value != "" {
		m = append(m, Matcher{Name: c.Labels.Cluster, Value: value})
	}
	if namespace != "" {
		m = append(m, Matcher{Name: c.Labels.Namespace, Value: namespace})
	} else {
		m = append(m, Matcher{Name: c.Labels.Namespace, Value: ".+", Regex: true})
	}
	if hidden != "" {
		m = append(m, Matcher{Name: c.Labels.Namespace, Value: hidden, Not: true})
	}
	return m
}

// LabelsRequest asks for the label names (Label empty) or one label's values
// on a cluster's streams (one namespace's, when Namespace is set).
type LabelsRequest struct {
	Cluster   string
	Namespace string
	Label     string
	Start     time.Time
	End       time.Time
	// HiddenNamespace is left out of a read across namespaces.
	HiddenNamespace string
}

// Labels lists label names or values on the streams of req's cluster and
// namespace only: the store is asked with the same selector a structured
// search starts from.
func (s *Searcher) Labels(ctx context.Context, req LabelsRequest) (LabelsResult, error) {
	store, value, ok := s.resolve(ctx, req.Cluster)
	if !ok {
		return LabelsResult{}, ErrNotConfigured
	}
	if store.Kind == cluster.LogStoreKindVictoriaLogs {
		if err := s.vl.cfg.CheckLabelName(req.Label); err != nil {
			return LabelsResult{}, err
		}
		res, err := s.vl.labels(ctx, store, req, value)
		res.Backend = s.backendTag(store.Kind)
		return res, err
	}
	if err := s.lcfg.CheckLabelName(req.Label); err != nil {
		return LabelsResult{}, err
	}
	res, err := s.store.labels(ctx, store, req.Label, s.lcfg.LogQL(Request{Namespace: req.Namespace, HiddenNamespace: req.HiddenNamespace}, value), req.Start, req.End)
	res.Backend = s.backendTag(store.Kind)
	return res, err
}

// CheckLabelName refuses a label name Loki would not take ("" = none asked).
func CheckLabelName(name string) error {
	if name != "" && !labelName.MatchString(name) {
		return fmt.Errorf("%w: label name %q", ErrInvalidLogQL, name)
	}
	return nil
}

// Patterns runs req.Query (a stream selector) on the store's pattern
// ingester with the cluster and namespace matchers added.
func (s *Searcher) Patterns(ctx context.Context, req QueryRequest) (PatternsResult, error) {
	store, value, ok := s.resolve(ctx, req.Cluster)
	if !ok {
		return PatternsResult{}, ErrNotConfigured
	}
	if store.Kind == cluster.LogStoreKindVictoriaLogs {
		res, err := s.vl.patterns(ctx, store, req, value)
		res.Backend = s.backendTag(store.Kind)
		return res, err
	}
	effective, err := InjectMatchers(req.Query, s.lcfg.scope(value, req.Namespace, req.HiddenNamespace))
	if err != nil {
		return PatternsResult{}, err
	}
	res, err := s.store.patterns(ctx, store, effective, req.Start, req.End)
	res.EffectiveQuery = effective
	res.Backend = s.backendTag(store.Kind)
	return res, err
}

// Status says where cluster id's log search reads from and whether that
// store answers (GET /api/v1/logsearch/status).
func (s *Searcher) Status(ctx context.Context, id string) map[string]interface{} {
	store, value, ok := s.resolve(ctx, id)
	if !ok {
		return map[string]interface{}{
			"available": false, "source": "none",
			"message": "no log store for this cluster: list it in features.logSearch.clusters or name its own store in Admin → Clusters",
		}
	}
	source := "global"
	if s.OwnStore != nil && s.OwnStore(ctx, id) != nil {
		source = "cluster"
	}
	if store.Kind == cluster.LogStoreKindVictoriaLogs {
		return s.vl.status(ctx, store, value, source)
	}
	err := s.store.health(ctx, store)
	out := map[string]interface{}{
		"available":     err == nil,
		"source":        source,
		"endpoint":      store.URL,
		"auth":          store.AuthHeader != "",
		"tenant":        store.Tenant,
		"cluster_label": value,
		"label_name":    s.lcfg.Labels.Cluster,
	}
	if t := s.backendTag(store.Kind); t != "" {
		out["backend"] = t
	}
	if store.Service != nil {
		out["via"] = "service"
		out["endpoint"] = store.Service.String()
		out["auth"] = false
	}
	if err != nil {
		out["message"] = err.Error()
		if errors.Is(err, ErrBusy) {
			// every place of the cluster is reading: the store is not asked now
			out["busy"] = true
		}
	}
	return out
}
