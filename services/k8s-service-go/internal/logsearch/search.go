package logsearch

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/time/rate"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// ErrNotConfigured is a search on a cluster with no log store.
var ErrNotConfigured = errors.New("log search is not configured for this cluster")

// ErrNamesUnreadable is a read refused because the cluster's settings, which may hold its own label names, could not
// be read: it is not read with the installation's names instead.
var ErrNamesUnreadable = errors.New("the cluster's settings could not be read or its client could not be made")

// ErrStoresUnlisted is a read that names a log store while the cluster's stores could not be read: whether it has one of
// that name is not known.
var ErrStoresUnlisted = errors.New("the cluster's log stores cannot be read now: try again shortly")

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
	// OwnStores lists every log store a cluster registered, by name (nil = the cluster has none). When it is set and
	// the cluster has stores, they answer before OwnStore does: a read names one with WithSource, else the default.
	OwnStores func(ctx context.Context, id string) []NamedStore

	// ProxyClient and ProxyAllowed read a store that is a Service in its
	// cluster (Store.Service) through that cluster's API server as the person
	// in ctx: the API server's address with a client that sends as them, and
	// the cluster's answer to their get on the Service's services/proxy. A
	// Service store is not read without both.
	ProxyClient  func(ctx context.Context) (host string, client *http.Client, err error)
	ProxyAllowed func(ctx context.Context, namespace, name string) (bool, error)

	// Names returns the log label names cluster id's reads use in place of the install's (nil = the install's); they
	// apply to every store of the cluster of the kind they name. nil = no cluster has any.
	Names func(ctx context.Context, id string) *cluster.LogNames
	// NamesUnreadable says cluster id's settings could not be read, so whether it has names is not known: its reads
	// are refused (ErrNamesUnreadable). nil = never.
	NamesUnreadable func(ctx context.Context, id string) bool
	// StoresUnlisted reports that cluster id's registered stores could not be read, so their names are not known
	// (ErrStoresUnlisted for a read that names one). nil = never.
	StoresUnlisted func(ctx context.Context, id string) bool
	// SharedRefusal says why a read of cluster id's store at an address (the install's or a registered one) is refused:
	// the store is read by other clusters and this read names no cluster in it (no value, or no label to carry it);
	// nil error = read it. The hook itself nil = never.
	SharedRefusal func(ctx context.Context, id string, store Store) error

	// Clusters lists every registered cluster: with Config.Service each of
	// them that names no store of its own has log search in that Service.
	Clusters func(ctx context.Context) []string

	// service is Config.Service read.
	service *ServiceRef

	mu    sync.Mutex
	users map[string]*rate.Limiter

	placesMu sync.Mutex

	// collided are the names already warned about (cluster and names), so a read logs them once per process.
	collided sync.Map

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
	if store, _, ok := s.resolve(ctx, id); ok {
		return s.cfgOf(store)
	}
	if s.cfg.Backend == cluster.LogStoreKindVictoriaLogs {
		return s.vl.cfg
	}
	return s.lcfg
}

// cfgOf is the configuration a read of store is made with: its kind's, with the cluster's own label names when it has
// them (resolve set them). Without names it is the shared value itself.
func (s *Searcher) cfgOf(store Store) Config {
	c := s.lcfg
	if store.Kind == cluster.LogStoreKindVictoriaLogs {
		c = s.vl.cfg
	}
	if store.labels != nil {
		c.Labels = *store.labels
	}
	return c
}

// lokiOf is the reader of a Loki store with the cluster's label names: the shared one without names, else a copy of it
// (the HTTP clients are shared) whose configuration has them.
func (s *Searcher) lokiOf(store Store) *loki {
	if store.labels == nil {
		return s.store
	}
	l := *s.store
	l.cfg.Labels = *store.labels
	return &l
}

// vlOf is lokiOf for a VictoriaLogs store.
func (s *Searcher) vlOf(store Store) *vlogs {
	if store.labels == nil {
		return s.vl
	}
	v := *s.vl
	v.cfg.Labels = *store.labels
	inner := *v.l
	inner.cfg.Labels = *store.labels
	v.l = &inner
	return &v
}

// namesFor is the label names cluster id's reads of a store of kind use when they are not the install's: nil without
// names for that kind, or when they are the install's.
func (s *Searcher) namesFor(ctx context.Context, id, kind string) *Labels {
	if s.Names == nil {
		return nil
	}
	names := s.Names(ctx, id)
	if names == nil || names.Kind != kind {
		return nil
	}
	base := s.lcfg
	if kind == cluster.LogStoreKindVictoriaLogs {
		base = s.vl.cfg
	}
	if why := base.namesCollide(names); why != "" {
		inMetadata := "unset"
		if names.PodInMetadata != nil {
			inMetadata = strconv.FormatBool(*names.PodInMetadata)
		}
		key := fmt.Sprintf("%s|%s|%s|%s|%s|%s|%s|%s|%s", id, names.Kind, names.Cluster, names.Namespace, names.Pod, names.Container, names.Service, inMetadata, why)
		if _, seen := s.collided.LoadOrStore(key, true); !seen {
			slog.Warn("cluster log label names not used", "cluster", id, "reason", why)
		}
	}
	eff := base.withNames(names).Labels
	if eff == base.Labels {
		return nil
	}
	return &eff
}

