package profiles

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/time/rate"

	pkgcluster "github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// SignalProfiles is the signal name of a cluster's profile stores in the registry (pkg/cluster).
const SignalProfiles pkgcluster.Signal = "profiles"

// The errors a read answers with.
var (
	ErrNotConfigured  = errors.New("profile store is not configured for this cluster")
	ErrInvalidRequest = errors.New("invalid request")
	ErrTimeout        = errors.New("profile store did not answer in time")
	ErrNotServed      = errors.New("not served by this profile store")
	// ErrNamesUnreadable is a read refused because the cluster's settings, which may hold its own label names, could
	// not be read: it is not read with the installation's names instead.
	ErrNamesUnreadable = errors.New("the cluster's settings could not be read or its client could not be made")
	// ErrScopeUnsupported is a read limited to namespaces of a store that cannot hold it to them.
	ErrScopeUnsupported = errors.New("this profile store cannot keep a namespace limit; it needs access to the whole cluster")
	ErrTooLarge         = errors.New("answer too large — narrow the time range or filters")
	// the two refusals of an answer by what it holds, which a narrower read may not change
	errManyValues = fmt.Errorf("%w; if it stays, the store's answer holds more values than a profile answer does", ErrTooLarge)
	errManyTypes  = tooLarge("the store lists too many profile types in this range")
)

// tooLarge is ErrTooLarge in words of its own, for a read that has no filters to narrow.
type tooLarge string

func (e tooLarge) Error() string { return "answer too large — " + string(e) }

func (tooLarge) Unwrap() error { return ErrTooLarge }

// StoreError is a non-200 answer from the store.
type StoreError struct {
	Status int
	Body   string
}

func (e *StoreError) Error() string {
	return fmt.Sprintf("profile store answered %d: %s", e.Status, e.Body)
}

// Place is a profile store a cluster registered for itself.
type Place struct {
	Kind       string
	URL        string
	AuthHeader string
	Tenant     string
	// ClusterValue is the value of the cluster label this cluster's profiles carry there.
	ClusterValue string
}

// NamedPlace is one of a cluster's own profile stores.
type NamedPlace struct {
	Name        string
	DisplayName string
	Default     bool
	Place       Place
}

type sourceKey struct{}

// WithSource makes the reads under ctx go to the profile store of the cluster named name; "" takes the default store.
func WithSource(ctx context.Context, name string) context.Context {
	return context.WithValue(ctx, sourceKey{}, name)
}

func sourceOf(ctx context.Context) string {
	v, _ := ctx.Value(sourceKey{}).(string)
	return v
}

// StoreInfo is one profile store of a cluster as /cluster/features lists it: names and kinds, never an address.
type StoreInfo struct {
	Name        string
	DisplayName string
	Kind        string
	Default     bool
	Install     bool
}

// Scope is who reads: the cluster, and the namespace a namespace-scoped caller names, or with Namespace empty the
// namespaces of a grant limited to them (every read then asks one of them).
type Scope struct {
	Cluster    string
	Namespace  string
	Namespaces []string
}

// Store runs the reads for the configured clusters and keeps the per-user rate limit (per k8s-service replica).
type Store struct {
	cfg        Config
	install    *http.Client
	registered *http.Client

	// OwnStores lists every profile store a cluster registered, by name (nil = none). The registry's signal for it comes
	// with the metrics-store registration (W-11); until then nothing sets this and the install's store alone answers.
	OwnStores func(ctx context.Context, id string) []NamedPlace
	// OwnStoreClusters lists the clusters that registered one.
	OwnStoreClusters func(ctx context.Context) []string
	// Names returns the label names cluster id's reads use in place of the install's (nil = the install's); they
	// apply to the cluster's own stores and to the install's alike. nil = no cluster has any.
	Names func(ctx context.Context, id string) *pkgcluster.ProfileNames
	// NamesUnreadable says cluster id's settings could not be read, so whether it has names is not known: its reads
	// are refused (ErrNamesUnreadable). nil = never.
	NamesUnreadable func(ctx context.Context, id string) bool
	// collided are the names already warned about, so a read logs them once per process.
	collided sync.Map

	mu    sync.Mutex
	users map[string]*rate.Limiter
}

// New validates cfg and returns a store.
func New(cfg Config) (*Store, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	return &Store{cfg: cfg, install: &http.Client{Timeout: cfg.Timeout, CheckRedirect: storeurl.InstallerRedirect}, registered: storeurl.Client(cfg.Timeout), users: map[string]*rate.Limiter{}}, nil
}

// Config returns the configuration the store was built with.
func (s *Store) Config() Config { return s.cfg }

type reader struct {
	kind   string
	client *http.Client
	url    string
	auth   string
	tenant string
	value  string
	// names are the cluster's own label names (nil = the install's): only those that differ from the install's and
	// keep the cluster, namespace and service labels apart.
	names *pkgcluster.ProfileNames
}

// scopeLabels are the label names a selector is made of.
type scopeLabels struct{ cluster, namespace, service string }

