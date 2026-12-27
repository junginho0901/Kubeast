package traces

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"

	pkgcluster "github.com/junginho0901/kubeast/services/pkg/cluster"
)

// NamedPlace is one of a cluster's own trace stores: its name in the registration, whether it is the default of the
// signal, and where it is read.
type NamedPlace struct {
	Name        string
	DisplayName string
	Default     bool
	Place       Place
}

// SourceMissingError is a source name the cluster has no trace store of: a read named it, so no other store answers.
type SourceMissingError struct {
	Source string
	// Have are the names of the cluster's trace stores, sorted.
	Have []string
}

func (e *SourceMissingError) Error() string {
	msg := fmt.Sprintf("trace store %q is not registered on this cluster", e.Source)
	if len(e.Have) > 0 {
		msg += " (it has: " + strings.Join(e.Have, ", ") + ")"
	}
	return msg
}

type sourceKey struct{}

// WithSource makes the reads under ctx go to the trace store of the cluster named name; "" takes the default store.
func WithSource(ctx context.Context, name string) context.Context {
	return context.WithValue(ctx, sourceKey{}, name)
}

// SourceFrom is the store the read in ctx names, "" for the default.
func SourceFrom(ctx context.Context) string { return sourceOf(ctx) }

func sourceOf(ctx context.Context) string {
	v, _ := ctx.Value(sourceKey{}).(string)
	return v
}

// pickOwn chooses among cluster id's own trace stores for the read in ctx, as cluster.PickStore does. With no store
// named and no default among them, the install-wide store is the default and none is picked here (ok false, no error)
// when it reads this cluster too.
func (s *Store) pickOwn(ctx context.Context, id string, own []NamedPlace) (NamedPlace, bool, error) {
	byName := make(map[string]NamedPlace, len(own))
	stores := make([]pkgcluster.Store, 0, len(own))
	hasDefault := false
	for _, n := range own {
		byName[n.Name] = n
		stores = append(stores, pkgcluster.Store{Signal: pkgcluster.SignalTraces, Name: n.Name, Kind: n.Place.Kind, IsDefault: n.Default})
		hasDefault = hasDefault || n.Default
	}
	source := sourceOf(ctx)
	if source == "" && !hasDefault {
		if _, ok := s.cfg.Clusters[id]; ok {
			return NamedPlace{}, false, nil
		}
	}
	picked, found, err := pkgcluster.PickStore(stores, pkgcluster.SignalTraces, source, nil)
	if errors.Is(err, pkgcluster.ErrSourceMissing) {
		return NamedPlace{}, false, &SourceMissingError{Source: source, Have: pkgcluster.StoreNames(stores, pkgcluster.SignalTraces)}
	}
	if err != nil || !found {
		return NamedPlace{}, false, err
	}
	return byName[picked.Name], true, nil
}

// SourceProblem is the reason a read in ctx found no store when it named one the cluster does not have, nil otherwise.
func (s *Store) SourceProblem(ctx context.Context, id string) error {
	if s == nil || s.OwnStores == nil || sourceOf(ctx) == "" || sourceOf(ctx) == pkgcluster.InstallStoreName {
		return nil
	}
	// neither is "the cluster has no store of that name"
	if s.NamesUnreadable != nil && s.NamesUnreadable(ctx, id) {
		return ErrNamesUnreadable
	}
	if s.StoresUnlisted != nil && s.StoresUnlisted(ctx, id) {
		return ErrStoresUnlisted
	}
	_, _, err := s.pickOwn(ctx, id, s.OwnStores(ctx, id))
	return err
}

// StoreInfo is one trace store of a cluster as /cluster/features lists it: names and kinds, never an address or a secret.
type StoreInfo struct {
	Name        string `json:"name"`
	DisplayName string `json:"displayName,omitempty"`
	Kind        string `json:"kind"`
	Default     bool   `json:"default"`
	// Shared: the store holds other clusters' spans too; a trace store is always read by the cluster attribute.
	Shared bool `json:"shared"`
	// Install marks the chart's store, read-only, the default while the cluster registered no default of its own.
	Install bool `json:"install,omitempty"`
}

// Stores lists the trace stores cluster id reads, the default first; nil when the cluster registered none.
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
		out = append(out, StoreInfo{Name: n.Name, DisplayName: n.DisplayName, Kind: n.Place.Kind, Default: n.Default, Shared: true})
	}
	if _, ok := s.cfg.Clusters[id]; ok {
		out = append(out, StoreInfo{Name: "install", Kind: s.installKind(), Default: !hasDefault, Shared: true, Install: true})
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Default != out[j].Default {
			return out[i].Default
		}
		return out[i].Name < out[j].Name
	})
	return out
}