// NamesIgnored says why the label names cluster id has saved for its log store are not the ones its reads use ("" when
// they are, or it has none): they would make two labels one with the installation's.
func (s *Searcher) NamesIgnored(ctx context.Context, id string) string {
	if s.Names == nil {
		return ""
	}
	names := s.Names(ctx, id)
	if names == nil || names.Kind != s.Kind(ctx, id) {
		return ""
	}
	base := s.lcfg
	if names.Kind == cluster.LogStoreKindVictoriaLogs {
		base = s.vl.cfg
	}
	return base.namesCollide(names)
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
	if ok {
		store.labels = s.namesFor(ctx, id, store.Kind)
	}
	return store, value, ok
}

// readStore is resolve for a read: a cluster whose settings could not be read (NamesUnreadable) is refused, not read
// by the installation's names; a cluster with no store is ErrNotConfigured.
func (s *Searcher) readStore(ctx context.Context, id string) (Store, string, error) {
	if s.NamesUnreadable != nil && s.NamesUnreadable(ctx, id) {
		return Store{}, "", ErrNamesUnreadable
	}
	store, value, ok := s.resolve(ctx, id)
	if !ok {
		return Store{}, "", ErrNotConfigured
	}
	// A store at an address (the install's or a registered one) is asked about when this cluster's reads of it carry no
	// cluster matcher: no value, or no label name to put it in (the install's, or the cluster's own names).
	if s.SharedRefusal != nil && store.URL != "" && store.Service == nil {
		if named := value != "" && s.cfgOf(store).Labels.Cluster != ""; !named {
			if err := s.SharedRefusal(ctx, id, store); err != nil {
				return Store{}, "", err
			}
		}
	}
	return store, value, nil
}

func (s *Searcher) pick(ctx context.Context, id string) (Store, string, bool) {
	var own []NamedStore
	if s.OwnStores != nil {
		own = s.OwnStores(ctx, id)
	}
	if sourceOf(ctx) == cluster.InstallStoreName {
		return s.installStore(id)
	}
	if len(own) > 0 {
		if n, ok, _ := s.pickOwn(ctx, own, s.installOf(id)); ok {
			return s.readsOf(id, n.Store), n.Store.ClusterLabel, true
		}
	}
	// a read that names a store gets that one or none
	if sourceOf(ctx) != "" {
		return Store{}, "", false
	}
	if len(own) == 0 && s.OwnStore != nil {
		if own := s.OwnStore(ctx, id); own != nil {
			return s.readsOf(id, *own), own.ClusterLabel, true
		}
	}
	if store, value, ok := s.installStore(id); ok {
		return store, value, true
	}
	return Store{}, "", false
}

// installOf reports whether the install-wide store (the chart's) reads cluster id's logs.
func (s *Searcher) installOf(id string) bool {
	_, _, ok := s.installStore(id)
	return ok
}

// installStore is the chart's store for cluster id: its URL for the clusters it lists, else its Service.
func (s *Searcher) installStore(id string) (Store, string, bool) {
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
	store, value, err := s.readStore(ctx, req.Cluster)
	if err != nil {
		return Result{}, err
	}
	if store.Kind == cluster.LogStoreKindVictoriaLogs {
		res, err := s.vlOf(store).search(ctx, req, store, value)
		res.HiddenNamespace = req.HiddenNamespace
		res.Backend = s.backendTag(store.Kind)
		return res, err
	}
	res, err := s.lokiOf(store).search(ctx, req, store, value)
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
	// Sources asks for the lines' levels and labels (Result.Streams) and, of a Loki, its categorized labels, so each
	// line gives the answer its FieldSources.
	Sources bool
	// Instant, with Metric, reads a metric query at End alone (/loki/api/v1/query, Result.ResultType "vector"); a
	// log query is refused (ErrNotMetricQuery, or the store's 400).
	Instant bool
	// HiddenNamespace is left out of a query across namespaces.
	HiddenNamespace string
	// Namespaces, with Namespace empty: the query reads these namespaces only (a grant limited to them, scopeIn).
	Namespaces []string
}

