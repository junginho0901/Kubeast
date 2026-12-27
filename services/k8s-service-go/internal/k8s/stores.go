package k8s

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// storeLister is what a registry that keeps a cluster's stores gives (PostgresRegistry.GetStores).
type storeLister interface {
	GetStores(ctx context.Context, id cluster.ID) ([]cluster.Store, error)
}

// logStoresOf turns a cluster's log stores into the stores logsearch reads. A store whose address cannot be read is
// logged and left out.
func logStoresOf(id cluster.ID, stores []cluster.Store) []logsearch.NamedStore {
	var out []logsearch.NamedStore
	for _, s := range stores {
		if s.Signal != cluster.SignalLogs {
			continue
		}
		st := logsearch.Store{Kind: s.Kind, Tenant: strings.TrimSpace(s.Tenant), ClusterLabel: strings.TrimSpace(s.ClusterValue)}
		switch {
		case s.URL != "":
			st.URL, st.AuthHeader, st.Registered = strings.TrimRight(s.URL, "/"), s.AuthHeader, true
		case s.Service != "":
			svc, err := logsearch.ParseService(s.Service)
			if err != nil {
				slog.Warn("cluster log store ignored", "cluster", id, "store", s.Name, "err", err)
				continue
			}
			st.Service = &svc
		default:
			continue
		}
		out = append(out, logsearch.NamedStore{Name: s.Name, DisplayName: s.DisplayName, Default: s.IsDefault, Store: st})
	}
	return out
}

// traceStoresOf is logStoresOf for trace stores: one with no kind or no cluster value is left out as a trace store of
// the old columns is.
func traceStoresOf(id cluster.ID, stores []cluster.Store) []traces.NamedPlace {
	var out []traces.NamedPlace
	for _, s := range stores {
		if s.Signal != cluster.SignalTraces {
			continue
		}
		if s.Kind == "" || strings.TrimSpace(s.ClusterValue) == "" {
			slog.Warn("cluster trace store ignored", "cluster", id, "store", s.Name, "reason", "no kind or cluster value")
			continue
		}
		p := traces.Place{Kind: s.Kind, Tenant: strings.TrimSpace(s.Tenant), ClusterValue: strings.TrimSpace(s.ClusterValue)}
		switch {
		case s.URL != "":
			p.URL, p.AuthHeader, p.Registered = strings.TrimRight(s.URL, "/"), s.AuthHeader, true
		case s.Service != "":
			svc, err := logsearch.ParseService(s.Service)
			if err != nil {
				slog.Warn("cluster trace store ignored", "cluster", id, "store", s.Name, "err", err)
				continue
			}
			p.Service = &svc
		default:
			continue
		}
		out = append(out, traces.NamedPlace{Name: s.Name, DisplayName: s.DisplayName, Default: s.IsDefault, Place: p})
	}
	return out
}

// storeClusterLister is what a registry that keeps stores says of which clusters have any.
type storeClusterLister interface {
	ClustersWithStores(ctx context.Context, signal cluster.Signal) ([]cluster.ID, error)
}

// clustersWithStores is the clusters that have a store of the signal, whether or not it is a default: the old columns
// of a cluster with no default are empty. Empty from a registry that keeps none.
func (s *Service) clustersWithStores(ctx context.Context, signal cluster.Signal) map[cluster.ID]bool {
	l, ok := s.registry.(storeClusterLister)
	if !ok {
		return nil
	}
	ids, err := l.ClustersWithStores(ctx, signal)
	if err != nil {
		slog.Warn("clusters with stores unreadable, the old columns apply", "signal", signal, "err", err)
		MarkListFailed(ctx)
		return nil
	}
	out := make(map[cluster.ID]bool, len(ids))
	for _, id := range ids {
		out[id] = true
	}
	return out
}

// storesReadLimit is how long one read of a cluster's stores may take; storesRetryAfter how long a bundle built
// without all of them (the read failed, or a header's Secret could not be read) stands before they are read again.
const storesReadLimit = 10 * time.Second

var storesRetryAfter = 10 * time.Second

// storesRetryWait is how long the request that reads the stores again waits for that read; past it the request goes
// on with the bundle it has, and the read drops the bundle when it ends.
const storesRetryWait = time.Second

// retryStores reads again what bundle b of cluster id was built without, once every storesRetryAfter for all callers,
// and drops b when it now reads whole, so the next For builds it from what is there.
func (s *Service) retryStores(ctx context.Context, b *clientBundle, id cluster.ID) (dropped bool) {
	at := b.storesRetryAt.Load()
	now := time.Now()
	if at == 0 || now.UnixNano() < at || !b.storesRetryAt.CompareAndSwap(at, now.Add(storesRetryAfter).UnixNano()) {
		return false
	}
	done := make(chan bool, 1)
	go func() { done <- s.readStoresAgain(ctx, b, id) }()
	select {
	case dropped = <-done:
		return dropped
	case <-time.After(storesRetryWait):
		return false
	}
}

