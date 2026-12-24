package cluster

import (
	"errors"
	"sort"
)

// ErrSourceMissing is a source name the cluster has no store of, in that signal.
var ErrSourceMissing = errors.New("cluster: no store of that name in this cluster")

// PickStore chooses the store a read of one signal uses. A named source is that store or ErrSourceMissing, whatever it
// accepts: a named store is never swapped for another. An empty source is the signal's default store when accepts takes
// it, else the first store by name that accepts; found is false when none does (the caller then reads the install-wide
// store, which a cluster with no default store of its own reads as its default). accepts says whether a store reads the
// query's language; nil takes every store.
func PickStore(stores []Store, signal Signal, source string, accepts func(Store) bool) (picked Store, found bool, err error) {
	if accepts == nil {
		accepts = func(Store) bool { return true }
	}
	var of []Store
	for _, s := range stores {
		if s.Signal == signal {
			of = append(of, s)
		}
	}
	if source != "" {
		for _, s := range of {
			if s.Name == source {
				return s, true, nil
			}
		}
		return Store{}, false, ErrSourceMissing
	}
	for _, s := range of {
		if s.IsDefault && accepts(s) {
			return s, true, nil
		}
	}
	sort.Slice(of, func(i, j int) bool { return of[i].Name < of[j].Name })
	for _, s := range of {
		if accepts(s) {
			return s, true, nil
		}
	}
	return Store{}, false, nil
}

// StoreNames are the names of the stores of one signal, sorted: what a refusal of a missing source lists.
func StoreNames(stores []Store, signal Signal) []string {
	var names []string
	for _, s := range stores {
		if s.Signal == signal {
			names = append(names, s.Name)
		}
	}
	sort.Strings(names)
	return names
}
