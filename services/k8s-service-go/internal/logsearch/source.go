package logsearch

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// NamedStore is one of a cluster's own log stores: its name in the registration, whether it is the default of the
// signal, and how it is read.
type NamedStore struct {
	Name        string
	DisplayName string
	Default     bool
	Store       Store
}

// SourceMissingError is a source name the cluster has no log store of: a read named it, so no other store answers.
type SourceMissingError struct {
	Source string
	// Have are the names of the cluster's log stores, sorted.
	Have []string
}

func (e *SourceMissingError) Error() string {
	msg := fmt.Sprintf("log store %q is not registered on this cluster", e.Source)
	if len(e.Have) > 0 {
		msg += " (it has: " + strings.Join(e.Have, ", ") + ")"
	}
	return msg
}

type sourceKey struct{}
type languageKey struct{}

// WithSource makes the reads under ctx go to the store of the cluster named name; "" leaves the choice to the rules of
// PickStore (the default store, else the first that reads the language, else the install-wide store).
func WithSource(ctx context.Context, name string) context.Context {
	return context.WithValue(ctx, sourceKey{}, name)
}

// WithLanguage says which kind of store the query's language is for ("loki" or "victorialogs"); a store of another kind
// is not picked by default. "" takes any.
func WithLanguage(ctx context.Context, kind string) context.Context {
	return context.WithValue(ctx, languageKey{}, kind)
}

func sourceOf(ctx context.Context) string {
	v, _ := ctx.Value(sourceKey{}).(string)
	return v
}

func languageOf(ctx context.Context) string {
	v, _ := ctx.Value(languageKey{}).(string)
	return v
}

// pickOwn chooses among cluster id's own stores for the read in ctx. ok is false when it chose none; err is a
// *SourceMissingError for a named store the cluster does not have. With no store named and no default among them, the
// install-wide store is the default (installFirst), and only when there is none do the stores themselves answer.
func (s *Searcher) pickOwn(ctx context.Context, own []NamedStore, installFirst bool) (NamedStore, bool, error) {
	byName := make(map[string]NamedStore, len(own))
	stores := make([]cluster.Store, 0, len(own))
	hasDefault := false
	for _, n := range own {
		byName[n.Name] = n
		kind := n.Store.Kind
		if kind == "" {
			kind = s.cfg.Backend
		}
		stores = append(stores, cluster.Store{Signal: cluster.SignalLogs, Name: n.Name, Kind: kind, IsDefault: n.Default})
		hasDefault = hasDefault || n.Default
	}
	source := sourceOf(ctx)
	if source == "" && !hasDefault && installFirst {
		return NamedStore{}, false, nil
	}
	lang := languageOf(ctx)
	accepts := func(c cluster.Store) bool { return lang == "" || c.Kind == lang }
	picked, found, err := cluster.PickStore(stores, cluster.SignalLogs, source, accepts)
	if errors.Is(err, cluster.ErrSourceMissing) {
		return NamedStore{}, false, &SourceMissingError{Source: source, Have: cluster.StoreNames(stores, cluster.SignalLogs)}
	}
	if err != nil || !found {
		return NamedStore{}, false, err
	}
	return byName[picked.Name], true, nil
}

// SourceProblem is the reason a read in ctx found no store when it named one the cluster does not have, nil otherwise
// (the read then found none at all: ErrNotConfigured).
func (s *Searcher) SourceProblem(ctx context.Context, id string) error {
	if s == nil || s.OwnStores == nil || sourceOf(ctx) == "" || sourceOf(ctx) == cluster.InstallStoreName {
		return nil
	}
	// neither is "the cluster has no store of that name"
	if s.NamesUnreadable != nil && s.NamesUnreadable(ctx, id) {
		return ErrNamesUnreadable
	}
	if s.StoresUnlisted != nil && s.StoresUnlisted(ctx, id) {
		return ErrStoresUnlisted
	}
	_, _, err := s.pickOwn(ctx, s.OwnStores(ctx, id), false)
	return err
}

// StoreInfo is one log store of a cluster as /cluster/features lists it: names and kinds, never an address or a secret.
type StoreInfo struct {
	Name        string `json:"name"`
	DisplayName string `json:"displayName,omitempty"`
	// Kind is the store's kind; the install's Backend for a store that names none.
	Kind    string `json:"kind"`
	Default bool   `json:"default"`
	// Shared: the store holds other clusters' streams too, so a read of it adds the cluster matcher.
	Shared bool `json:"shared"`
	// Install marks the chart's store, read-only, which is the default while the cluster registered no default of its own.
	Install bool `json:"install,omitempty"`
}

// Stores lists the log stores cluster id reads, the default first; nil when the cluster registered none (its features
// then say what they said before).
func (s *Searcher) Stores(ctx context.Context, id string) []StoreInfo {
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
		kind := n.Store.Kind
		if kind == "" {
			kind = s.cfg.Backend
		}
		hasDefault = hasDefault || n.Default
		out = append(out, StoreInfo{Name: n.Name, DisplayName: n.DisplayName, Kind: kind, Default: n.Default, Shared: n.Store.ClusterLabel != ""})
	}
	if store, value, ok := s.installStore(id); ok {
		kind := store.Kind
		if kind == "" {
			kind = s.cfg.Backend
		}
		out = append(out, StoreInfo{Name: "install", Kind: kind, Default: !hasDefault, Shared: value != "", Install: true})
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Default != out[j].Default {
			return out[i].Default
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// SourceName is the store name a read under ctx asked for ("" = none: the default store reads).
func SourceName(ctx context.Context) string { return sourceOf(ctx) }