func (s *Service) readStoresAgain(ctx context.Context, b *clientBundle, id cluster.ID) bool {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), storesReadLimit)
	defer cancel()
	info, err := s.registry.Get(ctx, id)
	if err != nil || info.SecretUnreadable {
		return false
	}
	if l, ok := s.registry.(storeLister); ok {
		stores, err := l.GetStores(ctx, id)
		if err != nil || slices.ContainsFunc(stores, func(st cluster.Store) bool { return st.AuthUnreadable }) {
			return false
		}
	}
	s.pool().Remove(id)
	s.defaultBundle.CompareAndSwap(b, nil) // the evict callback closed it
	return true
}

// loadStores reads cluster id's stores into its bundle when the registry keeps them. The read is not the asking
// request's alone (every request of the cluster gets this bundle), so that request leaving does not fail it.
func (s *Service) loadStores(ctx context.Context, b *clientBundle, id cluster.ID) {
	l, ok := s.registry.(storeLister)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), storesReadLimit)
	defer cancel()
	stores, err := l.GetStores(ctx, id)
	if err != nil || slices.ContainsFunc(stores, func(st cluster.Store) bool { return st.AuthUnreadable }) {
		b.storesRetryAt.Store(time.Now().Add(storesRetryAfter).UnixNano())
	}
	if err != nil {
		slog.Warn("cluster stores unreadable, the old columns apply until they are read", "cluster", id, "err", err)
		b.storesUnlisted = true
		return
	}
	b.logStores, b.traceStores = logStoresOf(id, stores), traceStoresOf(id, stores)
	b.promStores = promStoresOf(id, stores)
	// the cluster's own cluster label applies to each of its metrics stores that holds several clusters
	if name := metricsLabelNameOf(b.labelNames); name != "" {
		for _, n := range b.promStores {
			if n.ext != nil {
				n.ext.labelName = name
			}
		}
	}
	b.profileStores = profileStoresOf(id, stores)
}

// StoresUnlisted says cluster id's registered stores could not be read, so their names are not known.
func (s *Service) StoresUnlisted(ctx context.Context, id string) bool {
	b, err := s.For(ctx, cluster.ID(id))
	return err == nil && b.storesUnlisted
}

// LogStores returns the log stores cluster id registered, nil for none or an unknown cluster. They live on the
// cluster's bundle, so a change of them (which moves config_version) takes effect on the next read.
func (s *Service) LogStores(ctx context.Context, id string) []logsearch.NamedStore {
	b, err := s.For(ctx, cluster.ID(id))
	if err != nil {
		return nil
	}
	return b.logStores
}

// ConfigVersionOf is the config_version cluster id's bundle was built from, 0 for an unknown cluster: what a kept
// answer about the cluster's connection (the connection check's) is tied to, so a change of its settings or label names
// is not answered from before it.
func (s *Service) ConfigVersionOf(ctx context.Context, id string) int64 {
	if b, err := s.For(ctx, cluster.ID(id)); err == nil {
		return b.configVersion
	}
	return 0
}

// LogNames, TraceNames and ProfileNames return the label and attribute names cluster id's reads use in place of the
// install's, nil for none or an unknown cluster. They live on the cluster's bundle, so a change of them (which moves
// config_version) takes effect on the next read.
func (s *Service) LogNames(ctx context.Context, id string) *cluster.LogNames {
	if b, err := s.For(ctx, cluster.ID(id)); err == nil && b.labelNames != nil {
		return b.labelNames.Logs
	}
	return nil
}

func (s *Service) TraceNames(ctx context.Context, id string) *cluster.TraceNames {
	if b, err := s.For(ctx, cluster.ID(id)); err == nil && b.labelNames != nil {
		return b.labelNames.Traces
	}
	return nil
}

func (s *Service) ProfileNames(ctx context.Context, id string) *cluster.ProfileNames {
	if b, err := s.For(ctx, cluster.ID(id)); err == nil && b.labelNames != nil {
		return b.labelNames.Profiles
	}
	return nil
}

// NamesUnreadable says cluster id's settings, which may hold its own label names, could not be read (its bundle could
// not be made for a reason other than the cluster being unknown, as the database or the kubeconfig not answering, or a
// kubeconfig no client can be made from): a read of its logs, traces or profiles is refused instead of being made with
// the installation's names. The cause is logged once per cluster and cause.
func (s *Service) NamesUnreadable(ctx context.Context, id string) bool {
	_, err := s.For(ctx, cluster.ID(id))
	if err == nil || errors.Is(err, cluster.ErrNotFound) {
		return false
	}
	// The log names the kind of cause: a kubeconfig that no client can be made from is never quoted, since the error may
	// hold what is in it. The database's or the Secret store's error is kept as it is.
	kind, cause := "registry", err.Error()
	var built *bundleBuildError
	if errors.As(err, &built) {
		kind, cause = "kubeconfig", "kubeconfig could not be turned into a client"
	}
	if _, seen := s.unreadableWarned.LoadOrStore(id+"|"+kind, true); !seen {
		slog.Warn("cluster settings unreadable, its log, trace and profile reads are refused", "cluster", id, "cause", cause)
	}
	return true
}

// TraceStores returns the trace stores cluster id registered, nil for none or an unknown cluster.
func (s *Service) TraceStores(ctx context.Context, id string) []traces.NamedPlace {
	b, err := s.For(ctx, cluster.ID(id))
	if err != nil {
		return nil
	}
	return b.traceStores
}