// labelsOf is the label names rd's reads use: the cluster's where it has them, else the install's.
func (s *Store) labelsOf(rd reader) scopeLabels {
	l := scopeLabels{s.cfg.ClusterLabel, s.cfg.NamespaceLabel, s.cfg.ServiceLabel}
	if n := rd.names; n != nil {
		for _, f := range []struct {
			dst *string
			v   string
		}{{&l.cluster, n.Cluster}, {&l.namespace, n.Namespace}, {&l.service, n.Service}} {
			if f.v != "" {
				*f.dst = f.v
			}
		}
	}
	return l
}

// named is rd with the cluster's label names, when it has some that differ from the install's and keep the labels of
// the scope and the pod label apart.
func (s *Store) named(ctx context.Context, id string, rd reader) (reader, error) {
	if s.Names == nil {
		return rd, nil
	}
	n := s.Names(ctx, id)
	if n == nil {
		return rd, nil
	}
	l := s.labelsOf(reader{names: n})
	if l == (scopeLabels{s.cfg.ClusterLabel, s.cfg.NamespaceLabel, s.cfg.ServiceLabel}) {
		return rd, nil
	}
	if l.cluster == l.namespace || l.cluster == l.service || l.namespace == l.service || l.cluster == podLabel || l.namespace == podLabel || l.service == podLabel {
		if _, seen := s.collided.LoadOrStore(id+"|"+l.cluster+"|"+l.namespace+"|"+l.service, true); !seen {
			slog.Warn("cluster profile label names not used", "cluster", id, "reason", "two of the cluster, namespace and service labels, or the pod label, would be one label with the installation's names")
		}
		return rd, nil
	}
	rd.names = n
	return rd, nil
}

// pickOwn chooses among cluster id's own stores for the read in ctx, as cluster.PickStore does for the other signals.
func (s *Store) pickOwn(ctx context.Context, id string) (NamedPlace, bool, error) {
	if s.OwnStores == nil {
		return NamedPlace{}, false, nil
	}
	own := s.OwnStores(ctx, id)
	if len(own) == 0 {
		return NamedPlace{}, false, nil
	}
	byName := make(map[string]NamedPlace, len(own))
	stores := make([]pkgcluster.Store, 0, len(own))
	hasDefault := false
	for _, n := range own {
		byName[n.Name] = n
		stores = append(stores, pkgcluster.Store{Signal: SignalProfiles, Name: n.Name, Kind: n.Place.Kind, IsDefault: n.Default})
		hasDefault = hasDefault || n.Default
	}
	source := sourceOf(ctx)
	if source == pkgcluster.InstallStoreName {
		return NamedPlace{}, false, nil
	}
	if source == "" && !hasDefault {
		if _, ok := s.cfg.Clusters[id]; ok {
			return NamedPlace{}, false, nil
		}
	}
	picked, found, err := pkgcluster.PickStore(stores, SignalProfiles, source, nil)
	if errors.Is(err, pkgcluster.ErrSourceMissing) {
		return NamedPlace{}, false, fmt.Errorf("profile store %q is not registered on this cluster: %w", source, ErrNotConfigured)
	}
	if err != nil || !found {
		return NamedPlace{}, false, err
	}
	return byName[picked.Name], true, nil
}

// A cluster whose settings could not be read (NamesUnreadable) is refused before any store is looked for, so the answer
// is the refusal whatever the cluster's stores are, as for the logs.
func (s *Store) at(ctx context.Context, id string) (reader, error) {
	if s.NamesUnreadable != nil && s.NamesUnreadable(ctx, id) {
		return reader{}, ErrNamesUnreadable
	}
	n, ok, err := s.pickOwn(ctx, id)
	if err != nil {
		return reader{}, err
	}
	if ok {
		if backends[n.Place.Kind] == nil || n.Place.ClusterValue == "" || n.Place.URL == "" {
			return reader{}, ErrNotConfigured
		}
		return s.named(ctx, id, reader{kind: n.Place.Kind, client: s.registered, url: strings.TrimRight(n.Place.URL, "/"), auth: n.Place.AuthHeader, tenant: n.Place.Tenant, value: n.Place.ClusterValue})
	}
	if sourceOf(ctx) != "" && sourceOf(ctx) != pkgcluster.InstallStoreName {
		return reader{}, ErrNotConfigured
	}
	value, ok := s.cfg.Clusters[id]
	if !ok {
		return reader{}, ErrNotConfigured
	}
	return s.named(ctx, id, reader{kind: KindPyroscope, client: s.install, url: s.cfg.URL, auth: s.cfg.AuthHeader, tenant: s.cfg.Tenant, value: value})
}

// readerFor is at for a read of profiles: a store that cannot keep a namespace limit refuses a limited scope.
func (s *Store) readerFor(ctx context.Context, sc Scope) (reader, error) {
	rd, err := s.at(ctx, sc.Cluster)
	if err != nil {
		return reader{}, err
	}
	if rd.kind == KindParca && (sc.Namespace != "" || len(sc.Namespaces) > 0) {
		return reader{}, ErrScopeUnsupported
	}
	return rd, nil
}

