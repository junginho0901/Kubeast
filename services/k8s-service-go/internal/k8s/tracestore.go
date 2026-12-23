package k8s

import (
	"context"
	"log/slog"
	"strings"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// parseTraceStore reads the trace store a cluster names for itself, its URL
// before its Service. Both keep the kind prefix ("tempo+", "jaeger+",
// "victoriatraces+") a registration always writes. It returns nil, and why,
// when the cluster names none or what it names cannot be read: no prefix, an
// empty rest, a second prefix, a Service that does not parse or no value of the
// cluster attribute.
func parseTraceStore(info cluster.Info) (*traces.Place, string) {
	raw, isURL := strings.TrimSpace(info.TraceStoreURL), true
	if raw == "" {
		raw, isURL = strings.TrimSpace(info.TraceStoreService), false
	}
	if raw == "" {
		return nil, ""
	}
	kind, rest := cluster.SplitTraceStoreKind(raw)
	if kind == "" {
		return nil, "no kind prefix"
	}
	if again, _ := cluster.SplitTraceStoreKind(rest); again != "" {
		return nil, "repeated kind prefix"
	}
	value := strings.TrimSpace(info.TraceStoreClusterValue)
	if value == "" {
		return nil, "no cluster value"
	}
	p := &traces.Place{Kind: kind, Tenant: strings.TrimSpace(info.TraceStoreTenant), ClusterValue: value}
	if isURL {
		u := strings.TrimRight(rest, "/")
		if u == "" {
			return nil, "empty address after the kind prefix"
		}
		p.URL, p.AuthHeader, p.Registered = u, info.TraceStoreAuthHeader, true
		return p, ""
	}
	svc, err := logsearch.ParseService(rest)
	if err != nil {
		return nil, "Service: " + err.Error()
	}
	p.Service = &svc
	return p, ""
}

// traceStoreFromInfo is parseTraceStore with its reason logged.
func traceStoreFromInfo(info cluster.Info) *traces.Place {
	p, why := parseTraceStore(info)
	if why != "" {
		slog.Warn("cluster trace store ignored", "cluster", info.ID, "reason", why)
	}
	return p
}

// TraceStore returns the trace store cluster id names for itself, nil for none
// or an unknown cluster. It lives on the cluster's bundle, so a registration
// change takes effect on the next read.
func (s *Service) TraceStore(ctx context.Context, id string) *traces.Place {
	b, err := s.For(ctx, cluster.ID(id))
	if err != nil {
		return nil
	}
	return b.traceStore
}

// TraceStoreClusters lists the registered clusters that name a trace store of their own that can be read.
func (s *Service) TraceStoreClusters(ctx context.Context) []string {
	withStores := s.clustersWithStores(ctx, cluster.SignalTraces)
	return s.registeredClusters(ctx, func(info cluster.Info) bool {
		p, _ := parseTraceStore(info)
		return p != nil || withStores[info.ID]
	})
}
