package logsearch

import (
	"context"
	"errors"
	"testing"
)

func storesSearcher(t *testing.T, install bool, own []NamedStore) *Searcher {
	t.Helper()
	cfg := testConfig("http://install.invalid:3100")
	if install {
		cfg.Clusters = map[string]string{"c": "c"}
	} else {
		cfg.Clusters = map[string]string{"other": "other"}
	}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	s.OwnStores = func(_ context.Context, id string) []NamedStore {
		if id == "c" {
			return own
		}
		return nil
	}
	return s
}

func ownStores() []NamedStore {
	return []NamedStore{
		{Name: "app", Default: true, Store: Store{URL: "http://app.invalid:3100", Registered: true, Kind: "loki"}},
		{Name: "audit", Store: Store{URL: "http://audit.invalid:3100", Registered: true, Kind: "loki"}},
		{Name: "vl-main", Store: Store{URL: "http://vl.invalid:9428", Registered: true, Kind: "victorialogs"}},
	}
}

func TestAReadWithNoSourceGoesToTheDefaultStore(t *testing.T) {
	s := storesSearcher(t, true, ownStores())
	store, _, ok := s.resolve(context.Background(), "c")
	if !ok || store.URL != "http://app.invalid:3100" {
		t.Fatalf("got %+v ok=%v, want the default store app", store, ok)
	}
}

func TestANamedSourceIsThatStoreOrNone(t *testing.T) {
	s := storesSearcher(t, true, ownStores())
	ctx := WithSource(context.Background(), "audit")
	if store, _, ok := s.resolve(ctx, "c"); !ok || store.URL != "http://audit.invalid:3100" {
		t.Fatalf("named audit: %+v ok=%v", store, ok)
	}
	missing := WithSource(context.Background(), "nope")
	if _, _, ok := s.resolve(missing, "c"); ok {
		t.Fatal("a name the cluster does not have must not fall back to another store")
	}
	var miss *SourceMissingError
	if err := s.SourceProblem(missing, "c"); !errors.As(err, &miss) || len(miss.Have) != 3 || miss.Have[0] != "app" {
		t.Fatalf("SourceProblem = %v", err)
	}
	if err := s.SourceProblem(ctx, "c"); err != nil {
		t.Fatalf("a store the cluster has is no problem: %v", err)
	}
	// a cluster with no store of its own has none of that name either
	s = storesSearcher(t, true, nil)
	if _, _, ok := s.resolve(missing, "c"); ok {
		t.Fatal("with no store registered, a name must not read the install store")
	}
	if _, _, ok := s.resolve(WithSource(context.Background(), "install"), "c"); !ok {
		t.Fatal("the install store by its name")
	}
}

func TestTheLanguageMovesTheDefaultToAStoreThatReadsIt(t *testing.T) {
	s := storesSearcher(t, true, ownStores())
	ctx := WithLanguage(context.Background(), "victorialogs")
	store, _, ok := s.resolve(ctx, "c")
	if !ok || store.URL != "http://vl.invalid:9428" || store.Kind != "victorialogs" {
		t.Fatalf("got %+v ok=%v, want vl-main", store, ok)
	}
}

func TestWithNoDefaultTheInstallStoreIsTheDefault(t *testing.T) {
	own := ownStores()
	own[0].Default = false
	s := storesSearcher(t, true, own)
	store, _, ok := s.resolve(context.Background(), "c")
	if !ok || store.URL != "http://install.invalid:3100" {
		t.Fatalf("got %+v ok=%v, want the install store", store, ok)
	}
	// without an install store the first store by name answers
	s = storesSearcher(t, false, own)
	store, _, ok = s.resolve(context.Background(), "c")
	if !ok || store.URL != "http://app.invalid:3100" {
		t.Fatalf("got %+v ok=%v, want app by name", store, ok)
	}
}

func TestAClusterWithNoStoresReadsTheOldWay(t *testing.T) {
	s := storesSearcher(t, true, nil)
	s.OwnStore = func(_ context.Context, id string) *Store {
		return &Store{URL: "http://old.invalid:3100", Registered: true}
	}
	store, _, ok := s.resolve(context.Background(), "c")
	if !ok || store.URL != "http://old.invalid:3100" {
		t.Fatalf("got %+v ok=%v", store, ok)
	}
}