// Kind is the kind of the store a read of cluster id goes to.
func (s *Store) Kind(ctx context.Context, id string) (string, error) {
	rd, err := s.at(ctx, id)
	return rd.kind, err
}

// Configured reports whether cluster id has profile reads.
func (s *Store) Configured(ctx context.Context, id string) bool {
	if s == nil {
		return false
	}
	_, err := s.at(ctx, id)
	return err == nil || errors.Is(err, ErrNamesUnreadable)
}

// ClusterIDs lists the clusters with profile reads, sorted: the install's and those that registered a store.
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

// Stores lists the profile stores cluster id reads, the default first; nil when the cluster registered none.
func (s *Store) Stores(ctx context.Context, id string) []StoreInfo {
	if s == nil || s.OwnStores == nil {
		return nil
	}
	own := s.OwnStores(ctx, id)
	if len(own) == 0 {
		return nil
	}
	var out []StoreInfo
	hasDefault := false
	for _, n := range own {
		hasDefault = hasDefault || n.Default
		out = append(out, StoreInfo{Name: n.Name, DisplayName: n.DisplayName, Kind: n.Place.Kind, Default: n.Default})
	}
	if _, ok := s.cfg.Clusters[id]; ok {
		out = append(out, StoreInfo{Name: "install", Kind: KindPyroscope, Default: !hasDefault, Install: true})
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Default != out[j].Default {
			return out[i].Default
		}
		return out[i].Name < out[j].Name
	})
	return out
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

var (
	typeIDPattern = regexp.MustCompile(`^[A-Za-z0-9_.:\-]{1,200}$`)
	// a label value of a read: printable text without a quote or backslash, so it cannot leave its matcher
	valuePattern = regexp.MustCompile(`^[^"\\\x00-\x1f]{1,253}$`)
)

// Filter is what a read asks of a cluster's profiles besides the scope: the profile type, the service, the pod and
// other equality matches.
type Filter struct {
	Type    string
	Service string
	Pod     string
	// Labels are name=value pairs of labels other than the scope's.
	Labels map[string]string
}

// podLabel is the label the pod of a profile is matched on.
const podLabel = "pod"

// matchersOf is the label conditions of a read of rd: the scope first, then the caller's matches, in a fixed order, with
// its cluster value and its cluster's label names where it has them.
func (s *Store) matchersOf(rd reader, sc Scope, f Filter) ([]string, error) {
	// readerFor refuses this first; no condition is made for it either way
	if rd.kind == KindParca {
		if sc.Namespace != "" || len(sc.Namespaces) > 0 {
			return nil, ErrScopeUnsupported
		}
		if _, ok := f.Labels["__name__"]; ok {
			return nil, fmt.Errorf("%w: label %q cannot be matched", ErrInvalidRequest, "__name__")
		}
	}
	l, value := s.labelsOf(rd), rd.value
	ms := []string{fmt.Sprintf(`%s="%s"`, l.cluster, value)}
	switch {
	case sc.Namespace != "":
		ms = append(ms, fmt.Sprintf(`%s="%s"`, l.namespace, escape(sc.Namespace)))
	case len(sc.Namespaces) > 0:
		names := append([]string(nil), sc.Namespaces...)
		sort.Strings(names)
		for i, n := range names {
			names[i] = regexp.QuoteMeta(escape(n))
		}
		ms = append(ms, fmt.Sprintf(`%s=~"%s"`, l.namespace, strings.ReplaceAll(strings.Join(names, "|"), `\`, `\\`)))
	}
	add := func(label, v string) error {
		if v == "" {
			return nil
		}
		if !valuePattern.MatchString(v) {
			return fmt.Errorf("%w: the value of %s", ErrInvalidRequest, label)
		}
		ms = append(ms, fmt.Sprintf(`%s="%s"`, label, v))
		return nil
	}
	if err := add(l.service, f.Service); err != nil {
		return nil, err
	}
	if err := add(podLabel, f.Pod); err != nil {
		return nil, err
	}
	keys := make([]string, 0, len(f.Labels))
	for k := range f.Labels {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if !labelName.MatchString(k) || k == l.cluster || k == l.namespace || k == l.service || k == podLabel {
			return nil, fmt.Errorf("%w: label %q cannot be matched", ErrInvalidRequest, k)
		}
		if err := add(k, f.Labels[k]); err != nil {
			return nil, err
		}
	}
	return ms, nil
}

// escape keeps a value (a namespace name from a grant) inside its quotes.
func escape(v string) string {
	return strings.NewReplacer(`\`, ``, `"`, ``).Replace(v)
}

// CheckType refuses what is not a profile type ID.
func CheckType(id string) error {
	if !typeIDPattern.MatchString(id) {
		return fmt.Errorf("%w: type is a profile type ID such as process_cpu:cpu:nanoseconds:cpu:nanoseconds", ErrInvalidRequest)
	}
	return nil
}
