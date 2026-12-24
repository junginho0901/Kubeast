package main

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// What auth-service does with the stores at start: the install's maxPerSignal reaches the registry, and a cluster whose
// old columns a 0.8.4 pod wrote after the migration gets the default store of the columns.
func TestPostgresStartClusterStoresSetsTheCapAndFollowsTheOldColumns(t *testing.T) {
	pool := signInDatabase(t)
	ctx := context.Background()
	registry := cluster.NewPostgresRegistry(pool, nil)
	meta, err := registry.AddExternal(ctx, "start-stores", "apiVersion: v1\nkind: Config\n", "", "", "tester", cluster.NewFilesystemSecretStore(t.TempDir()))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := registry.AddStore(ctx, cluster.Store{ClusterID: meta.ID, Signal: cluster.SignalLogs, Name: "main", Kind: cluster.LogStoreKindLoki, URL: "https://a.example"}, cluster.SecretWrites{}); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE clusters SET log_search_url = 'loki+https://moved.example' WHERE id = $1`, string(meta.ID)); err != nil {
		t.Fatal(err)
	}
	startClusterStores(ctx, registry, 2)
	if got := registry.MaxStores(); got != 2 {
		t.Errorf("MaxStores after start = %d, want 2", got)
	}
	stores, err := registry.ListStores(ctx, meta.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(stores) != 1 || stores[0].URL != "https://moved.example" {
		t.Errorf("the stores after start = %+v, want the default at the address the columns moved to", stores)
	}
}

// main must call it, with the config's number; a main that no longer does leaves the cap at 5 and the 0.8.4 writes unread.
func TestMainStartsTheClusterStores(t *testing.T) {
	src, err := os.ReadFile("main.go")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(src), "startClusterStores(ctx, registry, cfg.ClusterStoresMaxPerSignal)") {
		t.Error("main.go does not call startClusterStores(ctx, registry, cfg.ClusterStoresMaxPerSignal)")
	}
}
