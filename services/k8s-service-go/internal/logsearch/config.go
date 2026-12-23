// Package logsearch searches a log store (Loki) for one cluster's container
// logs: by namespace, pod or workload, container, text and time range. The
// caller is authorized before a search; this package builds the store query
// from structured filters only (no query language from the user), so the
// cluster and namespace matchers it adds cannot be dropped.
package logsearch

import (
	"fmt"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// Labels are the store's label names for the cluster, namespace, pod and
// container of a stream. The defaults are the ones Loki gives logs sent over
// OTLP (k8s.namespace.name → k8s_namespace_name, …).
type Labels struct {
	Cluster   string
	Namespace string
	Pod       string
	Container string
	// Service is the OpenTelemetry service name (OTLP service.name → service_name);
	// read when present, never queried on.
	Service string
	// PodInMetadata: the pod is structured metadata, not a stream label (Grafana's
	// k8s-monitoring chart writes it so by default), so a search matches it with a
	// label filter after the stream selector.
	PodInMetadata bool
}

// Store is one log store: the deployment-wide one (Config URL, AuthHeader and
// Tenant) or the one a cluster names for itself in its registration.
type Store struct {
	URL        string
	AuthHeader string
	Tenant     string
	// Registered: the URL came from a cluster's registration, not the chart, so
	// storeurl's address rule applies.
	Registered bool
	// ClusterLabel is the value of Labels.Cluster the cluster's streams carry
	// in this store; "" = the store holds this cluster only, so no matcher.
	ClusterLabel string
	// Kind is the store's kind ("loki" or "victorialogs"), from the prefix of a
	// registered address or Service; "" = the deployment's Backend.
	Kind string
	// Service, when set, is a Loki Service in the cluster, read through its
	// API server's services/proxy as the person asking; URL, AuthHeader and
	// Registered are then not used.
	Service *ServiceRef

	// labels are the label names this cluster's reads of the store use when they are not the install's (Searcher.resolve
	// sets them from the cluster's names, for the kind of this store); nil = the install's.
	labels *Labels

	// through is how the Searcher that resolved a Service store reads it.
	through *serviceReads
	// urlPlaces, with Config.URLConcurrency, are the turns of the reads of
	// this URL from this process, each waiting up to urlQueue.
	urlPlaces *limits.Slots
	urlQueue  time.Duration
}

// Config is the deployment-wide log search configuration (chart
// features.logSearch).
type Config struct {
	Enabled    bool
	Backend    string
	URL        string
	AuthHeader string
	Tenant     string
	Labels     Labels
	// Clusters maps a Kubeast cluster ID to the value of Labels.Cluster its
	// streams carry. A cluster that is not listed has no log search. With an
	// empty Labels.Cluster the store holds one cluster: the single entry names
	// it and its value is unused.
	Clusters map[string]string
	// LogQLEnabled lets anyone who may search logs run LogQL they write on the
	// screen, with the cluster and namespace matchers added to every selector
	// (chart features.logSearch.logql).
	LogQLEnabled bool
	// TraceID finds a line's trace ID in its labels or text (features.tracing);
	// nil leaves lines without one.
	TraceID func(labels map[string]string, line string) string
	// TraceLabels are the label names TraceID reads (features.tracing labels): a read of categorized labels puts together
	// only these from the stream, the metadata and the parsed fields. Empty: all the labels are put together.
	TraceLabels  []string
	DefaultRange time.Duration
	MaxRange     time.Duration
	// MaxRangeSelector is the longest range selector ("[30d]") a LogQL metric query may hold, 0 for no limit.
	MaxRangeSelector time.Duration
	MaxLines         int
	Timeout          time.Duration
	PerUserPerMinute int
	// QueryMaxBytes, when above 0, asks the store's index how much a LogQL
	// query run for the AI (/logsearch/logql) would read and refuses it past
	// this many bytes (chart features.logSearch.queryMaxBytes; 0 = not asked).
	QueryMaxBytes int64
	// ProxyConcurrency is how many reads of one cluster's store Service go
	// through its API server at once from this process (0 = 8), and
	// ProxyQueue how long a read waits for one of those places before it is
	// answered busy (0 = 10 s). Timeout counts from the place taken.
	ProxyConcurrency int
	ProxyQueue       time.Duration
	// Service is a Loki Service in each cluster that names no store of its
	// own and is not in Clusters, "namespace/[https:]service:port[/path]"
	// (LOG_SEARCH_SERVICE): read through that cluster's API server, holding
	// that cluster's logs only (no cluster matcher), with Tenant.
	Service string
	// URLConcurrency is how many reads of one store URL (the chart's or a
	// cluster's) go at once from this process, each waiting up to
	// ProxyQueue for a turn before it is answered busy
	// (LOG_SEARCH_URL_CONCURRENCY); 0 = no limit, as before.
	URLConcurrency int
}

// Places and wait of the reads through a cluster's API server when the
// configuration leaves them 0.
const (
	DefaultProxyConcurrency = 8
	DefaultProxyQueue       = 10 * time.Second
)

// LoadConfig reads the LOG_SEARCH_* environment.
func LoadConfig() Config {
	return Config{
		Enabled:    pkgconfig.GetEnvBool("LOG_SEARCH_ENABLED", false),
		Backend:    pkgconfig.GetEnv("LOG_SEARCH_BACKEND", "loki"),
		URL:        strings.TrimRight(strings.TrimSpace(os.Getenv("LOG_SEARCH_URL")), "/"),
		AuthHeader: os.Getenv("LOG_SEARCH_AUTH_HEADER"),
		Tenant:     strings.TrimSpace(os.Getenv("LOG_SEARCH_TENANT")),
		Labels: Labels{
			Cluster:   envOr("LOG_SEARCH_LABEL_CLUSTER", "k8s_cluster_name"),
			Namespace: envOr("LOG_SEARCH_LABEL_NAMESPACE", "k8s_namespace_name"),
			Pod:       envOr("LOG_SEARCH_LABEL_POD", "k8s_pod_name"),
			Container: envOr("LOG_SEARCH_LABEL_CONTAINER", "k8s_container_name"),
			Service:   envOr("LOG_SEARCH_LABEL_SERVICE", "service_name"),
			// chart features.logSearch.labels.podInMetadata, off by default
			PodInMetadata: pkgconfig.EnvSwitch("LOG_SEARCH_LABEL_POD_IN_METADATA"),
		},
		Clusters:         parseClusters(os.Getenv("LOG_SEARCH_CLUSTERS")),
		LogQLEnabled:     pkgconfig.GetEnvBool("LOG_SEARCH_LOGQL", false),
		DefaultRange:     envDuration("LOG_SEARCH_DEFAULT_RANGE", time.Hour),
		MaxRange:         envDuration("LOG_SEARCH_MAX_RANGE", 24*time.Hour),
		MaxRangeSelector: envDuration("LOG_SEARCH_MAX_RANGE_SELECTOR", 0),
		MaxLines:         pkgconfig.GetEnvInt("LOG_SEARCH_MAX_LINES", 1000),
		Timeout:          envDuration("LOG_SEARCH_TIMEOUT", 15*time.Second),
		PerUserPerMinute: pkgconfig.GetEnvInt("LOG_SEARCH_PER_USER_PER_MINUTE", 20),
		QueryMaxBytes:    envInt64("LOG_SEARCH_QUERY_MAX_BYTES"),
		ProxyConcurrency: pkgconfig.GetEnvInt("LOG_SEARCH_PROXY_CONCURRENCY", DefaultProxyConcurrency),
		ProxyQueue:       time.Duration(pkgconfig.GetEnvInt("LOG_SEARCH_PROXY_QUEUE_SECONDS", int(DefaultProxyQueue/time.Second))) * time.Second,
		Service:          strings.TrimSpace(os.Getenv("LOG_SEARCH_SERVICE")),
		URLConcurrency:   pkgconfig.GetEnvInt("LOG_SEARCH_URL_CONCURRENCY", 0),
	}
}

// envInt64 reads a whole number of bytes (unset or empty = 0, unreadable = -1, rejected by Validate).
func envInt64(key string) int64 {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return 0
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil {
		return -1
	}
	return n
}

// envOr is like GetEnv but keeps an explicitly empty value (LOG_SEARCH_LABEL_CLUSTER="" = one cluster per store).
func envOr(key, def string) string {
	if v, ok := os.LookupEnv(key); ok {
		return strings.TrimSpace(v)
	}
	return def
}

func envDuration(key string, def time.Duration) time.Duration {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return def
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		return -1 // rejected by Validate
	}
	return d
}

