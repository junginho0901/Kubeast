package traces

import (
	"context"
	"errors"
	"testing"
)

func namedPlaces() []NamedPlace {
	return []NamedPlace{
		{Name: "tempo", Default: true, Place: Place{Kind: BackendTempo, URL: "http://tempo.invalid", Registered: true, ClusterValue: "a"}},
		{Name: "jaeger", Place: Place{Kind: BackendJaeger, URL: "http://jaeger.invalid", Registered: true, ClusterValue: "b"}},
	}
}

func storeWithNamed(t *testing.T, own []NamedPlace) *Store {
	t.Helper()
	s, err := New(installConfig("http://install.invalid/tempo"))
	if err != nil {
		t.Fatal(err)
	}
	s.OwnStores = func(_ context.Context, id string) []NamedPlace {
		if id == "self" {
			return own
		}
		return nil
	}
	return s
}

func TestAReadWithNoSourceGoesToTheDefaultTraceStore(t *testing.T) {
	s := storeWithNamed(t, namedPlaces())
	p := s.own(context.Background(), "self")
	if p == nil || p.URL != "http://tempo.invalid" {
		t.Fatalf("got %+v, want the default store", p)
	}
}

func TestANamedTraceSourceIsThatStoreOrNone(t *testing.T) {
	s := storeWithNamed(t, namedPlaces())
	ctx := WithSource(context.Background(), "jaeger")
	if p := s.own(ctx, "self"); p == nil || p.Kind != BackendJaeger {
		t.Fatalf("named jaeger: %+v", p)
	}
	missing := WithSource(context.Background(), "nope")
	if p := s.own(missing, "self"); p != nil {
		t.Fatalf("a missing name must not fall back: %+v", p)
	}
	var miss *SourceMissingError
	if err := s.SourceProblem(missing, "self"); !errors.As(err, &miss) || len(miss.Have) != 2 {
		t.Fatalf("SourceProblem = %v", err)
	}
	if err := s.SourceProblem(ctx, "self"); err != nil {
		t.Fatalf("a store the cluster has is no problem: %v", err)
	}
	// the reads themselves refuse it, with stores of its own or none; the install's store does not answer for the name
	for _, s := range []*Store{s, storeWithNamed(t, nil)} {
		if _, err := s.at(missing, "self"); !errors.As(err, &miss) {
			t.Fatalf("at = %v, want the missing source", err)
		}
		if s.Configured(missing, "self") {
			t.Fatal("a name the cluster does not have is configured")
		}
	}
	// no name and the install's own name read as before
	for _, source := range []string{"", "install"} {
		if _, err := storeWithNamed(t, nil).at(WithSource(context.Background(), source), "self"); err != nil {
			t.Fatalf("source %q: %v", source, err)
		}
	}
}

func TestWithNoDefaultTheInstallTraceStoreIsTheDefault(t *testing.T) {
	own := namedPlaces()
	own[0].Default = false
	s := storeWithNamed(t, own)
	if p := s.own(context.Background(), "self"); p != nil {
		t.Fatalf("got %+v, want none from the cluster so the install store reads", p)
	}
	list := s.Stores(context.Background(), "self")
	if len(list) != 3 || list[0].Name != "install" || !list[0].Default || !list[0].Install {
		t.Fatalf("stores = %+v", list)
	}
}

func TestAClusterWithNoTraceStoresListsNone(t *testing.T) {
	s := storeWithNamed(t, nil)
	if got := s.Stores(context.Background(), "self"); got != nil {
		t.Fatalf("got %+v", got)
	}
}
