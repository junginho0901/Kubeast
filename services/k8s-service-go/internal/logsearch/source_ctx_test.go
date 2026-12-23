package logsearch

import (
	"context"
	"testing"
	"time"
)

// Reads that a shared run, a background link lookup or a deadline make from the request's context keep the store the
// request named: the name and the language travel as context values, which these derivations keep.
func TestTheSourceSurvivesTheContextsAReadIsRunUnder(t *testing.T) {
	s := storesSearcher(t, true, ownStores())
	base := WithLanguage(WithSource(context.Background(), "audit"), "loki")
	timed, cancel := context.WithTimeout(context.WithoutCancel(base), time.Minute)
	defer cancel()
	type other struct{}
	for name, ctx := range map[string]context.Context{
		"as is":          base,
		"without cancel": context.WithoutCancel(base),
		"with timeout":   timed,
		"with a value":   context.WithValue(base, other{}, 1),
	} {
		store, _, ok := s.resolve(ctx, "c")
		if !ok || store.URL != "http://audit.invalid:3100" {
			t.Errorf("%s: got %+v ok=%v, want audit", name, store, ok)
		}
	}
	// a context made from nothing names no store: the default reads, never a store picked at random
	store, _, ok := s.resolve(context.Background(), "c")
	if !ok || store.URL != "http://app.invalid:3100" {
		t.Errorf("fresh context: got %+v ok=%v, want the default", store, ok)
	}
}

func TestTheInstallNameReadsTheInstallStore(t *testing.T) {
	s := storesSearcher(t, true, ownStores())
	store, _, ok := s.resolve(WithSource(context.Background(), "install"), "c")
	if !ok || store.URL != "http://install.invalid:3100" {
		t.Fatalf("got %+v ok=%v, want the install store", store, ok)
	}
	if err := s.SourceProblem(WithSource(context.Background(), "install"), "c"); err != nil {
		t.Fatalf("install is not a missing source: %v", err)
	}
}
