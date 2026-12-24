package main

import (
	"context"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

func TestRunAfter(t *testing.T) {
	ran := 0
	start := time.Now()
	runAfter(context.Background(), 20*time.Millisecond, func() { ran++ })
	if ran != 1 || time.Since(start) < 20*time.Millisecond {
		t.Fatalf("ran %d times after %v", ran, time.Since(start))
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	runAfter(ctx, time.Minute, func() { ran++ })
	if ran != 1 {
		t.Fatal("ran after its context ended")
	}
}

// An old pod's edit that lands after the start reaches the default store without a restart or another edit.
func TestStartClusterStoresReconcilesAgain(t *testing.T) {
	pool := signInDatabase(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	registry := cluster.NewPostgresRegistry(pool, nil)
	meta, err := registry.AddExternal(ctx, "late-stores", "apiVersion: v1\nkind: Config\n", "", "", "tester", cluster.NewFilesystemSecretStore(t.TempDir()))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := registry.AddStore(ctx, cluster.Store{ClusterID: meta.ID, Signal: cluster.SignalLogs, Name: "main", Kind: cluster.LogStoreKindLoki, URL: "https://a.example"}, cluster.SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	old := storesReconcileAgain
	storesReconcileAgain = 2 * time.Second
	defer func() { storesReconcileAgain = old }()
	startClusterStores(ctx, registry, 2)
	if _, err := pool.Exec(ctx, `UPDATE clusters SET log_search_url = 'loki+https://moved.example' WHERE id = $1`, string(meta.ID)); err != nil {
		t.Fatal(err)
	}
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(100 * time.Millisecond) {
		stores, err := registry.ListStores(ctx, meta.ID)
		if err != nil {
			t.Fatal(err)
		}
		if len(stores) == 1 && stores[0].URL == "https://moved.example" {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("the default store never followed the old columns: %+v", stores)
		}
	}
}