// parseClusters reads "id=value,id2=value2"; "id" or "id=" alone maps to "".
func parseClusters(raw string) map[string]string {
	out := map[string]string{}
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		id, value, _ := strings.Cut(part, "=")
		out[strings.TrimSpace(id)] = strings.TrimSpace(value)
	}
	return out
}

var labelName = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]*$`)

// fieldName is a VictoriaLogs field name the console takes: dots allowed (k8s.namespace.name).
var fieldName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.]*$`)

var tenantForm = regexp.MustCompile(`^[0-9]{1,10}(:[0-9]{1,10})?$`)

// VictoriaLogs is whether the store is VictoriaLogs (LOG_SEARCH_BACKEND), else Loki.
func (c Config) VictoriaLogs() bool { return c.Backend == "victorialogs" }

// asKind is c as it reads a store of kind k: c itself when its Backend is k, else a copy with that kind's default
// label names and no tenant, pod-in-metadata or byte estimate of the other kind.
func (c Config) asKind(k string) Config {
	if c.Backend == k {
		return c
	}
	c.Backend, c.Tenant, c.QueryMaxBytes = k, "", 0
	if k == cluster.LogStoreKindVictoriaLogs {
		c.Labels = Labels{Cluster: "k8s.cluster.name", Namespace: "k8s.namespace.name", Pod: "k8s.pod.name", Container: "k8s.container.name", Service: "service.name"}
	} else {
		c.Labels = Labels{Cluster: "k8s_cluster_name", Namespace: "k8s_namespace_name", Pod: "k8s_pod_name", Container: "k8s_container_name", Service: "service_name"}
	}
	return c
}

