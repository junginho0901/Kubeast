// Package cluster defines the cluster identity and registry abstraction used
// across all backend services. The registry is the single source of truth for
// "what clusters does this deployment know about?".
package cluster

import (
	"context"
	"errors"
)

// ID is a cluster's unique identifier (a URL-safe slug). Single-cluster
// deployments use Default.
type ID string

// Default is the cluster ID used when a request does not specify one. Handlers
// and the frontend fall back to it so existing single-cluster behaviour is
// unchanged.
const Default ID = "default"

// Mode describes how a cluster is connected.
type Mode string

const (
	ModeInCluster Mode = "in_cluster" // use the in-cluster ServiceAccount
	ModeExternal  Mode = "external"   // use a kubeconfig
)

// Info describes one managed cluster. Exactly one connection field is
// meaningful at runtime, selected by Mode.
type Info struct {
	ID          ID
	DisplayName string
	Mode        Mode
	// ConfigVersion is the clusters row's config_version read with the rest of
	// this Info (PostgresRegistry.Get, List): it changes with every change of what a
	// connection is built from. 0 from a registry that keeps none.
	ConfigVersion int64

	// Connection — exactly one is used, per Mode.
	InCluster      bool   // rest.InClusterConfig()
	KubeconfigPath string // path to a kubeconfig file (docker / single)
	KubeconfigBlob string // inline kubeconfig contents (loaded from a Secret)

	// IsSelfCluster is true when this Info points at the cluster kubeast itself
	// runs in. It is only set when an admin explicitly registers the self
	// cluster — single-cluster deployments leave it false.
	IsSelfCluster bool

	// Prometheus source when an external (central) store is registered for
	// this cluster: its base URL, the Authorization header to send (resolved
	// from the cluster-prometheus-<id> Secret) and the value of the cluster
	// label its series carry. All empty = find Prometheus inside the cluster.
	PrometheusURL          string
	PrometheusAuthHeader   string
	PrometheusClusterLabel string
	// PrometheusTenant is sent as X-Scope-OrgID with PrometheusURL (Grafana Mimir's tenant); "" sends none.
	PrometheusTenant string
	// PrometheusService names the cluster's Prometheus Service
	// ("namespace/service:port[/path]", ParsePrometheusService) to reach through the
	// API server proxy instead of discovering one. Ignored with a URL.
	PrometheusService string

	// Log store of this cluster's own when one is registered (the deployment
	// has one in features.logSearch): its base URL, the Authorization header
	// to send (resolved from the cluster-logsearch-<id> Secret), its tenant
	// (X-Scope-OrgID) and the value of the cluster label its streams carry
	// ("" = the store holds this cluster only). An empty URL = the
	// deployment-wide store.
	LogSearchURL          string
	LogSearchAuthHeader   string
	LogSearchTenant       string
	LogSearchClusterLabel string
	// LogSearchService names a Loki Service in the cluster
	// ("namespace/[https:]service:port[/path]", ParseLogSearchService), read
	// through the cluster's API server as the person searching. Ignored with
	// a URL; the tenant and the cluster label value apply to it too.
	LogSearchService string

	// Trace store of this cluster's own when one is registered. TraceStoreURL
	// and TraceStoreService keep the kind prefix ("tempo+", "jaeger+",
	// "victoriatraces+", SplitTraceStoreKind); all five empty = the install-wide
	// store (features.traceStore). TraceStoreAuthHeader comes from the
	// cluster-tracestore-<id> Secret, TraceStoreClusterValue is the value of the
	// cluster attribute its spans carry.
	TraceStoreURL          string
	TraceStoreService      string
	TraceStoreAuthHeader   string
	TraceStoreTenant       string
	TraceStoreClusterValue string

	// LabelNames is the clusters row's label_names as stored (nil = the install's names): the label and attribute
	// names this cluster's reads use. ParseLabelNames checks it before anything reads a name from it.
	LabelNames string
	// SecretUnreadable: a Secret a header is read from could not be read, so that header is empty here; a caller that
	// keeps this Info reads it again later.
	SecretUnreadable bool
}

// Registry is the source of truth for the set of managed clusters.
type Registry interface {
	List(ctx context.Context) ([]Info, error)
	Get(ctx context.Context, id ID) (*Info, error)
	Default(ctx context.Context) (ID, error)
}

// ErrNotFound is returned by Registry.Get for an unknown cluster ID.
var ErrNotFound = errors.New("cluster: not found")

// ErrAlreadyExists is returned when registering a cluster whose ID (the
// slugified display name) is already taken.
var ErrAlreadyExists = errors.New("cluster: already exists")