// Query adds the matchers of a structured search (scope) to every stream
// selector of req.Query, then runs it. The query actually sent comes back as
// Result.EffectiveQuery.
func (s *Searcher) Query(ctx context.Context, req QueryRequest) (Result, error) {
	store, value, err := s.readStore(ctx, req.Cluster)
	if err != nil {
		return Result{}, err
	}
	if store.Kind == cluster.LogStoreKindVictoriaLogs {
		res, err := s.vlOf(store).query(ctx, req, store, value)
		res.Backend = s.backendTag(store.Kind)
		return res, err
	}
	effective, err := InjectMatchers(req.Query, s.cfgOf(store).scopeIn(value, req.Namespace, req.Namespaces, req.HiddenNamespace))
	if err != nil {
		return Result{}, err
	}
	if err := checkRanges(effective, s.cfg.MaxRangeSelector); err != nil {
		return Result{}, err
	}
	var res Result
	if req.Metric && req.Instant {
		res, err = s.lokiOf(store).instantQuery(ctx, store, effective, req.End, req.Limit)
	} else {
		res, err = s.lokiOf(store).rangeQuery(ctx, store, effective, req.Start, req.End, req.Limit, req.Forward, req.Step, req.Metric, req.Sources)
	}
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

// scopeIn is scope for a read of the namespaces of a grant limited to them (the dashboards' query pool, decision
// D-2): with namespace empty and namespaces given, the namespace label's matcher is = for one and =~ "a|b" for more —
// Loki anchors a regex matcher at both ends and each name is quoted, so it matches exactly those — kept with the
// query's own matchers on that label (AND), as every injected matcher is. Otherwise it is scope.
func (c Config) scopeIn(value, namespace string, namespaces []string, hidden string) []Matcher {
	if namespace != "" || len(namespaces) == 0 {
		return c.scope(value, namespace, hidden)
	}
	names := append([]string(nil), namespaces...)
	sort.Strings(names)
	var m []Matcher
	if c.Labels.Cluster != "" && value != "" {
		m = append(m, Matcher{Name: c.Labels.Cluster, Value: value})
	}
	if len(names) == 1 {
		m = append(m, Matcher{Name: c.Labels.Namespace, Value: names[0]})
	} else {
		quoted := make([]string, len(names))
		for i, n := range names {
			quoted[i] = regexp.QuoteMeta(n)
		}
		m = append(m, Matcher{Name: c.Labels.Namespace, Value: strings.Join(quoted, "|"), Regex: true})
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
	// Namespaces, with Namespace empty: the read is of these namespaces' streams only (scopeIn).
	Namespaces []string
}

// Labels lists label names or values on the streams of req's cluster and
// namespace only: the store is asked with the same selector a structured
// search starts from.
func (s *Searcher) Labels(ctx context.Context, req LabelsRequest) (LabelsResult, error) {
	store, value, err := s.readStore(ctx, req.Cluster)
	if err != nil {
		return LabelsResult{}, err
	}
	if store.Kind == cluster.LogStoreKindVictoriaLogs {
		if err := s.cfgOf(store).CheckLabelName(req.Label); err != nil {
			return LabelsResult{}, err
		}
		res, err := s.vlOf(store).labels(ctx, store, req, value)
		res.Backend = s.backendTag(store.Kind)
		return res, err
	}
	if err := s.cfgOf(store).CheckLabelName(req.Label); err != nil {
		return LabelsResult{}, err
	}
	res, err := s.lokiOf(store).labels(ctx, store, req.Label, s.cfgOf(store).LogQL(Request{Namespace: req.Namespace, Namespaces: req.Namespaces, HiddenNamespace: req.HiddenNamespace}, value), req.Start, req.End)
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
	store, value, err := s.readStore(ctx, req.Cluster)
	if err != nil {
		return PatternsResult{}, err
	}
	if store.Kind == cluster.LogStoreKindVictoriaLogs {
		res, err := s.vlOf(store).patterns(ctx, store, req, value)
		res.Backend = s.backendTag(store.Kind)
		return res, err
	}
	effective, err := InjectMatchers(req.Query, s.cfgOf(store).scopeIn(value, req.Namespace, req.Namespaces, req.HiddenNamespace))
	if err != nil {
		return PatternsResult{}, err
	}
	res, err := s.lokiOf(store).patterns(ctx, store, effective, req.Start, req.End)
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
	var own []NamedStore
	if s.OwnStores != nil {
		own = s.OwnStores(ctx, id)
	}
	if len(own) > 0 {
		if _, picked, _ := s.pickOwn(ctx, own, s.installOf(id)); picked {
			source = "cluster"
		}
	} else if s.OwnStore != nil && s.OwnStore(ctx, id) != nil {
		source = "cluster"
	}
	if store.Kind == cluster.LogStoreKindVictoriaLogs {
		return s.vlOf(store).status(ctx, store, value, source)
	}
	err := s.lokiOf(store).health(ctx, store)
	out := map[string]interface{}{
		"available":     err == nil,
		"source":        source,
		"endpoint":      store.URL,
		"auth":          store.AuthHeader != "",
		"tenant":        store.Tenant,
		"cluster_label": value,
		"label_name":    s.cfgOf(store).Labels.Cluster,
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