// withNames is c, a configuration of the kind c.Backend, with the label names of a cluster's names laid over its own:
// those of n that are not empty. Names of another kind of store leave c as it is, and so do names that would make two
// of the cluster, namespace, pod and container labels one.
func (c Config) withNames(n *cluster.LogNames) Config {
	l, ok := c.overlay(n)
	if !ok {
		return c
	}
	c.Labels = l
	return c
}

// overlay is c's labels with n's laid over them; ok is false for names of another kind of store and for names that would
// make two of the cluster, namespace, pod and container labels one (then the labels are c's).
func (c Config) overlay(n *cluster.LogNames) (Labels, bool) {
	if n == nil || n.Kind != c.Backend {
		return c.Labels, false
	}
	four, ok := n.LaidOver(cluster.LogLabelNames{Cluster: c.Labels.Cluster, Namespace: c.Labels.Namespace, Pod: c.Labels.Pod, Container: c.Labels.Container})
	if !ok {
		return c.Labels, false
	}
	l := c.Labels
	l.Cluster, l.Namespace, l.Pod, l.Container = four.Cluster, four.Namespace, four.Pod, four.Container
	if n.Service != "" {
		l.Service = n.Service
	}
	if n.PodInMetadata != nil {
		l.PodInMetadata = *n.PodInMetadata
	}
	return l, true
}

