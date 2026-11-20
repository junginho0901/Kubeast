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

// logStoreFromInfo reads the log store a cluster names for itself; nil when
// it names none (the deployment-wide store applies).
func logStoreFromInfo(info cluster.Info) *logsearch.Store {
	u := strings.TrimRight(strings.TrimSpace(info.LogSearchURL), "/")
	if u == "" {
		return nil
	}
	return &logsearch.Store{Registered: true, URL: u, AuthHeader: info.LogSearchAuthHeader, Tenant: strings.TrimSpace(info.LogSearchTenant), ClusterLabel: strings.TrimSpace(info.LogSearchClusterLabel)}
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
// store (features.logSearch.clusters lists the rest).
func (s *Service) LogStoreClusters(ctx context.Context) []string {
	infos, err := s.registry.List(ctx)
	if err != nil {
		slog.Warn("log store clusters: registry list failed", "err", err)
		return nil
	}
	var ids []string
	for _, info := range infos {
		if strings.TrimSpace(info.LogSearchURL) != "" {
			ids = append(ids, string(info.ID))
		}
	}
	return ids
}
