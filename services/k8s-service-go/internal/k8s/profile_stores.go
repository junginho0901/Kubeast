package k8s

import (
	"context"
	"log/slog"
	"strings"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// profileStoresOf turns a cluster's profile stores into the places the profile reads take. A store with no kind, no
// address or no cluster value is logged and left out, as a trace store of the old columns is.
func profileStoresOf(id cluster.ID, stores []cluster.Store) []profiles.NamedPlace {
	var out []profiles.NamedPlace
	for _, s := range stores {
		if s.Signal != cluster.SignalProfiles {
			continue
		}
		if s.Kind == "" || s.URL == "" || strings.TrimSpace(s.ClusterValue) == "" {
			slog.Warn("cluster profile store ignored", "cluster", id, "store", s.Name, "reason", "no kind, address or cluster value")
			continue
		}
		out = append(out, profiles.NamedPlace{Name: s.Name, DisplayName: s.DisplayName, Default: s.IsDefault, Place: profiles.Place{
			Kind: s.Kind, URL: strings.TrimRight(strings.TrimSpace(s.URL), "/"), AuthHeader: s.AuthHeader,
			Tenant: strings.TrimSpace(s.Tenant), ClusterValue: strings.TrimSpace(s.ClusterValue)}})
	}
	return out
}

// ProfileStores returns the profile stores cluster id registered, nil for none or an unknown cluster.
func (s *Service) ProfileStores(ctx context.Context, id string) []profiles.NamedPlace {
	b, err := s.For(ctx, cluster.ID(id))
	if err != nil {
		return nil
	}
	return b.profileStores
}

// ProfileStoreClusters lists the registered clusters that have a profile store of their own.
func (s *Service) ProfileStoreClusters(ctx context.Context) []string {
	withStores := s.clustersWithStores(ctx, cluster.SignalProfiles)
	return s.registeredClusters(ctx, func(info cluster.Info) bool { return withStores[info.ID] })
}