// NamesCollide says what is wrong with names of the kind of c that are laid over c's labels and not taken: "" when they
// are taken or are not of this kind.
func (c Config) namesCollide(n *cluster.LogNames) string {
	if n == nil || n.Kind != c.Backend {
		return ""
	}
	if _, ok := c.overlay(n); ok {
		return ""
	}
	return "two of the cluster, namespace, pod and container labels would be one label with the installation's names"
}

// CheckLabelName refuses a label (field) name the store would not take ("" = none asked).
func (c Config) CheckLabelName(name string) error {
	if !c.VictoriaLogs() {
		return CheckLabelName(name)
	}
	if name != "" && !fieldName.MatchString(name) {
		return fmt.Errorf("%w: field name %q", ErrInvalidLogQL, name)
	}
	return nil
}

// ParseTenant reads a VictoriaLogs tenant, AccountID or AccountID:ProjectID (numbers up to 4294967295): "" is none (no
// header is sent), a lone AccountID has ProjectID 0.
func ParseTenant(t string) (account, project string, err error) {
	if t == "" {
		return "", "", nil
	}
	if !tenantForm.MatchString(t) {
		return "", "", fmt.Errorf("tenant %q is not AccountID or AccountID:ProjectID", t)
	}
	a, p, _ := strings.Cut(t, ":")
	if p == "" {
		p = "0"
	}
	for _, n := range []*string{&a, &p} {
		v, err := strconv.ParseUint(*n, 10, 32)
		if err != nil {
			return "", "", fmt.Errorf("tenant %q: %s is past 4294967295", t, *n)
		}
		*n = strconv.FormatUint(v, 10)
	}
	return a, p, nil
}

// global is the deployment-wide store.
func (c Config) global() Store { return Store{URL: c.URL, AuthHeader: c.AuthHeader, Tenant: c.Tenant} }

