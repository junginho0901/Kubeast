package k8s

import (
	"context"
	"log/slog"
	"net/http"
	"strings"

	authorizationv1 "k8s.io/api/authorization/v1"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// logStoreFromInfo reads the log store a cluster names for itself, its URL
// before its Service; nil when it names none (the deployment's store applies)
// or its Service cannot be read, which is logged.
//
// Either value may start with "loki+" or "victorialogs+", the kind of that
// store (Store.Kind); without one the deployment's backend reads it. A prefix
// with nothing after it, or a second prefix, is no store: it is logged and the
// deployment's store applies, as for a Service that cannot be read.
func logStoreFromInfo(info cluster.Info) *logsearch.Store {
	tenant, label := strings.TrimSpace(info.LogSearchTenant), strings.TrimSpace(info.LogSearchClusterLabel)
	if raw := strings.TrimSpace(info.LogSearchURL); raw != "" {
		kind, rest := cluster.SplitLogStoreKind(raw)
		u := strings.TrimRight(rest, "/")
		if again, _ := cluster.SplitLogStoreKind(u); (u == "" && kind != "") || again != "" {
			slog.Warn("cluster log store address ignored: empty or repeated kind prefix", "cluster", info.ID)
			return nil
		}
		if u != "" {
			return &logsearch.Store{Registered: true, Kind: kind, URL: u, AuthHeader: info.LogSearchAuthHeader, Tenant: tenant, ClusterLabel: label}
		}
	}
	ref := strings.TrimSpace(info.LogSearchService)
	if ref == "" {
		return nil
	}
	kind, rest := cluster.SplitLogStoreKind(ref)
	if again, _ := cluster.SplitLogStoreKind(rest); again != "" {
		slog.Warn("cluster log store Service ignored: repeated kind prefix", "cluster", info.ID)
		return nil
	}
	svc, err := logsearch.ParseService(rest)
	if err != nil {
		slog.Warn("cluster log store Service ignored", "cluster", info.ID, "err", err)
		return nil
	}
	return &logsearch.Store{Service: &svc, Kind: kind, Tenant: tenant, ClusterLabel: label}
}

// LogStore returns the log store cluster id names for itself, nil for none
// or an unknown cluster. It lives on the cluster's bundle, so a registration
// change (which invalidates the bundle) takes effect on the next search.
func (s *Service) LogStore(ctx context.Context, id string) *logsearch.Store {
	b, err := s.For(ctx, cluster.ID(id))
	if err != nil {
		return nil
	}
	return b.logStore
}

// LogStoreProxyClient is how a log store that is a Service in the cluster in
// ctx is read: that cluster's API server, as the person in ctx
// (UserRESTConfigFor), on an HTTP client that client-go's request rate does
// not hold, so a slow store takes none of the screens' turns.
func (s *Service) LogStoreProxyClient(ctx context.Context) (string, *http.Client, error) {
	cfg, err := s.UserRESTConfigFor(ctx)
	if err != nil {
		return "", nil, err
	}
	base, _, err := rest.DefaultServerUrlFor(cfg)
	if err != nil {
		return "", nil, err
	}
	client, err := rest.HTTPClientFor(cfg)
	if err != nil {
		return "", nil, err
	}
	return base.String(), client, nil
}

// MayProxyService asks the cluster in ctx whether the person may get the
// services/proxy of name ("[https:]<service>:<port>") in namespace, from this
// process's answers or a SelfSubjectAccessReview remembered accessCheckTTL.
func (s *Service) MayProxyService(ctx context.Context, namespace, name string) (bool, error) {
	b, err := s.ForCtx(ctx)
	if err != nil {
		return false, err
	}
	return s.mayDo(ctx, b, "services/proxy_get_allowed:"+namespace+"/"+name, authorizationv1.ResourceAttributes{
		Verb: "get", Resource: "services", Subresource: "proxy", Name: name, Namespace: namespace,
	})
}

// MayReadPodLogs asks the cluster in ctx whether the person may get pods/log
// in namespace ("" = every namespace), as MayProxyService asks.
func (s *Service) MayReadPodLogs(ctx context.Context, namespace string) (bool, error) {
	b, err := s.ForCtx(ctx)
	if err != nil {
		return false, err
	}
	return s.mayDo(ctx, b, "pods/log_get_allowed:"+namespace, authorizationv1.ResourceAttributes{
		Verb: "get", Resource: "pods", Subresource: "log", Namespace: namespace,
	})
}

// LogStoreClusters lists the registered clusters that name their own log
// store, by URL or by Service (features.logSearch.clusters lists the rest).
func (s *Service) LogStoreClusters(ctx context.Context) []string {
	withStores := s.clustersWithStores(ctx, cluster.SignalLogs)
	return s.registeredClusters(ctx, func(info cluster.Info) bool {
		return strings.TrimSpace(info.LogSearchURL) != "" || strings.TrimSpace(info.LogSearchService) != "" || withStores[info.ID]
	})
}

// LogStoreAllClusters lists every registered cluster, for a deployment whose
// log store is a Service in each cluster (features.logSearch.service).
func (s *Service) LogStoreAllClusters(ctx context.Context) []string {
	return s.registeredClusters(ctx, func(cluster.Info) bool { return true })
}

func (s *Service) registeredClusters(ctx context.Context, keep func(cluster.Info) bool) []string {
	infos, err := s.registry.List(ctx)
	if err != nil {
		slog.Warn("log store clusters: registry list failed", "err", err)
		MarkListFailed(ctx)
		return nil
	}
	var ids []string
	for _, info := range infos {
		if keep(info) {
			ids = append(ids, string(info.ID))
		}
	}
	return ids
}
