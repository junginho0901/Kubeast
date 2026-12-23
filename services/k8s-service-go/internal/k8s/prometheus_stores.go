package k8s

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// promNamedStore is one of a cluster's registered metrics stores: its name in the registration, whether it is the
// default of the signal, and where it is read (an external URL or a Service through the API server's proxy).
type promNamedStore struct {
	Name        string
	DisplayName string
	Default     bool
	Kind        string
	ext         *promExternal
	svc         *promServiceInfo
}

// source is the store as a read takes it.
func (n promNamedStore) source() *promSource {
	if n.ext != nil {
		return &promSource{ext: n.ext}
	}
	return &promSource{proxy: n.svc, configured: true}
}

// promStoresOf turns a cluster's metrics stores into the stores the reads take. A store whose address cannot be read
// is logged and left out. A registered store reads with its own header and tenant: the install's PROMETHEUS_* values
// are the default's fallback and never another store's.
func promStoresOf(id cluster.ID, stores []cluster.Store) []promNamedStore {
	var out []promNamedStore
	for _, s := range stores {
		if s.Signal != cluster.SignalMetrics {
			continue
		}
		n := promNamedStore{Name: s.Name, DisplayName: s.DisplayName, Default: s.IsDefault, Kind: s.Kind}
		switch {
		case s.URL != "":
			n.ext = &promExternal{baseURL: strings.TrimRight(strings.TrimSpace(s.URL), "/"), authHeader: s.AuthHeader,
				tenant: strings.TrimSpace(s.Tenant), labelValue: strings.TrimSpace(s.ClusterValue), registered: true}
		case s.Service != "":
			n.svc = parsePromService(s.Service, "cluster "+string(id)+" store "+s.Name)
			if n.svc == nil {
				slog.Warn("cluster metrics store ignored", "cluster", id, "store", s.Name)
				continue
			}
			n.svc.valueNotApplied = strings.TrimSpace(s.ClusterValue) != "" || strings.TrimSpace(s.Tenant) != ""
		default:
			continue
		}
		out = append(out, n)
	}
	return out
}

// promStoreNamed is the store of the bundle named name.
func (b *clientBundle) promStoreNamed(name string) (promNamedStore, bool) {
	for _, n := range b.promStores {
		if n.Name == name {
			return n, true
		}
	}
	return promNamedStore{}, false
}

// PromSourceMissingError is a source name the cluster has no metrics store of: a read named it, so no other store
// answers.
type PromSourceMissingError struct {
	Source string
	// Have are the names of the cluster's metrics stores, sorted.
	Have []string
}

func (e *PromSourceMissingError) Error() string {
	if len(e.Have) == 0 {
		return fmt.Sprintf("metrics store %q is not registered on this cluster (it has none registered)", e.Source)
	}
	return fmt.Sprintf("metrics store %q is not registered on this cluster (it has: %s)", e.Source, strings.Join(e.Have, ", "))
}

// ErrStoresUnreadable is a read that names a metrics store while the cluster's stores could not be read.
var ErrStoresUnreadable = errors.New("the cluster's metrics stores cannot be read now: try again shortly")

// PromSourceProblem is why a read that names the metrics store name finds none: the cluster has no store of that name,
// or its stores cannot be read now (ErrStoresUnreadable).
// nil for no name, for the install's name (the default resolution, as for the other signals) and for a store it has.
func (s *Service) PromSourceProblem(ctx context.Context, name string) error {
	if name == "" || name == cluster.InstallStoreName {
		return nil
	}
	b := s.bundleForCtx(ctx)
	if b == nil {
		return nil
	}
	if b.storesUnlisted {
		return ErrStoresUnreadable
	}
	stores := make([]cluster.Store, 0, len(b.promStores))
	for _, n := range b.promStores {
		stores = append(stores, cluster.Store{Signal: cluster.SignalMetrics, Name: n.Name, Kind: n.Kind, IsDefault: n.Default})
	}
	if _, _, err := cluster.PickStore(stores, cluster.SignalMetrics, name, nil); errors.Is(err, cluster.ErrSourceMissing) {
		return &PromSourceMissingError{Source: name, Have: cluster.StoreNames(stores, cluster.SignalMetrics)}
	}
	return nil
}

// PromStoreInfo is one metrics store of a cluster as /cluster/features lists it: names and kinds, never an address or a
// secret.
type PromStoreInfo struct {
	Name        string
	DisplayName string
	Kind        string
	Default     bool
	// Shared: the store holds other clusters' series too, which the cluster label narrows (a registered cluster value).
	Shared bool
}

// PromStores lists the metrics stores cluster in ctx registered, the default first; nil for none.
func (s *Service) PromStores(ctx context.Context) []PromStoreInfo {
	b := s.bundleForCtx(ctx)
	if b == nil || len(b.promStores) == 0 {
		return nil
	}
	var out []PromStoreInfo
	for _, n := range b.promStores {
		out = append(out, PromStoreInfo{Name: n.Name, DisplayName: n.DisplayName, Kind: n.Kind, Default: n.Default, Shared: n.ext != nil && n.ext.labelValue != ""})
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Default != out[j].Default {
			return out[i].Default
		}
		return out[i].Name < out[j].Name
	})
	return out
}