// Validate rejects a configuration that could not search, or could search
// beyond one cluster's streams. Only called when Enabled. No URL and no
// clusters is fine: every cluster then names its own store.
func (c Config) Validate() error {
	if c.Backend != "loki" && c.Backend != "victorialogs" {
		return fmt.Errorf("LOG_SEARCH_BACKEND %q: only \"loki\" or \"victorialogs\" is supported", c.Backend)
	}
	if c.URL == "" && len(c.Clusters) > 0 {
		return fmt.Errorf("LOG_SEARCH_CLUSTERS lists clusters but LOG_SEARCH_URL is empty")
	}
	if c.URL != "" && !strings.HasPrefix(c.URL, "http://") && !strings.HasPrefix(c.URL, "https://") {
		return fmt.Errorf("LOG_SEARCH_URL must be an http(s) URL")
	}
	if c.VictoriaLogs() {
		for _, f := range []struct {
			key, name string
			optional  bool
		}{{"namespace", c.Labels.Namespace, false}, {"pod", c.Labels.Pod, false}, {"container", c.Labels.Container, false}, {"cluster", c.Labels.Cluster, true}, {"service", c.Labels.Service, true}} {
			if !(f.optional && f.name == "") && !fieldName.MatchString(f.name) {
				return fmt.Errorf("features.logSearch.labels.%s %q: VictoriaLogs field names are letters, digits, _ and . (starting with a letter or _)", f.key, f.name)
			}
		}
		if c.QueryMaxBytes > 0 {
			return fmt.Errorf("features.logSearch.queryMaxBytes reads Loki's index stats, which VictoriaLogs does not have: set it to 0")
		}
		if _, _, err := ParseTenant(c.Tenant); err != nil {
			return fmt.Errorf("features.logSearch.tenant %q: VictoriaLogs takes AccountID or AccountID:ProjectID (numbers up to 4294967295)", c.Tenant)
		}
	} else {
		for name, v := range map[string]string{"namespace": c.Labels.Namespace, "pod": c.Labels.Pod, "container": c.Labels.Container} {
			if !labelName.MatchString(v) {
				return fmt.Errorf("log search label for %s %q is not a label name", name, v)
			}
		}
		if c.Labels.Cluster != "" && !labelName.MatchString(c.Labels.Cluster) {
			return fmt.Errorf("log search cluster label %q is not a label name", c.Labels.Cluster)
		}
		if c.Labels.Service != "" && !labelName.MatchString(c.Labels.Service) {
			return fmt.Errorf("log search service label %q is not a label name", c.Labels.Service)
		}
	}
	if c.URL != "" && len(c.Clusters) == 0 {
		return fmt.Errorf("LOG_SEARCH_CLUSTERS lists no cluster (Kubeast cluster ID → cluster label value)")
	}
	for id, v := range c.Clusters {
		if id == "" {
			return fmt.Errorf("LOG_SEARCH_CLUSTERS has an entry without a cluster ID")
		}
		if c.Labels.Cluster != "" && v == "" {
			return fmt.Errorf("LOG_SEARCH_CLUSTERS: cluster %q has no value for label %s", id, c.Labels.Cluster)
		}
	}
	if c.Labels.Cluster == "" && len(c.Clusters) > 1 {
		return fmt.Errorf("without a cluster label the store holds one cluster, but LOG_SEARCH_CLUSTERS lists %d", len(c.Clusters))
	}
	if c.DefaultRange <= 0 || c.MaxRange <= 0 || c.Timeout <= 0 {
		return fmt.Errorf("LOG_SEARCH_DEFAULT_RANGE, LOG_SEARCH_MAX_RANGE and LOG_SEARCH_TIMEOUT must be positive durations")
	}
	if c.MaxRangeSelector < 0 {
		return fmt.Errorf("LOG_SEARCH_MAX_RANGE_SELECTOR must be a duration of 0 or more")
	}
	if c.DefaultRange > c.MaxRange {
		return fmt.Errorf("LOG_SEARCH_DEFAULT_RANGE %s is longer than LOG_SEARCH_MAX_RANGE %s", c.DefaultRange, c.MaxRange)
	}
	if c.MaxLines < 1 || c.MaxLines > 5000 {
		return fmt.Errorf("LOG_SEARCH_MAX_LINES must be 1..5000")
	}
	if c.PerUserPerMinute < 1 {
		return fmt.Errorf("LOG_SEARCH_PER_USER_PER_MINUTE must be at least 1")
	}
	if c.QueryMaxBytes < 0 {
		return fmt.Errorf("LOG_SEARCH_QUERY_MAX_BYTES must be a whole number of bytes, 0 for none")
	}
	if c.ProxyConcurrency < 0 || c.ProxyQueue < 0 {
		return fmt.Errorf("LOG_SEARCH_PROXY_CONCURRENCY and LOG_SEARCH_PROXY_QUEUE_SECONDS must be positive (0 = the default)")
	}
	if c.URLConcurrency < 0 {
		return fmt.Errorf("LOG_SEARCH_URL_CONCURRENCY must be 0 (no limit) or more")
	}
	if c.Service != "" {
		if _, err := ParseService(c.Service); err != nil {
			return fmt.Errorf("LOG_SEARCH_SERVICE: %w", err)
		}
	}
	return nil
}

// proxyPlaces and proxyQueue are ProxyConcurrency and ProxyQueue, their defaults for 0.
func (c Config) proxyPlaces() int {
	if c.ProxyConcurrency > 0 {
		return c.ProxyConcurrency
	}
	return DefaultProxyConcurrency
}

func (c Config) proxyQueue() time.Duration {
	if c.ProxyQueue > 0 {
		return c.ProxyQueue
	}
	return DefaultProxyQueue
}

// ClusterIDs lists the configured clusters, sorted.
func (c Config) ClusterIDs() []string {
	ids := make([]string, 0, len(c.Clusters))
	for id := range c.Clusters {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}
