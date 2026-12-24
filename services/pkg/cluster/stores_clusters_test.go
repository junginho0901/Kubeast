package cluster

import (
	"context"
	"testing"
)

// A read may name the install-wide store, a registration may not: the reserved name is one rule read two ways.
func TestValidSourceNameTakesTheInstallNameThatAStoreCannotHave(t *testing.T) {
	if ValidStoreName(InstallStoreName) == nil {
		t.Fatal("a store cannot be registered under the install name")
	}
	for _, name := range []string{InstallStoreName, "app", "vl-main"} {
		if err := ValidSourceName(name); err != nil {
			t.Errorf("%q: %v", name, err)
		}
	}
	for _, name := range []string{"", "Bad", "a--b", "-a"} {
		if ValidSourceName(name) == nil {
			t.Errorf("%q should be refused", name)
		}
	}
}

// A cluster whose only stores are not defaults has empty old columns; it still has stores.
func TestPostgres_ClustersWithStoresIncludesAClusterWithNoDefault(t *testing.T) {
	r, _ := migratedRegistry(t)
	ctx := context.Background()
	only := addTestCluster(t, r, "OnlyNonDefault")
	plain := addTestCluster(t, r, "Plain")
	traced := addTestCluster(t, r, "Traced")

	if _, err := r.AddStore(ctx, Store{ClusterID: only, Signal: SignalLogs, Name: "app", Kind: LogStoreKindLoki, URL: "https://app.example"}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	s, err := r.GetStore(ctx, only, SignalLogs, "app")
	if err != nil {
		t.Fatal(err)
	}
	s.IsDefault = false
	if _, err := r.ReplaceStore(ctx, *s, SecretWrites{}); err != nil {
		t.Fatalf("ReplaceStore: %v", err)
	}
	if info, _ := r.Get(ctx, only); info.LogSearchURL != "" {
		t.Fatalf("the old columns should be empty with no default: %q", info.LogSearchURL)
	}
	if _, err := r.AddStore(ctx, Store{ClusterID: traced, Signal: SignalTraces, Name: "tempo", Kind: TraceStoreKindTempo, URL: "https://t.example", ClusterValue: "c"}, SecretWrites{}); err != nil {
		t.Fatal(err)
	}

	logs, err := r.ClustersWithStores(ctx, SignalLogs)
	if err != nil {
		t.Fatal(err)
	}
	if len(logs) != 1 || logs[0] != only {
		t.Errorf("log clusters = %v, want only %s", logs, only)
	}
	trs, _ := r.ClustersWithStores(ctx, SignalTraces)
	if len(trs) != 1 || trs[0] != traced {
		t.Errorf("trace clusters = %v, want only %s", trs, traced)
	}
	_ = plain
}
