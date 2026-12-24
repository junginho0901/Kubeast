package k8s

import (
	"context"
	"sync"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// storeShareTTL is how long what the clusters read of the stores by address is kept: a read asks the registry for it at
// most this often, and a change of a cluster drops it at once.
const storeShareTTL = 10 * time.Second

// storeShares is the snapshot of where each cluster reads a metrics store and a log store by address.
type storeShares struct {
	mu      sync.Mutex
	at      time.Time
	metrics []cluster.StoreUse
	logs    []cluster.StoreUse
}

func (c *storeShares) clear() {
	c.mu.Lock()
	c.at = time.Time{}
	c.mu.Unlock()
}

// serviceValueError is the refusal of a metrics Service whose registration names a cluster value or a tenant: it is
// the shared store's refusal (errors.Is cluster.ErrSharedStoreNoValue, a 409) in its own words.
type serviceValueError struct{}

func (serviceValueError) Error() string {
	return "this metrics store is a Service with a cluster value or a tenant, which queries through the cluster's API server do not apply, so an answer could hold other clusters' series: name the store by its URL, or, if it holds this cluster's series only, clear the cluster value and the tenant"
}

func (serviceValueError) Is(target error) bool { return target == cluster.ErrSharedStoreNoValue }

// ErrPrometheusServiceValue is serviceValueError.
var ErrPrometheusServiceValue error = serviceValueError{}

// storeUsesLister is what a registry that keeps a cluster's stores gives for one cluster, without their secrets
// (PostgresRegistry.ListStores).
type storeUsesLister interface {
	ListStores(ctx context.Context, id cluster.ID) ([]cluster.Store, error)
}

// storeUses is where every registered cluster reads the stores of the signal by address. A registry that cannot list
// clusters, or none, says there is no one else.
func (s *Service) storeUses(ctx context.Context, signal cluster.Signal) ([]cluster.StoreUse, error) {
	if s.registry == nil {
		return nil, nil
	}
	s.shares.mu.Lock()
	defer s.shares.mu.Unlock()
	if s.shares.at.IsZero() || time.Since(s.shares.at) > storeShareTTL {
		infos, err := s.registry.List(ctx)
		if err != nil {
			return nil, err
		}
		stores := map[cluster.ID][]cluster.Store{}
		if l, ok := s.registry.(storeUsesLister); ok {
			for _, info := range infos {
				rows, err := l.ListStores(ctx, info.ID)
				if err != nil {
					return nil, err
				}
				stores[info.ID] = rows
			}
		}
		install := cluster.InstallStoresFromEnv()
		s.shares.metrics = cluster.StoreUses(cluster.SignalMetrics, infos, stores, install.MetricsURL, install.MetricsTenant)
		s.shares.logs = cluster.AddInstallLogUses(cluster.StoreUses(cluster.SignalLogs, infos, stores, "", ""), install, infos)
		s.shares.at = time.Now()
	}
	if signal == cluster.SignalLogs {
		return s.shares.logs, nil
	}
	return s.shares.metrics, nil
}

// sharedStoreRefusal is cluster.ErrSharedStoreNoValue when cluster id reads the store at rawURL and tenant without a
// cluster value while another registered cluster reads it too, else nil. A read that names its cluster's series is
// narrowed to them and never refused here.
func (s *Service) sharedStoreRefusal(ctx context.Context, id cluster.ID, signal cluster.Signal, kind, rawURL, tenant string, named bool) error {
	if named {
		return nil
	}
	use := cluster.UseOf(id, signal, kind, rawURL, tenant, false)
	if use.Key == "" {
		return nil
	}
	uses, err := s.storeUses(ctx, signal)
	if err != nil {
		return err
	}
	if cluster.UnnamedShared(uses, use) {
		return cluster.ErrSharedStoreNoValue
	}
	return nil
}

// LogStoreSharedRefusal is the refusal of a read of cluster id's log store at rawURL: nil unless the store is read by
// another cluster too and this one has no cluster value in it.
func (s *Service) LogStoreSharedRefusal(ctx context.Context, id, kind, rawURL, tenant string, named bool) error {
	return s.sharedStoreRefusal(ctx, cluster.ID(id), cluster.SignalLogs, kind, rawURL, tenant, named)
}

// AttachSharedRefusal makes the searcher ask LogStoreSharedRefusal before it reads a store at an address that names no
// cluster in it.
func (s *Service) AttachSharedRefusal(searcher *logsearch.Searcher) {
	searcher.SharedRefusal = func(ctx context.Context, id string, st logsearch.Store) error {
		// the searcher asks only for a read that names no cluster in the store
		return s.LogStoreSharedRefusal(ctx, id, st.Kind, st.URL, st.Tenant, false)
	}
}

// PrometheusSharedProblem is what keeps the cluster's metrics from being read, "" for nothing: the store is shared with
// other clusters and this one has no cluster value in it.
func (s *Service) PrometheusSharedProblem(ctx context.Context) string {
	src := s.getPromSource(ctx)
	if src != nil && src.refused != nil {
		return src.refused.Error()
	}
	return ""
}
